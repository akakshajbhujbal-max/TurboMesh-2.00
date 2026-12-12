/**
 * Starts, records and stops agent runs. One agent builds the whole game. When asked to work until
 * the game is finished, the next run starts by itself for as long as the plan keeps moving.
 */
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentEvent, AgentId, ProjectDetail, ProjectKind, Role, Run, Settings, StampedAgentEvent, Task } from '../../shared/types';
import { newId, now, readJson, writeJson } from '../files';
import type { ProjectStore } from '../projects';
import { claudeAdapter } from './claude';
import { codexAdapter } from './codex';
import { customAdapter } from './custom';
import { hermesAdapter } from './hermes';
import { attachedModelNote, digest, GUIDED_MARKER, KIND_LABEL, scopeBrief } from './scope';
import type { AgentAdapter, Endpoint, RunHandle } from './types';

export interface RunRequest {
  projectId: string;
  agentId: AgentId;
  message: string;
  resume: boolean;
  /** Start further runs by itself until every task is done or blocked. */
  untilDone: boolean;
  /** Model for this run. Omitted or empty uses the one saved for the agent in settings. */
  model?: string;
}

export interface ManagerDependencies {
  projects: ProjectStore;
  settings(): Promise<Settings>;
  /** The instructions and tools for this kind of project, written for this agent. */
  role(kind: ProjectKind, agentId: AgentId): Promise<Role>;
  /** Returns the executable to use, or throws with a message the user can act on. */
  executable(agentId: AgentId): Promise<string>;
  endpoint(agentId: AgentId): Promise<Endpoint>;
  mcp: {
    grant(grant: {
      projectId: string;
      role: Role;
      runId: string;
      actor: string;
      emit?: (event: AgentEvent) => void;
    }): { url: string; token: string };
    revoke(token: string): void;
  };
  /** Releases questions an agent was waiting on when its run ends. */
  questions?: { cancelRun(runId: string, reason?: string): void };
}

/** Passes in a row that may change nothing before continuing is given up. This prevents an endless loop. */
export const STALLED_PASSES = 3;

/**
 * A conversation that runs for many passes carries all of its history into every call, so cost grows
 * with its length. The plan, notes and files already hold the memory, so after this many passes in a
 * row the next one starts a fresh conversation from a short digest instead.
 */
export const PASSES_PER_CONVERSATION = 4;

interface Chain {
  stalled: number;
  fingerprint: string;
  /** Passes since a conversation was started rather than resumed. */
  passes: number;
}

interface Live {
  run: Run;
  handle: RunHandle | null;
  stopRequested: boolean;
  finished: Promise<void>;
}

export const openTasks = (tasks: Task[]) => tasks.filter((t) => t.status === 'pending' || t.status === 'in_progress');

/** Tasks that can still be worked on: not finished, and not waiting for something that is stuck. */
export function workableTasks(tasks: Task[]): Task[] {
  const stuck = new Set(tasks.filter((t) => t.status === 'blocked' || t.status === 'failed').map((t) => t.id));
  for (let grew = true; grew; ) {
    grew = false;
    for (const task of openTasks(tasks)) {
      if (!stuck.has(task.id) && task.dependsOn.some((d) => stuck.has(d))) {
        stuck.add(task.id);
        grew = true;
      }
    }
  }
  return openTasks(tasks).filter((t) => !stuck.has(t.id));
}

type PromptProject = Pick<ProjectDetail, 'tasks' | 'assets' | 'spec' | 'kind' | 'length' | 'quality'> & Partial<Pick<ProjectDetail, 'references'>>;

const WHAT: Record<ProjectKind, string> = {
  game3d: 'the complete 3D game',
  game2d: 'the complete 2D game',
  model3d: 'the 3D model(s)',
  model2d: 'the 2D art',
};

export function buildPrompt(project: PromptProject, message: string, resume: boolean, guided = false): string {
  const parts: string[] = [];
  const what = WHAT[project.kind];
  if (!project.tasks.length) {
    parts.push(
      `Make ${what} described in this project, from start to finish.\n${scopeBrief(project)}\n` +
        'Call project_next now. It tells you the next step and what to call.',
    );
  } else {
    const remaining = openTasks(project.tasks);
    const state = resume ? '' : `\n${scopeBrief(project)}\n${digest(project)}`;
    parts.push(
      `${resume ? 'Continue' : 'Take over'} making ${what}.${state}\n` +
        (remaining.length
          ? `${remaining.length} task(s) are still open. Call project_next, work through them, and do not stop while any task can still be worked on.`
          : 'Every task is closed. Call project_next: it checks the work and tells you what is missing.'),
    );
  }
  const attached = attachedModelNote({ kind: project.kind, references: project.references ?? [] });
  if (attached) parts.push(attached);
  if (guided) {
    parts.push(
      'Method: call project_next, do exactly the step it gives, then call project_next again. Do not end your turn with a message while project_next still returns a task.',
    );
  }
  if (message.trim()) parts.push(`Message from the user (it takes priority over the plan):\n${message.trim()}`);
  return parts.join('\n\n');
}

export class AgentManager extends EventEmitter {
  private readonly live = new Map<string, Live>();
  private readonly adapters: Record<AgentId, AgentAdapter> = {
    claude: claudeAdapter,
    codex: codexAdapter,
    hermes: hermesAdapter,
    custom: customAdapter,
  };
  private readonly starting = new Set<string>();
  /** Projects whose automatic continuing the user has ended. */
  private readonly halted = new Set<string>();

  constructor(private readonly deps: ManagerDependencies) {
    super();
  }

  private async runsDir(projectId: string): Promise<string> {
    return path.join(await this.deps.projects.directory(projectId), 'state', 'runs');
  }

  async list(projectId: string): Promise<Run[]> {
    const folder = await this.runsDir(projectId);
    let names: string[] = [];
    try {
      names = await fs.readdir(folder);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const runs: Run[] = [];
    for (const name of names.filter((n) => n.endsWith('.json'))) {
      const stored = await readJson<Run | null>(path.join(folder, name), null);
      if (!stored) continue;
      const active = this.live.get(stored.id);
      if (active) runs.push({ ...active.run });
      // A run marked running that this process does not own was cut off by a crash or shutdown.
      else if (stored.status === 'running') runs.push({ ...stored, status: 'interrupted' });
      else runs.push(stored);
    }
    return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  active(): Run[] {
    return [...this.live.values()].map((l) => ({ ...l.run }));
  }

  async events(projectId: string, runId: string): Promise<StampedAgentEvent[]> {
    let text = '';
    try {
      text = await fs.readFile(path.join(await this.runsDir(projectId), `${runId}.jsonl`), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return text
      .split('\n')
      .filter(Boolean)
      .slice(-2000)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as StampedAgentEvent];
        } catch {
          return [];
        }
      });
  }

  async start(request: RunRequest): Promise<Run> {
    this.halted.delete(request.projectId);
    return this.guarded(request, null);
  }

  private async guarded(request: RunRequest, chain: Chain | null): Promise<Run> {
    // One agent per project: a second would overwrite the first one's Blender and Unreal work.
    if (this.starting.has(request.projectId) || this.active().some((r) => r.projectId === request.projectId)) {
      throw new Error('An agent is already working on this game. Stop it first.');
    }
    this.starting.add(request.projectId);
    try {
      return await this.begin(request, chain);
    } finally {
      this.starting.delete(request.projectId);
    }
  }

  private async begin(request: RunRequest, chain: Chain | null): Promise<Run> {
    const settings = await this.deps.settings();
    const project = await this.deps.projects.get(request.projectId);
    const role = await this.deps.role(project.kind, request.agentId);
    const sessionKey = request.agentId;
    const resumeSessionId = request.resume ? (project.sessions[sessionKey] ?? null) : null;
    if (request.resume && !resumeSessionId) throw new Error('There is no earlier session of this agent to resume.');

    const executable = await this.deps.executable(request.agentId);
    const endpoint = await this.deps.endpoint(request.agentId);
    // A model chosen for this run wins; otherwise the one saved for the agent in settings.
    const model = (request.model ?? '').trim() || settings.agents[request.agentId].model;
    const run: Run = {
      id: newId('run'),
      projectId: project.id,
      agentId: request.agentId,
      model,
      untilDone: request.untilDone,
      status: 'running',
      sessionId: resumeSessionId,
      startedAt: now(),
      endedAt: null,
      error: null,
    };
    const folder = await this.runsDir(project.id);
    await fs.mkdir(folder, { recursive: true });
    await writeJson(path.join(folder, `${run.id}.json`), run);

    let writes: Promise<unknown> = Promise.resolve();
    const emit = (event: AgentEvent) => {
      const stamped = { ...event, at: now() } as StampedAgentEvent;
      if (event.kind === 'session') {
        run.sessionId = event.sessionId;
        writes = writes
          .then(() => this.deps.projects.setSession(project.id, sessionKey, event.sessionId))
          .catch((error) => console.error('Could not save the session id:', error));
      }
      writes = writes
        .then(() => fs.appendFile(path.join(folder, `${run.id}.jsonl`), `${JSON.stringify(stamped)}\n`, 'utf8'))
        .catch((error) => console.error('Could not record an agent event:', error));
      this.emit('event', { runId: run.id, projectId: project.id, event: stamped });
    };

    const actor = request.agentId === 'claude' ? 'Claude' : `Agent (${request.agentId})`;
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gamegem-run-'));
    const grant = this.deps.mcp.grant({ projectId: project.id, role, runId: run.id, actor, emit });
    let settle: () => void = () => undefined;
    const entry: Live = { run, handle: null, stopRequested: false, finished: new Promise((resolve) => (settle = resolve)) };
    this.live.set(run.id, entry);
    const guided = role.instructions.includes(GUIDED_MARKER);
    const prompt = buildPrompt(project, request.message, Boolean(resumeSessionId), guided);
    // The chat shows what the person typed; the first pass is their description of the project.
    const typed = request.message.trim() || (chain || project.tasks.length ? '' : project.prompt);
    if (typed) emit({ kind: 'user', text: typed });
    else emit({ kind: 'notice', text: `Next pass started by the studio (${KIND_LABEL[project.kind]}).` });
    emit({ kind: 'prompt', text: prompt });

    const finish = async (ok: boolean, error: string) => {
      this.deps.mcp.revoke(grant.token);
      this.deps.questions?.cancelRun(run.id, 'The run ended before this was answered.');
      run.status = entry.stopRequested ? 'stopped' : ok ? 'completed' : 'failed';
      run.error = run.status === 'failed' ? error : null;
      run.endedAt = now();
      if (run.error) emit({ kind: 'error', message: run.error });
      try {
        await writes;
        await writeJson(path.join(folder, `${run.id}.json`), run);
        await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } finally {
        this.live.delete(run.id);
      }
      await this.deps.projects.log(
        project.id,
        actor,
        `Agent run ${run.status}.${run.error ? ` ${run.error.slice(0, 300)}` : ''}`,
        run.status === 'failed' ? 'error' : 'info',
      );
      this.emit('runs', project.id);
      if (run.status === 'completed' && request.untilDone) await this.continueIfUnfinished(request, chain);
    };

    try {
      entry.handle = await this.adapters[request.agentId].start({
        executable,
        cwd: project.directory,
        prompt,
        instructions: role.instructions,
        resumeSessionId,
        mcp: { url: grant.url, token: grant.token },
        model,
        endpoint,
        settings,
        tempDir,
        env: { ...process.env },
        emit,
      });
    } catch (error) {
      await finish(false, (error as Error).message).finally(settle);
      return { ...run };
    }

    void entry.handle.done
      .then((outcome) => finish(outcome.ok, outcome.error))
      .catch((error) => console.error('Could not finish an agent run:', error))
      .finally(settle);
    if (entry.stopRequested) await entry.handle.stop();
    this.emit('runs', project.id);
    return { ...run };
  }

  /** Changes whenever the plan, the specification, an asset or the Unreal content changes. */
  private async progress(project: ProjectDetail): Promise<string> {
    let newest = 0;
    let count = 0;
    const walk = async (folder: string): Promise<void> => {
      const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) await walk(full);
        else {
          count += 1;
          newest = Math.max(newest, (await fs.stat(full)).mtimeMs);
        }
      }
    };
    for (const folder of [['unreal', 'Content'], ['docs'], ['exports'], ['web']]) await walk(path.join(project.directory, ...folder));
    return JSON.stringify([
      project.spec?.updatedAt,
      project.tasks.map((t) => [t.status, t.notes.length]),
      project.assets.map((a) => a.updatedAt),
      count,
      newest,
    ]);
  }

  private async continueIfUnfinished(request: RunRequest, previous: Chain | null): Promise<void> {
    if (this.halted.has(request.projectId)) return;
    try {
      const project = await this.deps.projects.get(request.projectId);
      const say = (message: string, level: 'info' | 'warning' = 'info') =>
        this.deps.projects.log(project.id, 'Studio', message, level);
      const workable = workableTasks(project.tasks);
      if (project.tasks.length && !workable.length) {
        const stuck = project.tasks.filter((t) => t.status !== 'done');
        await say(
          stuck.length
            ? `Stopped: ${stuck.length} task(s) cannot continue: ${stuck.map((t) => t.title).join('; ').slice(0, 600)}`
            : 'Every task in the plan is marked done.',
          stuck.length ? 'warning' : 'info',
        );
        return;
      }
      const fingerprint = await this.progress(project);
      const stalled = previous && previous.fingerprint === fingerprint ? previous.stalled + 1 : 0;
      if (stalled >= STALLED_PASSES) {
        await say(`Stopped: the last ${STALLED_PASSES} passes changed nothing. Read the agent's last message, then press Continue.`, 'warning');
        return;
      }
      if (this.halted.has(request.projectId)) return;
      await say(`Starting the next pass: ${workable.length || 'planning'} task(s) to go.`);
      const passes = (previous?.passes ?? 0) + 1;
      // Past the limit a fresh conversation takes over from the project's own notes: much cheaper.
      const rollover = passes >= PASSES_PER_CONVERSATION;
      await this.guarded(
        { ...request, message: '', resume: Boolean(project.sessions[request.agentId]) && !rollover },
        { stalled, fingerprint, passes: rollover ? 0 : passes },
      );
    } catch (error) {
      await this.deps.projects
        .log(request.projectId, 'Studio', `Could not continue automatically: ${(error as Error).message}`, 'error')
        .catch(() => undefined);
    }
  }

  async stop(runId: string): Promise<void> {
    const entry = this.live.get(runId);
    if (!entry) return;
    this.halted.add(entry.run.projectId);
    entry.stopRequested = true;
    await entry.handle?.stop();
    await entry.finished;
  }

  async stopAll(): Promise<void> {
    for (const entry of this.live.values()) this.halted.add(entry.run.projectId);
    await Promise.all([...this.live.keys()].map((id) => this.stop(id)));
  }

  /** Resolves when the run has ended and been recorded (and any automatic follow-up has started). */
  wait(runId: string): Promise<void> {
    return this.live.get(runId)?.finished ?? Promise.resolve();
  }
}

