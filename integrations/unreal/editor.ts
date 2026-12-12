/**
 * Starts Unreal Editor with its bundled MCP server and talks to it. One editor at a time: it needs
 * several gigabytes of memory. Plugins are enabled on the command line, so the game project itself
 * stays clean and packages without a C++ compiler.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Agent, fetch as patientFetch } from 'undici';
import { killTree } from '../../backend/process';
import type { UnrealStatus } from '../../shared/types';
import { ensureUnrealProject, MAIN_LEVEL } from './project';

export const UNREAL_PLUGINS = [
  'ModelContextProtocol',
  'ToolsetRegistry',
  'EditorToolset',
  'UMGToolSet',
  'NiagaraToolsets',
  'AnimationAssistantToolset',
  'AIModuleToolset',
  'StateTreeToolset',
  'PhysicsToolsets',
  'AutomationTestToolset',
  'GameplayTagsToolset',
  'ConfigSettingsToolset',
];

/** Toolsets agents may never use: Fab downloads third-party assets; MCP client reaches other servers. */
export const BLOCKED_TOOLSETS = /fab|mcpclient/i;

/** The name callers use for the studio's own toolset. */
export const STUDIO_TOOLSET = 'gamegem_toolset.GameGemTools';
/** Unreal gives Python toolsets outside plugins a generated name, so it is read from the listing. */
const STUDIO_LISTING = /^- (\S*GameGemTools\S*?):/m;
const SCENE_TOOLSET = /editor_toolset\.toolsets\.scene\.SceneTools/;

// The editor can be silent for many minutes (shader builds, large imports). The default web client
// gives up after five, so these limits are removed and each call has its own timeout instead.
const patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
const unrealFetch = ((url: string | URL, init?: RequestInit) =>
  patientFetch(url, { ...(init as object), dispatcher: patient })) as unknown as typeof fetch;

export interface UnrealContent {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface UnrealReply {
  content: UnrealContent[];
  isError: boolean;
}

export interface UnrealDependencies {
  pythonDir: string;
  engine(): Promise<{ path: string; version: string }>;
  options(): Promise<{ hidden: boolean; attachUrl: string; noticeAccepted: boolean }>;
  project(projectId: string): Promise<{ directory: string; name: string }>;
}

interface Session {
  projectId: string;
  status: UnrealStatus;
  child: ChildProcess | null;
  client: Client | null;
  /** Unreal's actual name for the studio toolset. Empty when it is not loaded. */
  studioToolset: string;
  ready: Promise<void>;
  cancelled: boolean;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function editorArgs(uproject: string, port: number, logFile: string, hidden: boolean): string[] {
  const args = [
    uproject,
    `-EnablePlugins=${UNREAL_PLUGINS.join(',')}`,
    '-DisablePlugins=Fab',
    '-ModelContextProtocolStartServer',
    `-ModelContextProtocolPort=${port}`,
    '-unattended',
    '-nosplash',
    '-nopause',
    `-abslog=${logFile}`,
  ];
  if (hidden) args.push('-RenderOffscreen');
  return args;
}

export class UnrealManager extends EventEmitter {
  private session: Session | null = null;
  /** The last reason an editor stopped on its own, kept for display. */
  private lastFailure: { projectId: string; detail: string } | null = null;

  constructor(
    private readonly deps: UnrealDependencies,
    private readonly startTimeoutMs = 30 * 60_000,
  ) {
    super();
  }

  status(projectId: string): UnrealStatus {
    if (this.session?.projectId === projectId) return { ...this.session.status };
    const detail = this.session
      ? 'Unreal Editor is open for another project. Close it there first.'
      : this.lastFailure?.projectId === projectId
        ? this.lastFailure.detail
        : '';
    return {
      state: !this.session && this.lastFailure?.projectId === projectId ? 'failed' : 'stopped',
      detail,
      url: '',
      projectFile: '',
      startedAt: null,
      attached: false,
    };
  }

  /** Begins starting the editor and returns at once. Use waitUntilReady for the result. */
  async start(projectId: string): Promise<UnrealStatus> {
    if (this.session) {
      if (this.session.projectId === projectId) return this.status(projectId);
      throw new Error('Unreal Editor is already open for another project. Close it first.');
    }
    const options = await this.deps.options();
    if (!options.noticeAccepted) {
      throw new Error('Unreal has not been connected before. Open the project in TurboMesh and press "Open Unreal" once to read Epic’s notice.');
    }
    // Reserve the slot before further awaits so two callers cannot start two editors.
    const session: Session = {
      projectId,
      status: { state: 'starting', detail: 'Preparing the Unreal project…', url: '', projectFile: '', startedAt: new Date().toISOString(), attached: Boolean(options.attachUrl) },
      child: null,
      client: null,
      studioToolset: '',
      ready: Promise.resolve(),
      cancelled: false,
    };
    if (this.session) throw new Error('Unreal Editor is already starting.');
    this.session = session;
    this.lastFailure = null;
    try {
      await this.launch(session, options);
    } catch (error) {
      this.end(session, (error as Error).message);
      throw error;
    }
    session.ready = this.connect(session).catch(async (error: Error) => {
      const detail = error.message;
      await killTree(session.child?.pid);
      this.end(session, detail);
      throw error;
    });
    // The failure is reported through status and waitUntilReady.
    session.ready.catch(() => undefined);
    this.changed(projectId);
    return this.status(projectId);
  }

  private async launch(session: Session, options: { hidden: boolean; attachUrl: string }): Promise<void> {
    if (options.attachUrl) {
      session.status.url = options.attachUrl;
      session.status.detail = 'Connecting to the Unreal Editor you opened…';
      return;
    }
    const engine = await this.deps.engine();
    const project = await this.deps.project(session.projectId);
    const uproject = await ensureUnrealProject(project.directory, project.name, engine.version);
    const port = await freePort();
    const logFile = path.join(project.directory, 'unreal', 'editor.log');
    await fs.rm(logFile, { force: true });
    session.status.projectFile = uproject;
    session.status.url = `http://127.0.0.1:${port}/mcp`;
    session.status.detail = 'Unreal Editor is starting. The first start can take several minutes.';
    const child = spawn(
      path.join(engine.path, 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe'),
      editorArgs(uproject, port, logFile, options.hidden),
      { env: { ...process.env, UE_PYTHONPATH: this.deps.pythonDir }, stdio: 'ignore', windowsHide: options.hidden },
    );
    session.child = child;
    child.on('error', (error) => this.end(session, `Could not start Unreal Editor: ${error.message}`));
    child.on('exit', (code) => this.end(session, `Unreal Editor closed (code ${code}). Details are in unreal/editor.log.`));
  }

  private async connect(session: Session): Promise<void> {
    const deadline = Date.now() + this.startTimeoutMs;
    let lastError = 'No reply.';
    while (Date.now() < deadline) {
      if (this.session !== session || session.cancelled) throw new Error(session.status.detail || 'Starting Unreal was cancelled.');
      const client = new Client({ name: 'the-game-gem', version: '0.1.0' });
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(session.status.url), { fetch: unrealFetch }), {
          timeout: 120_000,
        });
        session.client = client;
        // Toolsets register a while after the server opens, while shaders are still loading.
        const listing = textOf(await this.invoke(session, 'list_toolsets', {}, 300_000));
        const attached = session.status.attached;
        session.studioToolset = STUDIO_LISTING.exec(listing)?.[1] ?? '';
        if (SCENE_TOOLSET.test(listing) && (attached || session.studioToolset)) {
          if (!attached) {
            const opened = await this.invoke(
              session,
              'call_tool',
              { toolset_name: session.studioToolset, tool_name: 'open_level', arguments: { level_path: MAIN_LEVEL } },
              600_000,
            );
            if (opened.isError) throw new Error(`Unreal could not create the main level: ${textOf(opened)}`);
          }
          session.status.state = 'ready';
          session.status.detail = attached
            ? 'Connected to your running Unreal Editor. The studio import tool is only available in editors the studio starts.'
            : 'Connected.';
          this.changed(session.projectId);
          return;
        }
        lastError = 'The editor is still loading its tools.';
      } catch (error) {
        lastError = (error as Error).message;
        if (lastError.startsWith('Unreal could not create')) throw error;
      }
      session.client = null;
      await client.close().catch(() => undefined);
      await sleep(4000);
    }
    throw new Error(
      session.status.attached
        ? `Could not reach an Unreal MCP server at ${session.status.url}. In that editor, enable the "Unreal MCP" plugin and start the server. ${lastError}`
        : `Unreal did not become ready in time. ${lastError}`,
    );
  }

  /** Waits for the editor to be usable, for at most the given time. */
  async waitUntilReady(projectId: string, timeoutMs: number): Promise<UnrealStatus> {
    const session = this.session;
    if (session?.projectId === projectId) {
      await Promise.race([session.ready.catch(() => undefined), sleep(timeoutMs)]);
    }
    return this.status(projectId);
  }

  private ready(projectId: string): Session {
    const session = this.session;
    if (!session || session.projectId !== projectId) {
      throw new Error('Unreal Editor is not open for this project. Call unreal_start first.');
    }
    if (session.status.state !== 'ready') throw new Error(`Unreal is not ready yet: ${session.status.detail}`);
    return session;
  }

  private async invoke(session: Session, name: string, args: Record<string, unknown>, timeoutMs: number): Promise<UnrealReply> {
    const reply = await session.client!.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs });
    return { content: (reply.content ?? []) as UnrealContent[], isError: reply.isError === true };
  }

  /** Lists toolsets with blocked ones removed and the studio toolset under its stable name. */
  async listToolsets(projectId: string): Promise<UnrealReply> {
    const session = this.ready(projectId);
    const reply = await this.invoke(session, 'list_toolsets', {}, 300_000);
    return renamed(
      { ...reply, content: reply.content.map((c) => (c.type === 'text' ? { ...c, text: withoutBlocked(c.text ?? '') } : c)) },
      session.studioToolset,
      STUDIO_TOOLSET,
    );
  }

  async describeToolset(projectId: string, toolset: string): Promise<UnrealReply> {
    assertAllowed(toolset);
    const session = this.ready(projectId);
    const actual = toolset === STUDIO_TOOLSET ? session.studioToolset : toolset;
    const reply = await this.invoke(session, 'describe_toolset', { toolset_name: actual }, 300_000);
    return renamed(reply, session.studioToolset, STUDIO_TOOLSET);
  }

  async call(projectId: string, toolset: string, tool: string, args: Record<string, unknown> = {}): Promise<UnrealReply> {
    assertAllowed(toolset);
    const session = this.ready(projectId);
    const actual = toolset === STUDIO_TOOLSET ? session.studioToolset : toolset;
    if (!actual) throw new Error('The studio toolset is only available in an editor the studio started.');
    // Tool scripts and describe results use fully qualified names; accept either form.
    const prefix = [actual, toolset].find((name) => tool.startsWith(`${name}.`));
    const short = prefix ? tool.slice(prefix.length + 1) : tool;
    return this.invoke(session, 'call_tool', { toolset_name: actual, tool_name: short, arguments: args }, 900_000);
  }

  /** Calls a tool and returns its parsed returnValue, throwing on failure. */
  async value<T>(projectId: string, toolset: string, tool: string, args: Record<string, unknown> = {}): Promise<T> {
    const reply = await this.call(projectId, toolset, tool, args);
    const text = textOf(reply);
    if (reply.isError) throw new Error(`Unreal ${tool} failed: ${text.slice(0, 3000)}`);
    return (JSON.parse(text) as { returnValue: T }).returnValue;
  }

  async stop(projectId: string, save = true): Promise<void> {
    const session = this.session;
    if (!session || session.projectId !== projectId) return;
    if (save && session.status.state === 'ready' && !session.status.attached) {
      // The editor is ended by force, so unsaved work is written first.
      await this.value(projectId, STUDIO_TOOLSET, 'save_all').catch((error) =>
        console.error('Could not save before closing Unreal:', error),
      );
    }
    session.cancelled = true;
    this.session = null;
    await session.client?.close().catch(() => undefined);
    // An editor the user opened themselves is only disconnected.
    await killTree(session.child?.pid);
    this.changed(projectId);
  }

  async stopAll(): Promise<void> {
    if (this.session) await this.stop(this.session.projectId);
  }

  private end(session: Session, detail: string): void {
    if (this.session !== session) return;
    this.session = null;
    session.cancelled = true;
    session.status.detail = detail;
    this.lastFailure = { projectId: session.projectId, detail };
    void session.client?.close().catch(() => undefined);
    this.changed(session.projectId);
  }

  private changed(projectId: string): void {
    this.emit('changed', projectId);
  }
}

function assertAllowed(toolset: string): void {
  if (BLOCKED_TOOLSETS.test(toolset)) {
    throw new Error('The studio does not allow this toolset: games use original assets and agents stay on this studio’s servers.');
  }
}

/** Removes blocked entries, including their indented or continuation lines, from a toolset list. */
export function withoutBlocked(listing: string): string {
  let skipping = false;
  return listing
    .split('\n')
    .filter((line) => {
      const entry = /^- (\S+?):/.exec(line)?.[1];
      if (entry) skipping = BLOCKED_TOOLSETS.test(entry);
      return !skipping;
    })
    .join('\n');
}

function renamed(reply: UnrealReply, from: string, to: string): UnrealReply {
  if (!from) return reply;
  return { ...reply, content: reply.content.map((c) => (c.text ? { ...c, text: c.text.replaceAll(from, to) } : c)) };
}

export function textOf(reply: UnrealReply): string {
  return reply.content
    .filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join('\n');
}
