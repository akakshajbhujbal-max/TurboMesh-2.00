/** Packages the game with Unreal's AutomationTool and checks that the result starts. */
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { exists } from '../../backend/files';
import { killTree } from '../../backend/process';
import type { PackageStatus } from '../../shared/types';
import { ensureUnrealProject, MAIN_LEVEL } from './project';

export interface PackagingDependencies {
  engine(): Promise<{ path: string; version: string }>;
  project(projectId: string): Promise<{ directory: string; name: string }>;
  /** Saves the open editor so the package contains the latest work. */
  saveEditor(projectId: string): Promise<void>;
}

interface Job {
  projectId: string;
  status: PackageStatus;
  child: ChildProcess | null;
  done: Promise<void>;
}

/** The command line is parsed by cmd.exe, so paths with characters it would interpret are refused. */
export function uatCommandLine(uat: string, uproject: string, archive: string, configuration: string): string {
  for (const value of [uat, uproject, archive]) {
    if (/["%!\r\n]/.test(value)) throw new Error(`This path cannot be used for packaging: ${value}`);
  }
  return [
    `"${uat}"`,
    'BuildCookRun',
    `"-project=${uproject}"`,
    '-platform=Win64',
    `-clientconfig=${configuration}`,
    '-cook',
    '-stage',
    '-pak',
    '-archive',
    `"-archivedirectory=${archive}"`,
    '-noP4',
    '-unattended',
    '-utf8output',
  ].join(' ');
}

export function failureSummary(log: string): string {
  const lines = log.split(/\r?\n/);
  const errors = lines.filter((line) => /\bERROR\b|Error:|BUILD FAILED|AutomationException|Visual Studio/i.test(line));
  return (errors.length ? errors.slice(-12) : lines.slice(-15)).join('\n');
}

export class Packager extends EventEmitter {
  private job: Job | null = null;
  private readonly finished = new Map<string, PackageStatus>();

  constructor(private readonly deps: PackagingDependencies) {
    super();
  }

  status(projectId: string): PackageStatus {
    if (this.job?.projectId === projectId) return { ...this.job.status };
    return this.finished.get(projectId) ?? { state: 'idle', detail: '', startedAt: null, endedAt: null, executable: '' };
  }

  async start(projectId: string, configuration: 'Development' | 'Shipping' = 'Development'): Promise<PackageStatus> {
    if (this.job) throw new Error('A package is already being built. Wait for it to finish.');
    const job: Job = {
      projectId,
      status: { state: 'running', detail: 'Preparing…', startedAt: new Date().toISOString(), endedAt: null, executable: '' },
      child: null,
      done: Promise.resolve(),
    };
    this.job = job;
    try {
      const engine = await this.deps.engine();
      const project = await this.deps.project(projectId);
      const uproject = await ensureUnrealProject(project.directory, project.name, engine.version);
      if (!(await exists(path.join(project.directory, 'unreal', 'Content', ...MAIN_LEVEL.split('/').slice(2)) + '.umap'))) {
        throw new Error('There is no level to package yet. Open Unreal once so the main level is created.');
      }
      await this.deps.saveEditor(projectId);
      const builds = path.join(project.directory, 'builds');
      await fs.mkdir(builds, { recursive: true });
      const logFile = path.join(builds, 'package.log');
      const uat = path.join(engine.path, 'Engine', 'Build', 'BatchFiles', 'RunUAT.bat');
      const line = uatCommandLine(uat, uproject, builds, configuration);
      const log = createWriteStream(logFile);
      const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
        windowsVerbatimArguments: true,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      job.child = child;
      job.status.detail = 'Cooking and packaging. This usually takes several minutes.';
      child.stdout!.pipe(log, { end: false });
      child.stderr!.pipe(log, { end: false });
      job.done = new Promise<number | string>((resolve) => {
        child.on('error', (error) => resolve(error.message));
        child.on('close', (code) => resolve(code ?? -1));
      }).then(async (code) => {
        await new Promise<void>((resolve) => log.end(resolve));
        const executable = path.join(builds, 'Windows', `${path.basename(uproject, '.uproject')}.exe`);
        if (code === 0 && (await exists(executable))) {
          this.finish(job, 'succeeded', 'The Windows build is ready.', executable);
        } else {
          const text = await fs.readFile(logFile, 'utf8').catch(() => '');
          this.finish(job, 'failed', `Packaging failed (code ${code}). Full log: builds/package.log\n${failureSummary(text)}`, '');
        }
      });
      this.emit('changed', projectId);
      return this.status(projectId);
    } catch (error) {
      this.finish(job, 'failed', (error as Error).message, '');
      throw error;
    }
  }

  async wait(projectId: string, timeoutMs: number): Promise<PackageStatus> {
    if (this.job?.projectId === projectId) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([this.job.done, new Promise((resolve) => (timer = setTimeout(resolve, timeoutMs)))]);
      clearTimeout(timer);
    }
    return this.status(projectId);
  }

  async stopAll(): Promise<void> {
    const job = this.job;
    if (!job) return;
    await killTree(job.child?.pid);
    await job.done;
  }

  private finish(job: Job, state: 'succeeded' | 'failed', detail: string, executable: string): void {
    job.status = { ...job.status, state, detail, executable, endedAt: new Date().toISOString() };
    this.finished.set(job.projectId, job.status);
    if (this.job === job) this.job = null;
    this.emit('changed', job.projectId);
  }
}

export interface LaunchReport {
  started: boolean;
  mapLoaded: boolean;
  problems: string[];
  logFile: string;
}

/**
 * Starts a packaged build off screen, waits for it to load its first level, then closes it. This
 * proves the game launches; it says nothing about whether the game can be played to the end.
 */
export async function checkBuildLaunches(executable: string, logFile: string, timeoutMs = 120_000): Promise<LaunchReport> {
  await fs.rm(logFile, { force: true });
  const child = spawn(executable, ['-RenderOffScreen', '-unattended', '-nosplash', '-nosound', `-abslog=${logFile}`], {
    cwd: path.dirname(executable),
    stdio: 'ignore',
    windowsHide: true,
  });
  let exited = false;
  let failure = '';
  child.on('exit', () => (exited = true));
  child.on('error', (error) => ((exited = true), (failure = error.message)));
  const deadline = Date.now() + timeoutMs;
  let log = '';
  let loadedAt = 0;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    log = await fs.readFile(logFile, 'utf8').catch(() => log);
    if (!loadedAt && /Engine is initialized|Bringing up level for play took/.test(log)) loadedAt = Date.now();
    // A few seconds of running catches crashes that happen just after loading.
    if (exited || (loadedAt && Date.now() - loadedAt > 8000)) break;
  }
  const crashedEarly = exited;
  // The launcher starts the real game as a child process, so the whole tree is closed.
  await killTree(child.pid);
  log = await fs.readFile(logFile, 'utf8').catch(() => log);
  const problems = log
    .split(/\r?\n/)
    .filter((line) => /Fatal error|LowLevelFatalError|Unhandled Exception|: Error:/.test(line))
    .slice(0, 20);
  if (failure) problems.unshift(failure);
  if (crashedEarly) problems.unshift('The game closed by itself during the launch check.');
  return {
    started: Boolean(loadedAt) && !crashedEarly,
    mapLoaded: /Bringing up level for play took|LoadMap\(\S*\/Game\//.test(log),
    problems,
    logFile,
  };
}
