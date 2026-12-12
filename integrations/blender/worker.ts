/** Runs one headless Blender per project and exchanges one JSON line per request. */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { killTree, launch, onLines } from '../../backend/process';

const PREFIX = '@@GAMEGEM@@';

interface Reply {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export class BlenderWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<void> | null = null;
  private readonly pending = new Map<number, Pending>();
  private queue: Promise<unknown> = Promise.resolve();
  private nextId = 1;
  private log: string[] = [];

  constructor(
    private readonly executable: string,
    private readonly script: string,
    private readonly projectDir: string,
  ) {}

  get running(): boolean {
    return this.child !== null;
  }

  /** Requests are serialised: one Blender scene cannot be edited concurrently. */
  request<T>(action: string, args: object, timeoutMs: number): Promise<T> {
    const work = async (): Promise<T> => {
      await this.start();
      const id = this.nextId++;
      const reply = this.wait<T>(id, timeoutMs, `The Blender "${action}" operation`);
      this.child!.stdin.write(`${JSON.stringify({ id, action, args })}\n`, 'utf8');
      return reply;
    };
    const result = this.queue.then(work, work);
    this.queue = result.catch(() => undefined);
    return result;
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.fail('Blender was stopped.');
    await killTree(child.pid);
  }

  private start(): Promise<void> {
    if (this.child && !this.starting) return Promise.resolve();
    this.starting ??= (async () => {
      this.log = [];
      const child = launch(
        {
          file: this.executable,
          args: [
            '--background',
            '--factory-startup',
            '--disable-autoexec',
            '--python-exit-code',
            '1',
            '--python',
            this.script,
            '--',
            '--project',
            this.projectDir,
          ],
          env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
        },
        path.dirname(this.script),
      );
      this.child = child;
      const ready = this.wait(0, 120_000, 'Starting Blender');
      onLines(child.stdout, (line) => this.read(child, line));
      onLines(child.stderr, (line) => this.remember(line));
      child.stdin.on('error', () => undefined);
      child.on('error', (error) => {
        if (this.child === child) this.fail(`Could not start Blender: ${error.message}`);
      });
      child.on('close', (code) => {
        if (this.child === child) this.fail(`Blender exited unexpectedly (code ${code}).\n${this.log.slice(-30).join('\n')}`);
      });
      await ready;
    })().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private wait<T>(id: number, timeoutMs: number, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${what} took longer than ${Math.round(timeoutMs / 1000)} s. Blender was restarted; the last saved scene is kept.`));
        void this.stop();
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    });
  }

  private read(child: ChildProcessWithoutNullStreams, line: string): void {
    if (this.child !== child) return;
    if (!line.startsWith(PREFIX)) {
      this.remember(line);
      return;
    }
    let reply: Reply;
    try {
      reply = JSON.parse(line.slice(PREFIX.length)) as Reply;
    } catch {
      this.remember(line);
      return;
    }
    const pending = this.pending.get(reply.id);
    if (!pending) return;
    this.pending.delete(reply.id);
    clearTimeout(pending.timer);
    if (reply.ok) pending.resolve(reply.result);
    else pending.reject(new Error(reply.error ?? 'Blender reported an unknown error.'));
    // A failed startup reply means the process is useless.
    if (reply.id === 0 && !reply.ok) void this.stop();
  }

  private remember(line: string): void {
    if (!line.trim()) return;
    this.log.push(line);
    if (this.log.length > 200) this.log.splice(0, this.log.length - 200);
  }

  private fail(reason: string): void {
    this.child = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this.pending.clear();
  }
}

export class BlenderManager {
  private readonly workers = new Map<string, { executable: string; worker: BlenderWorker }>();

  constructor(
    private readonly script: string,
    private readonly resolve: () => Promise<{ executable: string; timeoutMs: number }>,
    private readonly projectDirectory: (projectId: string) => Promise<string>,
  ) {}

  async request<T>(projectId: string, action: string, args: object = {}): Promise<T> {
    const { executable, timeoutMs } = await this.resolve();
    const directory = await this.projectDirectory(projectId);
    const previous = this.workers.get(projectId);
    if (previous && previous.executable !== executable) {
      this.workers.delete(projectId);
      await previous.worker.stop();
    }
    // Read again: another call may have created the worker while we were waiting.
    let entry = this.workers.get(projectId);
    if (!entry) {
      entry = { executable, worker: new BlenderWorker(executable, this.script, directory) };
      this.workers.set(projectId, entry);
    }
    return entry.worker.request<T>(action, args, timeoutMs);
  }

  async stop(projectId: string): Promise<void> {
    const entry = this.workers.get(projectId);
    this.workers.delete(projectId);
    await entry?.worker.stop();
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.workers.keys()].map((id) => this.stop(id)));
  }
}
