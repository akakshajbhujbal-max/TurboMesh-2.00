/** Validated handlers for every channel in shared/ipc.ts. */
import { BrowserWindow, clipboard, dialog, ipcMain, screen, shell } from 'electron';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { resolveInside, toPosix } from '../../backend/files';
import type { Studio } from '../../backend/studio';
import { checkBuildLaunches } from '../../integrations/unreal/packaging';
import type { ApprovalRequest } from '../../backend/remote/gateway';
import { ipcSchemas, type IpcChannel, type IpcReply, type IpcResults } from '../../shared/ipc';
import type { AgentId, ClientKind, GameBuild, GameLength, ModelQuality, PlaySource, ProjectKind, SecretName, Settings } from '../../shared/types';
import { PlayAreaTracker } from './play-area';
import { APP_ORIGIN } from './protocols';

type Handlers = {
  [C in IpcChannel]: (...args: any[]) => Promise<IpcResults[C]> | IpcResults[C];
};

async function findBuilds(root: string): Promise<GameBuild[]> {
  const builds: GameBuild[] = [];
  const walk = async (folder: string, depth: number): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      // Unreal places helper programs under Engine/; only the game's own launcher is listed.
      if (entry.isDirectory() && depth < 3 && entry.name !== 'Engine') await walk(full, depth + 1);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.exe')) {
        const info = await fs.stat(full);
        builds.push({
          path: toPosix(path.relative(root, full)),
          name: entry.name,
          bytes: info.size,
          modifiedAt: info.mtime.toISOString(),
        });
      }
    }
  };
  await walk(path.join(root, 'builds'), 0);
  return builds.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

export function registerIpc(studio: Studio, window: () => BrowserWindow | null): void {
  // Paths the user chose in a native dialog. The interface cannot introduce any others.
  const approved = new Set<string>();
  const requireWindow = () => {
    const current = window();
    if (!current) throw new Error('The studio window is closed.');
    return current;
  };
  const pick = async (properties: Electron.OpenDialogOptions['properties'], filters?: Electron.FileFilter[]) => {
    const result = await dialog.showOpenDialog(requireWindow(), { properties, filters });
    for (const file of result.filePaths) approved.add(file);
    return result.canceled ? [] : result.filePaths;
  };
  const assertChosen = (next: string, previous: string, what: string) => {
    if (next && next !== previous && !approved.has(next)) throw new Error(`Choose the ${what} with the Browse button.`);
  };
  const playArea = new PlayAreaTracker(studio.player, window, screen);
  // Builds the user has agreed to run, so the question is asked once per build.
  const allowedBuilds = new Set<string>();
  studio.remote.on('approval', (request: ApprovalRequest) => {
    const current = window();
    if (!current) return studio.remote.gateway.decide(request.id, false);
    if (current.isMinimized()) current.restore();
    current.show();
    current.flashFrame(true);
    void dialog
      .showMessageBox(current, {
        type: 'warning',
        buttons: ['Deny', 'Allow'],
        defaultId: 0,
        cancelId: 0,
        message: `Allow “${request.clientName}” to use this studio?`,
        detail: `Code: ${request.code}\nSign-in result goes to: ${request.destination}\n\nPress Allow only if you just started this connection and your browser shows the same code.`,
      })
      .then((choice) => studio.remote.gateway.decide(request.id, choice.response === 1));
  });
  /** Shows Epic's notice about its MCP plugin once. Returns false if the user does not accept. */
  const acceptUnrealNotice = async (): Promise<boolean> => {
    const settings = await studio.settings.get();
    if (settings.unreal.noticeAccepted) return true;
    const choice = await dialog.showMessageBox(requireWindow(), {
      type: 'info',
      buttons: ['Cancel', 'I understand, continue'],
      defaultId: 0,
      cancelId: 0,
      message: 'Before your agent uses Unreal Engine',
      detail:
        'The studio uses Unreal’s own MCP plugin (marked experimental by Epic). Unreal shows this notice:\n\n' +
        '“Data transmitted via this plugin to your connected LLM service is Licensed Technology under the UE EULA. ' +
        'You are responsible for ensuring your LLM provider does not use it as training input. See Section 6(e) of the UE EULA for full terms.”\n\n' +
        'Check your AI provider’s training settings. While the editor is open, programs on this computer can control it.',
    });
    if (choice.response !== 1) return false;
    await studio.saveSettings({ ...settings, unreal: { ...settings.unreal, noticeAccepted: true } });
    return true;
  };
  const stopProject = async (projectId: string) => {
    if (studio.player.status().projectId === projectId) await studio.player.stop();
    await Promise.all(studio.agents.active().filter((r) => r.projectId === projectId).map((r) => studio.agents.stop(r.id)));
    await studio.blender.stop(projectId);
    await studio.unreal.stop(projectId);
  };

  const handlers: Handlers = {
    'overview:get': async () => {
      const projects = await studio.projects.list();
      const activity = (await Promise.all(projects.slice(0, 8).map((p) => studio.projects.activity(p.id, 15))))
        .flat()
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, 30);
      return { projects, activity, runs: studio.agents.active() };
    },
    'environment:detect': (refresh: boolean) => studio.environment(refresh),
    'mcp:info': () => studio.hub.info(),
    'settings:get': () => studio.settings.get(),
    'settings:save': async (next: Settings) => {
      const previous = await studio.settings.get();
      assertChosen(next.blender.executable, previous.blender.executable, 'Blender program');
      assertChosen(next.unreal.engineDir, previous.unreal.engineDir, 'Unreal Engine folder');
      assertChosen(next.projectsDir, previous.projectsDir, 'projects folder');
      for (const id of ['claude', 'codex', 'hermes', 'custom'] as const) {
        assertChosen(next.agents[id].executable, previous.agents[id].executable, 'agent program');
      }
      if (next.projectsDir !== previous.projectsDir && studio.agents.active().length) {
        throw new Error('Stop all agent runs before changing the projects folder.');
      }
      if (next.blender.executable !== previous.blender.executable || next.projectsDir !== previous.projectsDir) {
        await studio.blender.stopAll();
      }
      if (
        next.projectsDir !== previous.projectsDir ||
        next.unreal.engineDir !== previous.unreal.engineDir ||
        next.unreal.attachUrl !== previous.unreal.attachUrl
      ) {
        await studio.unreal.stopAll();
      }
      // Only the dialogs can record acceptance of the notice or switch internet access on.
      const saved = await studio.saveSettings({
        ...next,
        unreal: { ...next.unreal, noticeAccepted: previous.unreal.noticeAccepted },
        remote: { ...next.remote, enabled: previous.remote.enabled, allowBlenderPython: previous.remote.allowBlenderPython },
      });
      const moved = (['hostname', 'port', 'mode'] as const).some((key) => saved.remote[key] !== previous.remote[key]);
      if (moved) await studio.remote.stop();
      return saved;
    },
    'dialog:pickFiles': () =>
      pick(['openFile', 'multiSelections'], [
        { name: 'References and 3D models', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'txt', 'md', 'pdf', 'json', 'csv', 'glb', 'gltf', 'bin', 'fbx', 'obj', 'mtl', 'stl', 'ply', 'blend', 'mp3', 'wav', 'ogg'] },
        { name: 'All files', extensions: ['*'] },
      ]),
    'dialog:pickExecutable': async () => (await pick(['openFile'], [{ name: 'Programs', extensions: ['exe', 'cmd', 'js'] }]))[0] ?? null,
    'dialog:pickDirectory': async () => (await pick(['openDirectory', 'createDirectory']))[0] ?? null,
    'projects:create': (input: { name: string; prompt: string; attachments: string[]; kind: ProjectKind; length: GameLength; quality: ModelQuality }) => {
      if (input.attachments.some((file) => !approved.has(file))) throw new Error('Add attachments with the Attach button.');
      return studio.projects.create(input);
    },
    'projects:get': (id: string) => studio.projects.get(id),
    'projects:setScope': async (id: string, scope: { length: GameLength; quality: ModelQuality }) => {
      await studio.projects.setScope(id, scope);
      return studio.projects.get(id);
    },
    'models:templates': (id: string) => studio.modelLab.templates(id),
    'models:pickImage': async (id: string) => {
      const files = await pick(['openFile'], [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tga'] }]);
      if (!files[0]) return null;
      return (await studio.projects.addReferences(id, [files[0]]))[0] ?? null;
    },
    'models:fromImage': async (id: string, input: Parameters<typeof studio.modelLab.fromImage>[1]) => {
      const project = await studio.projects.meta(id);
      if (project.kind !== 'model3d' && project.kind !== 'game3d') throw new Error('Only 3D projects can build 3D models.');
      if (studio.agents.active().some((run) => run.projectId === id)) {
        throw new Error('An agent is working in this project’s Blender scene. Stop it first, or wait for it to finish.');
      }
      return studio.modelLab.fromImage(id, input);
    },
    'models:generate': async (id: string, input: Parameters<typeof studio.modelLab.generate>[1]) => {
      const project = await studio.projects.meta(id);
      if (project.kind !== 'model3d' && project.kind !== 'game3d') throw new Error('Only 3D projects can build 3D models.');
      if (studio.agents.active().some((run) => run.projectId === id)) {
        throw new Error('An agent is working in this project’s Blender scene. Stop it first, or wait for it to finish.');
      }
      return studio.modelLab.generate(id, input);
    },
    'assets:download': async (id: string, assetId: string, what: 'glb' | 'fbx' | 'package' | 'file', filePath?: string) => {
      const project = await studio.projects.get(id);
      const asset = project.assets.find((a) => a.id === assetId);
      if (!asset) throw new Error('That asset no longer exists.');
      const root = project.directory;
      if (what === 'package') {
        const choice = await dialog.showOpenDialog(requireWindow(), {
          title: `Choose where to save “${asset.name}”`,
          properties: ['openDirectory', 'createDirectory'],
        });
        const parent = choice.filePaths[0];
        if (choice.canceled || !parent) return null;
        const target = path.join(parent, asset.name);
        await fs.mkdir(target, { recursive: true });
        for (const file of asset.files) {
          const from = resolveInside(root, file.path);
          const relative = file.path.replace(/^exports\/[^/]+\//, '');
          const to = path.join(target, ...relative.split('/'));
          await fs.mkdir(path.dirname(to), { recursive: true });
          await fs.copyFile(from, to);
        }
        shell.showItemInFolder(target);
        return target;
      }
      const wanted = what === 'file' ? filePath : asset.files.find((f) => f.path.toLowerCase().endsWith(`.${what}`))?.path;
      const file = asset.files.find((f) => f.path === wanted);
      if (!file) throw new Error(`This asset has no ${what === 'file' ? 'such file' : what.toUpperCase() + ' file'}.`);
      const extension = path.extname(file.path).slice(1);
      const choice = await dialog.showSaveDialog(requireWindow(), {
        title: `Save “${asset.name}”`,
        defaultPath: `${asset.name}.${extension}`,
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      });
      if (choice.canceled || !choice.filePath) return null;
      await fs.copyFile(resolveInside(root, file.path), choice.filePath);
      shell.showItemInFolder(choice.filePath);
      return choice.filePath;
    },
    'projects:delete': async (id: string) => {
      const project = await studio.projects.get(id);
      const choice = await dialog.showMessageBox(requireWindow(), {
        type: 'warning',
        buttons: ['Cancel', 'Move to Recycle Bin'],
        defaultId: 0,
        cancelId: 0,
        message: `Move "${project.name}" to the Recycle Bin?`,
        detail: project.directory,
      });
      if (choice.response !== 1) return false;
      await stopProject(id);
      await shell.trashItem(project.directory);
      return true;
    },
    'projects:openFolder': async (id: string) => {
      const failure = await shell.openPath(await studio.projects.directory(id));
      if (failure) throw new Error(failure);
    },
    'projects:addReferences': async (id: string) => {
      const files = await pick(['openFile', 'multiSelections']);
      await studio.projects.addReferences(id, files);
      return studio.projects.get(id);
    },
    'projects:files': (id: string) => studio.projects.files(id),
    'projects:revealFile': async (id: string, relative: string) => {
      shell.showItemInFolder(resolveInside(await studio.projects.directory(id), relative));
    },
    'assets:review': async (id: string, assetId: string, status: 'approved' | 'changes_requested', note: string) => {
      await studio.projects.reviewAsset(id, assetId, status, note, 'You');
      return studio.projects.get(id);
    },
    'runs:list': (id: string) => studio.agents.list(id),
    'runs:events': (id: string, runId: string) => studio.agents.events(id, runId),
    'runs:start': async (request) => {
      // Building a 3D game needs Unreal, and agents cannot accept Epic's notice for the user.
      // Models and 2D work never touch Unreal, so they do not need the notice.
      const kind = (await studio.projects.meta(request.projectId)).kind;
      if (kind === 'game3d' && !(await acceptUnrealNotice())) throw new Error('The game cannot be built without Unreal. Press the button again to read Epic’s notice.');
      return studio.agents.start(request);
    },
    'runs:stop': (runId: string) => studio.agents.stop(runId),
    'questions:pending': (id: string) => studio.questions.pending(id),
    'questions:answer': (questionId: string, text: string) => studio.questions.answer(questionId, text),
    'unreal:status': async (id: string) => {
      await studio.projects.directory(id);
      return { editor: studio.unreal.status(id), packaging: studio.packager.status(id) };
    },
    'unreal:open': async (id: string) => {
      await studio.projects.directory(id);
      if (!(await acceptUnrealNotice())) return studio.unreal.status(id);
      return studio.unreal.start(id);
    },
    'unreal:close': async (id: string) => {
      if (studio.agents.active().some((r) => r.projectId === id)) {
        throw new Error('Stop this project’s agent runs before closing Unreal.');
      }
      await studio.unreal.stop(id);
    },
    'unreal:package': async (id: string) => studio.packager.start(id),
    'unreal:checkBuild': async (id: string) => {
      const { state, executable } = studio.packager.status(id);
      if (state !== 'succeeded') throw new Error('Package the game first.');
      const directory = await studio.projects.directory(id);
      return checkBuildLaunches(executable, path.join(directory, 'builds', 'launch-check.log'));
    },
    'player:status': () => studio.player.status(),
    'player:start': async (request: { projectId: string; source: PlaySource; buildPath: string | null; lockMouse: boolean }) => {
      const root = await studio.projects.directory(request.projectId);
      let executable: string | undefined;
      if (request.source === 'build') {
        const builds = await findBuilds(root);
        const build = request.buildPath ? builds.find((b) => b.path === request.buildPath) : builds[0];
        if (!build) throw new Error('There is no packaged game yet. Press “Package for Windows” first.');
        executable = resolveInside(root, build.path);
        const key = `${executable}|${build.modifiedAt}`;
        if (!allowedBuilds.has(key)) {
          const choice = await dialog.showMessageBox(requireWindow(), {
            type: 'question',
            buttons: ['Cancel', 'Run this game'],
            defaultId: 1,
            cancelId: 0,
            message: `Run ${build.name}?`,
            detail: `This program was produced inside your project:\n${executable}`,
          });
          if (choice.response !== 1) return studio.player.status();
          allowedBuilds.add(key);
        }
      }
      playArea.attach();
      return studio.player.start({ projectId: request.projectId, source: request.source, executable, lockMouse: request.lockMouse });
    },
    'player:stop': () => studio.player.stop(),
    'player:focus': () => studio.player.focus(),
    'player:area': (area: { x: number; y: number; width: number; height: number } | null) => playArea.set(area),
    'secrets:status': () => studio.secrets.status(),
    'secrets:set': (name: SecretName, value: string) => studio.setSecret(name, value),
    'models:list': (agentId: 'claude' | 'codex' | 'custom') => studio.models(agentId),
    'agents:select': (agentId: AgentId, model: string) => studio.selectAgent(agentId, model),
    'remote:status': () => studio.remote.status(),
    'remote:setup': async () => {
      const settings = await studio.settings.get();
      if (!settings.remote.hostname) throw new Error('Enter your hostname and save first.');
      const choice = await dialog.showMessageBox(requireWindow(), {
        type: 'warning',
        buttons: ['Cancel', 'Allow, without running code', 'Allow everything'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        message: `Let AI services reach this studio at https://${settings.remote.hostname}?`,
        detail:
          'Every new sign-in still has to be approved here.\n\n' +
          '“Allow everything” lets an approved AI run Python in Blender, which it needs to create 3D models. That code can reach anything your Windows account can.\n\n' +
          '“Without running code” lets it plan, manage projects and use Unreal, but not model in Blender.\n\n' +
          (settings.remote.mode === 'managed'
            ? 'The studio will create a Cloudflare tunnel and a DNS record for this hostname.'
            : 'The studio will connect the tunnel for your saved token.'),
      });
      if (choice.response === 0) return studio.remote.status();
      await studio.saveSettings({ ...settings, remote: { ...settings.remote, enabled: true, allowBlenderPython: choice.response === 2 } });
      // Signing in to Cloudflare can take minutes; progress is shown through the status.
      void studio.remote.start(true).catch((error: Error) => console.error('Internet access setup failed:', error.message));
      return studio.remote.status();
    },
    'remote:stop': async () => {
      const settings = await studio.settings.get();
      await studio.saveSettings({ ...settings, remote: { ...settings.remote, enabled: false } });
      await studio.remote.stop();
      return studio.remote.status();
    },
    'remote:test': () => studio.remote.test(),
    'remote:revokeAll': async () => {
      await studio.remote.gateway.revokeAll();
      return studio.remote.status();
    },
    'claudeDesktop:status': () => studio.desktop.status(),
    'claudeDesktop:install': async () => {
      const before = await studio.desktop.status();
      const choice = await dialog.showMessageBox(requireWindow(), {
        type: 'question',
        buttons: ['Cancel', 'Add to Claude Desktop'],
        defaultId: 1,
        cancelId: 0,
        message: 'Add TurboMesh to Claude Desktop?',
        detail: `Quit Claude Desktop first (right-click its icon near the clock and choose Quit), or it may overwrite this change.\n\nThis turns on connections from this computer and adds one entry to:\n${before.configFile}\n\nA copy of the old file is kept beside it. Then open Claude Desktop again.`,
      });
      if (choice.response !== 1) return before;
      const settings = await studio.settings.get();
      if (!settings.external.enabled) await studio.saveSettings({ ...settings, external: { ...settings.external, enabled: true } });
      await studio.desktop.install();
      return studio.desktop.status();
    },
    'claudeDesktop:remove': async () => {
      await studio.desktop.remove();
      return studio.desktop.status();
    },
    'external:copy': async (kind: ClientKind) => clipboard.writeText(await studio.clientSetup(kind)),
    'external:newToken': async () => {
      const choice = await dialog.showMessageBox(requireWindow(), {
        type: 'warning',
        buttons: ['Cancel', 'Replace the key'],
        defaultId: 0,
        cancelId: 0,
        message: 'Replace the connection key?',
        detail: 'Every outside AI client stops working until you paste the new setup into it.',
      });
      if (choice.response === 1) await studio.newExternalToken();
    },
    'builds:list': async (id: string) => findBuilds(await studio.projects.directory(id)),
    'builds:launch': async (id: string, relative: string) => {
      const root = await studio.projects.directory(id);
      const known = (await findBuilds(root)).find((b) => b.path === relative);
      if (!known) throw new Error('That build no longer exists.');
      const file = resolveInside(root, known.path);
      const choice = await dialog.showMessageBox(requireWindow(), {
        type: 'question',
        buttons: ['Cancel', 'Run this program'],
        defaultId: 1,
        cancelId: 0,
        message: `Run ${known.name}?`,
        detail: `This program was produced inside your project:\n${file}`,
      });
      if (choice.response !== 1) return;
      await new Promise<void>((resolve, reject) => {
        const child = spawn(file, [], { cwd: path.dirname(file), detached: true, stdio: 'ignore' });
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
    },
  };

  for (const channel of Object.keys(ipcSchemas) as IpcChannel[]) {
    ipcMain.handle(channel, async (event, ...args): Promise<IpcReply<unknown>> => {
      try {
        const current = window();
        if (!current || event.sender !== current.webContents || !event.senderFrame?.url.startsWith(`${APP_ORIGIN}/`)) {
          throw new Error('Request refused: unknown sender.');
        }
        const parsed = ipcSchemas[channel].safeParse(args);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          throw new Error(`Invalid request (${issue?.path.join('.')}): ${issue?.message}`);
        }
        const handler = handlers[channel] as (...values: unknown[]) => unknown;
        return { ok: true, value: await handler(...(parsed.data as unknown[])) };
      } catch (error) {
        console.error(`[${channel}]`, error);
        return { ok: false, error: (error as Error).message };
      }
    });
  }
}

