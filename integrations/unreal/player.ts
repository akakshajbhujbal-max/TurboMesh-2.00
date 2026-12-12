/**
 * Runs a project's game and keeps its window inside the studio's play area. Two sources: the
 * project as it is now (the editor program in game mode, no packaging) or a packaged build.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { exists } from '../../backend/files';
import { killTree } from '../../backend/process';
import type { PlaySource, PlayStatus } from '../../shared/types';
import { ensureUnrealProject, MAIN_LEVEL } from './project';
import type { Handle, Rect, WindowSystem } from './windows';

export interface PlayerDependencies {
  engine(): Promise<{ path: string; version: string }>;
  project(projectId: string): Promise<{ directory: string; name: string }>;
  saveEditor(projectId: string): Promise<void>;
  windows(): WindowSystem;
  /** Replaced in tests. */
  launch?(file: string, args: string[], cwd: string): ChildProcess;
  stopProcess?(pid: number | undefined): Promise<void>;
}

export interface PlayRequest {
  projectId: string;
  source: PlaySource;
  /** Full path of the packaged game's program. Required for a build. */
  executable?: string;
  /** Let the game hold the mouse pointer, as it would on its own. */
  lockMouse: boolean;
}

interface Session {
  status: PlayStatus;
  child: ChildProcess | null;
  window: Handle | null;
  /** The rectangle last applied, or 'hidden'. */
  applied: Rect | 'hidden' | null;
  logFile: string;
  timer: NodeJS.Timeout | null;
}

const START_LIMIT_MS = 15 * 60_000;
const DEFAULT_SIZE = { x: 120, y: 120, width: 1280, height: 720 };

/**
 * Unreal games normally seize the pointer, which would stop the user clicking the studio's buttons.
 * These start-up overrides make the game hold it only while a mouse button is down.
 */
export function mouseOverrides(): string {
  const section = '[/Script/Engine.InputSettings]';
  return `-ini:Input:${[
    'bCaptureMouseOnLaunch=False',
    'DefaultViewportMouseCaptureMode=CaptureDuringMouseDown',
    'DefaultViewportMouseLockMode=DoNotLock',
  ]
    .map((setting) => `${section}:${setting}`)
    .join(',')}`;
}

export function gameArgs(options: { uproject: string | null; logFile: string; area: Rect; lockMouse: boolean }): string[] {
  const { area } = options;
  const args = options.uproject ? [options.uproject, '-game'] : [];
  args.push(
    '-windowed',
    `-WinX=${area.x}`,
    `-WinY=${area.y}`,
    `-ResX=${area.width}`,
    `-ResY=${area.height}`,
    '-nosplash',
    `-abslog=${options.logFile}`,
  );
  if (!options.lockMouse) args.push(mouseOverrides());
  return args;
}

const same = (a: Rect, b: Rect) =>
  Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;

export class GamePlayer extends EventEmitter {
  private session: Session | null = null;
  private last: PlayStatus = { state: 'stopped', projectId: '', source: null, detail: '' };
  private host: Handle | null = null;
  /** Where the game belongs. Null while the play area is not on screen. */
  private area: Rect | null = null;
  private starting = false;

  constructor(
    private readonly deps: PlayerDependencies,
    private readonly pollMs = 200,
  ) {
    super();
  }

  status(): PlayStatus {
    return { ...(this.session?.status ?? this.last) };
  }

  /** The window the game is docked to. Without one, the game runs in its own window. */
  setHost(host: Handle | null): void {
    this.host = host;
  }

  setArea(area: Rect | null): void {
    this.area = area;
    if (this.session?.window) this.arrange(this.session);
  }

  focus(): void {
    if (this.session?.window) this.deps.windows().focus(this.session.window);
  }

  async start(request: PlayRequest): Promise<PlayStatus> {
    if (this.starting) throw new Error('A game is already starting.');
    this.starting = true;
    try {
      await this.stop();
      const project = await this.deps.project(request.projectId);
      let file: string;
      let uproject: string | null = null;
      let logFile: string;
      if (request.source === 'project') {
        const engine = await this.deps.engine();
        uproject = await ensureUnrealProject(project.directory, project.name, engine.version);
        const level = path.join(project.directory, 'unreal', 'Content', ...MAIN_LEVEL.split('/').slice(2));
        if (!(await exists(`${level}.umap`))) {
          throw new Error('There is no level to play yet. Open Unreal once from Game Project so the main level is created.');
        }
        await this.deps.saveEditor(request.projectId);
        file = path.join(engine.path, 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe');
        logFile = path.join(project.directory, 'unreal', 'play.log');
      } else {
        if (!request.executable || !(await exists(request.executable))) throw new Error('That build no longer exists.');
        file = request.executable;
        logFile = path.join(project.directory, 'builds', 'play.log');
      }
      await fs.rm(logFile, { force: true });
      const args = gameArgs({ uproject, logFile, area: this.area ?? DEFAULT_SIZE, lockMouse: request.lockMouse });
      const launch =
        this.deps.launch ??
        ((program: string, parameters: string[], cwd: string) => spawn(program, parameters, { cwd, stdio: 'ignore' }));
      const session: Session = {
        status: {
          state: 'starting',
          projectId: request.projectId,
          source: request.source,
          detail:
            request.source === 'project'
              ? 'Starting the game from the current project. The first start can take a few minutes.'
              : 'Starting the packaged game…',
        },
        child: null,
        window: null,
        applied: null,
        logFile,
        timer: null,
      };
      this.session = session;
      const child = launch(file, args, path.dirname(file));
      session.child = child;
      child.on('error', (error) => this.end(session, 'failed', `Could not start the game: ${error.message}`));
      child.on('exit', (code) => void this.exited(session, code));
      const deadline = Date.now() + START_LIMIT_MS;
      session.timer = setInterval(() => {
        try {
          this.tick(session, deadline);
        } catch (error) {
          this.end(session, 'failed', `The game window could not be placed: ${(error as Error).message}`);
          void (this.deps.stopProcess ?? killTree)(session.child?.pid);
        }
      }, this.pollMs);
      this.changed(session);
      return this.status();
    } finally {
      this.starting = false;
    }
  }

  async stop(): Promise<void> {
    const session = this.session;
    if (!session) return;
    this.end(session, 'stopped', '');
    await (this.deps.stopProcess ?? killTree)(session.child?.pid);
  }

  private tick(session: Session, deadline: number): void {
    if (this.session !== session || !session.child?.pid) return;
    const windows = this.deps.windows();
    if (session.window && !windows.exists(session.window)) {
      // Unreal can replace its window, for example when the resolution changes.
      session.window = null;
      session.applied = null;
    }
    if (!session.window) {
      const found = windows.findGameWindow(windows.processTree(session.child.pid));
      // Docking a window that is not answering would make the studio wait for it.
      if (found && windows.isResponding(found)) {
        session.window = found;
        if (this.host) windows.dock(found, this.host);
        session.status.state = 'running';
        session.status.detail = '';
        this.arrange(session);
        this.changed(session);
      } else if (Date.now() > deadline) {
        void this.stop().then(() => {
          this.last = { ...session.status, state: 'failed', detail: 'The game did not open a window in time.' };
          this.emit('changed', session.status.projectId);
        });
      }
      return;
    }
    this.arrange(session);
  }

  /** Puts the docked window where it belongs, only when something differs. */
  private arrange(session: Session): void {
    if (!this.host || !session.window) return;
    const windows = this.deps.windows();
    if (!this.area) {
      if (session.applied !== 'hidden') windows.hide(session.window);
      session.applied = 'hidden';
      return;
    }
    const current = windows.describe(session.window);
    const appearing = session.applied === null || session.applied === 'hidden';
    // Games sometimes move or resize themselves while loading, so the real position is checked.
    if (appearing || !current.visible || !same(current.rect, this.area)) {
      windows.place(session.window, this.area, appearing);
    }
    session.applied = this.area;
  }

  private async exited(session: Session, code: number | null): Promise<void> {
    if (this.session !== session) return;
    if (session.status.state === 'running' && code === 0) return this.end(session, 'stopped', 'The game closed.');
    const log = await fs.readFile(session.logFile, 'utf8').catch(() => '');
    const errors = log
      .split(/\r?\n/)
      .filter((line) => /Fatal|Error:/.test(line))
      .slice(-6)
      .join('\n');
    this.end(session, 'failed', `The game stopped unexpectedly (code ${code}). ${errors || 'See the play log.'}`);
  }

  private end(session: Session, state: 'stopped' | 'failed', detail: string): void {
    if (this.session !== session) return;
    if (session.timer) clearInterval(session.timer);
    this.session = null;
    this.last = { ...session.status, state, detail };
    this.emit('changed', session.status.projectId);
  }

  private changed(session: Session): void {
    this.emit('changed', session.status.projectId);
  }
}
