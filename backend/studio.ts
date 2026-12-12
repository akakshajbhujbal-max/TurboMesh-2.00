/**
 * Assembles the studio's services. The Electron main process and the tests both use this, so the
 * code under test is the code that runs in the application.
 */
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { BlenderManager } from '../integrations/blender/worker';
import { blenderTools } from '../integrations/blender/tools';
import { STUDIO_TOOLSET, UnrealManager } from '../integrations/unreal/editor';
import { Packager } from '../integrations/unreal/packaging';
import { GamePlayer } from '../integrations/unreal/player';
import { windowSystem } from '../integrations/unreal/windows';
import { unrealTools } from '../integrations/unreal/tools';
import type { AgentId, ClientKind, Environment, SecretName, Settings } from '../shared/types';
import { listModels } from './agents/custom';
import { AgentManager } from './agents/manager';
import { TOOL_TIMEOUT_SECONDS, type Endpoint } from './agents/types';
import { desktopStatus, findDesktopConfig, writeDesktopEntry } from './claude-desktop';
import { customStatus, detectAgent, detectBlender, detectEnvironment, detectUnreal } from './detect';
import { clientSetup, EXTERNAL_ROLE, ExternalToken, type SnippetInput } from './external';
import { Library } from './library';
import { ModelLab } from './model-lab';
import { McpHub } from './mcp/hub';
import { projectTools } from './mcp/project-tools';
import { webTools } from './mcp/web-tools';
import type { WebRunner } from './web';
import { studioTools } from './mcp/studio-tools';
import { ProjectStore } from './projects';
import { QuestionDesk } from './questions';
import { RemoteAccess, type RemoteDependencies } from './remote/access';
import { endpointOrigin, SecretStore, type Cipher } from './secrets';
import { SettingsStore } from './settings';

export interface StudioOptions {
  /** Where settings are kept. */
  dataDir: string;
  /** Folder that contains agents/, skills/ and integrations/. */
  resourceRoot: string;
  defaultProjectsDir: string;
  /** How to run the stdio bridge for outside clients. Defaults to the current program. */
  runtime?: SnippetInput['runtime'];
  /** Operating system encryption for API keys. Without it keys cannot be saved. */
  cipher?: Cipher;
  /** Where Claude Desktop keeps its settings. Found automatically when omitted. */
  desktopConfig?: string;
  /** The browser used to look at 2D games and art. The desktop application supplies it. */
  web?: WebRunner;
  /** Replaced in tests. */
  tunnel?: Pick<RemoteDependencies, 'cloudflared' | 'cloudflareDir'>;}

export function createStudio(options: StudioOptions) {
  const settings = new SettingsStore(options.dataDir, options.defaultProjectsDir);
  const projects = new ProjectStore(async () => (await settings.get()).projectsDir);
  const library = new Library(options.resourceRoot);
  const events = new EventEmitter();
  const token = new ExternalToken(options.dataDir);
  const secrets = new SecretStore(options.dataDir, options.cipher ?? null);
  const questions = new QuestionDesk();
  questions.on('changed', (projectId: string) => events.emit('questions', projectId));

  /** The user's own model service for an agent, with the key saved for that address. */
  const endpoint = async (agentId: AgentId): Promise<Endpoint> => {
    const current = await settings.get();
    const baseUrl = current.agents[agentId].baseUrl;
    // Hermes keeps its own model settings.
    if (agentId === 'hermes') return { baseUrl: '', apiKey: '', format: 'openai' };
    const apiKey = await secrets.get(agentId, endpointOrigin(agentId, baseUrl));
    if (!apiKey && (await secrets.status())[agentId].saved) {
      throw new Error('The address changed after the API key was saved. Enter the key again in Settings.');
    }
    const format = agentId === 'custom' ? current.custom.apiFormat : agentId === 'claude' ? 'anthropic' : 'openai';
    return { baseUrl, apiKey, format };
  };
  // Detection starts external programs, so successful results are reused until settings change.
  const found = new Map<string, string>();
  const locate = async (key: string, detect: () => Promise<{ found: boolean; path: string; detail: string }>) => {
    const cached = found.get(key);
    if (cached) return cached;
    const status = await detect();
    if (!status.found) throw new Error(status.detail);
    found.set(key, status.path);
    return status.path;
  };

  const blender = new BlenderManager(
    path.join(options.resourceRoot, 'integrations', 'blender', 'worker', 'gg_worker.py'),
    async () => {
      const current = await settings.get();
      return {
        executable: await locate(`blender:${current.blender.executable}`, () => detectBlender(current.blender.executable)),
        timeoutMs: TOOL_TIMEOUT_SECONDS * 1000,
      };
    },
    (projectId) => projects.directory(projectId),
  );

  const engine = async () => {
    const status = await detectUnreal((await settings.get()).unreal.engineDir);
    if (!status.found || status.detail) throw new Error(status.detail);
    return { path: status.path, version: status.version };
  };
  const unrealProject = async (projectId: string) => {
    const meta = await projects.meta(projectId);
    return { directory: meta.directory, name: meta.name };
  };
  const unreal = new UnrealManager({
    pythonDir: path.join(options.resourceRoot, 'integrations', 'unreal', 'python'),
    engine,
    options: async () => (await settings.get()).unreal,
    project: unrealProject,
  });
  /** Writes the open editor's work to disk before something reads the project's files. */
  const saveEditor = async (projectId: string) => {
    const status = unreal.status(projectId);
    if (status.state === 'ready' && !status.attached) {
      await unreal.value(projectId, STUDIO_TOOLSET, 'save_all');
    }
  };
  const packager = new Packager({ engine, project: unrealProject, saveEditor });
  const player = new GamePlayer({ engine, project: unrealProject, saveEditor, windows: windowSystem });

  const modelLab = new ModelLab(blender, projects);
  const web: { runner: WebRunner | null } = { runner: options.web ?? null };

  const tools = [
    ...studioTools(projects, library, () => events.emit('mcp')),
    ...projectTools(projects, library, questions),
    ...blenderTools(blender, projects, async () => (await settings.get()).permissions.allowBlenderPython),
    ...unrealTools(unreal, packager, projects),
    ...webTools(projects, () => web.runner, () => options.resourceRoot),
  ];
  const hub = new McpHub(tools, (context, tool, message) => {
    if (!context.projectId) return;
    void projects
      .log(context.projectId, context.actor, `${tool} failed: ${message.slice(0, 400)}`, 'warning')
      .catch((error) => console.error(error));
  });

  const agents = new AgentManager({
    projects,
    settings: () => settings.get(),
    role: async (kind, agentId) => library.role(kind, agentId, (await settings.get()).guidance),
    executable: async (agentId: AgentId) => {
      if (agentId === 'custom') {
        const status = customStatus(await settings.get());
        if (!status.found) throw new Error(status.detail);
        return '';
      }
      const configured = (await settings.get()).agents[agentId].executable;
      return locate(`${agentId}:${configured}`, () => detectAgent(agentId, configured));
    },
    endpoint,
    mcp: hub,
    questions,
  });

  const externalContext = () => ({ projectId: '', role: EXTERNAL_ROLE, runId: 'external', actor: EXTERNAL_ROLE.title });

  const remote = new RemoteAccess({
    dataDir: options.dataDir,
    hub,
    context: { projectId: '', role: EXTERNAL_ROLE, runId: 'remote', actor: 'Internet AI', allowCode: false },
    secrets,
    settings: () => settings.get(),
    ...options.tunnel,
  });
  const desktopConfig = async () => options.desktopConfig ?? findDesktopConfig();

  /** Starts the tool server, on the fixed port when outside clients are allowed. */
  async function startHub(): Promise<void> {
    const { external } = await settings.get();
    if (!external.enabled) {
      hub.denyExternal();
      await hub.start();
      return;
    }
    try {
      await hub.start(external.port);
    } catch (error) {
      // The studio's own agents must still work when the chosen port is taken.
      await hub.start();
      hub.denyExternal(`Port ${external.port} could not be used (${(error as Error).message}). Choose another port.`);
      return;
    }
    hub.allowExternal(await token.get(), externalContext());
  }

  let environment: Environment | null = null;

  const bridgeSetup = async (kind: ClientKind): Promise<string> => {
    if (!hub.externalAccess().url) throw new Error('Turn on outside connections and save first.');
    return clientSetup(kind, {
      url: hub.url,
      token: await token.get(),
      runtime: options.runtime ?? { command: process.execPath, env: {} },
      bridge: path.join(options.resourceRoot, 'integrations', 'mcp-bridge', 'bridge.mjs'),
    });
  };
  const desktopEntry = async (): Promise<object> =>
    (JSON.parse(await bridgeSetup('claude-desktop')) as { mcpServers: Record<string, object> }).mcpServers.gamegem!;

  return {
    settings,
    projects,
    library,
    blender,
    modelLab,
    /** The desktop application hands over its browser once its window exists. */
    setWebRunner(runner: WebRunner | null) {
      web.runner = runner;
    },
    unreal,
    packager,
    player,
    hub,
    agents,
    secrets,
    questions,
    remote,
    /** Emits 'mcp' when the outside connection changes, and 'questions' when an agent asks or is answered. */
    events,
    /** Saves the agent to use next, and the model it should run with. */
    async selectAgent(agentId: AgentId, model: string): Promise<Settings> {
      const current = await settings.get();
      return settings.save({
        ...current,
        activeAgent: agentId,
        agents: { ...current.agents, [agentId]: { ...current.agents[agentId], model } },
      });
    },
    async environment(refresh: boolean): Promise<Environment> {
      if (!environment || refresh) {
        if (refresh) found.clear();
        const current = await settings.get();
        const detected = await detectEnvironment(current);
        // A saved key replaces the agent's own sign-in.
        for (const agent of detected.agents) {
          if (agent.id !== 'claude' && agent.id !== 'custom') continue;
          const origin = endpointOrigin(agent.id, current.agents[agent.id].baseUrl);
          if (origin && (await secrets.get(agent.id, origin))) {
            agent.signedIn = true;
            agent.signInHelp = '';
          }
        }
        environment = detected;
      }
      return environment;
    },
    async saveSettings(next: Settings): Promise<Settings> {
      const previous = await settings.get();
      const connectionChanged =
        next.external.enabled !== previous.external.enabled || next.external.port !== previous.external.port;
      if (connectionChanged && agents.active().length) {
        throw new Error('Stop all agent runs before changing the outside connection.');
      }
      const saved = await settings.save(next);
      environment = null;
      found.clear();
      if (connectionChanged) {
        await hub.stop();
        await startHub();
        events.emit('mcp');
      }
      return saved;
    },
    clientSetup: bridgeSetup,
    /** Disconnects every outside client that holds the old token. */
    async newExternalToken(): Promise<void> {
      const fresh = await token.renew();
      if (hub.externalAccess().url) hub.allowExternal(fresh, externalContext());
      events.emit('mcp');
    },
    /** Saves or removes a key. It is bound to the address saved at this moment. */
    async setSecret(name: SecretName, value: string) {
      const current = await settings.get();
      const baseUrl = name === 'cloudflare' ? '' : current.agents[name].baseUrl;
      await secrets.set(name, value, endpointOrigin(name, baseUrl));
      environment = null;
      return secrets.status();
    },
    async models(agentId: 'claude' | 'codex' | 'custom'): Promise<string[]> {
      const value = await endpoint(agentId);
      const fallback = agentId === 'claude' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1';
      if (agentId !== 'custom' && !value.baseUrl && !value.apiKey) throw new Error('Save an API key or a base URL first.');
      return listModels({ ...value, baseUrl: value.baseUrl || fallback });
    },
    desktop: {
      async status() {
        const access = hub.externalAccess();
        const entry = access.url ? await desktopEntry() : null;
        return desktopStatus(await desktopConfig(), entry);
      },
      async install(): Promise<void> {
        await writeDesktopEntry(await desktopConfig(), await desktopEntry());
      },
      async remove(): Promise<void> {
        await writeDesktopEntry(await desktopConfig(), null);
      },
    },
    async start(): Promise<void> {
      await startHub();
      if ((await settings.get()).remote.enabled) {
        // A problem here is shown in Settings; it must not stop the studio from opening.
        await remote.start(false).catch((error: Error) => console.error('Internet access did not start:', error.message));
      }
    },
    async stop(): Promise<void> {
      await remote.stop();
      await agents.stopAll();
      await player.stop();
      await packager.stopAll();
      await unreal.stopAll();
      await blender.stopAll();
      await hub.stop();
    },
  };
}

export type Studio = ReturnType<typeof createStudio>;


