/** Launching external programs without a shell, so arguments are never interpreted as commands. */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface Command {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * Turns an executable path into something spawn() can run directly. npm installs `.cmd` shims on
 * Windows; running those needs cmd.exe, which would re-parse our arguments, so we run the script
 * the shim points to with Node instead.
 */
export function resolveCommand(executable: string, args: string[], env: NodeJS.ProcessEnv): Command {
  const extension = path.extname(executable).toLowerCase();
  if (extension === '.js' || extension === '.mjs' || extension === '.cjs') {
    return nodeCommand(executable, args, env);
  }
  if (extension === '.cmd' || extension === '.bat') {
    const text = readFileSync(executable, 'utf8');
    const match = /"%(?:~dp0|dp0%)\\?([^"]+?\.(?:c|m)?js)"/i.exec(text);
    if (match?.[1]) return nodeCommand(path.join(path.dirname(executable), match[1]), args, env);
    const binary = /"%(?:~dp0|dp0%)\\?([^"]+?\.exe)"\s+%\*/i.exec(text);
    if (binary?.[1]) return { file: path.join(path.dirname(executable), binary[1]), args, env };
    throw new Error(`Cannot launch ${executable} safely. Point Settings at the program's .exe or .js file.`);
  }
  if (extension === '.ps1') throw new Error('PowerShell scripts cannot be used as an agent executable.');
  return { file: executable, args, env };
}

function nodeCommand(script: string, args: string[], env: NodeJS.ProcessEnv): Command {
  // Inside Electron, execPath is Electron itself; this variable makes it behave as Node.
  return { file: process.execPath, args: [script, ...args], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } };
}

export function launch(command: Command, cwd: string): ChildProcessWithoutNullStreams {
  return spawn(command.file, command.args, {
    cwd,
    env: command.env,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

/** Ends a process and everything it started. */
export function killTree(pid: number | undefined): Promise<void> {
  if (!pid) return Promise.resolve();
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    } else {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
      resolve();
    }
  });
}

export function capture(
  executable: string,
  args: string[],
  timeoutMs = 20000,
): Promise<{ ok: boolean; stdout: string; stderr: string; error: string }> {
  return new Promise((resolve) => {
    let command: Command;
    try {
      command = resolveCommand(executable, args, process.env);
    } catch (error) {
      resolve({ ok: false, stdout: '', stderr: '', error: (error as Error).message });
      return;
    }
    execFile(
      command.file,
      command.args,
      { env: command.env, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr, error: error?.message ?? '' }),
    );
  });
}

/** Splits a byte stream into lines, keeping partial lines until they are complete. */
export function onLines(stream: NodeJS.ReadableStream, listener: (line: string) => void): void {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    pending += chunk;
    let newline = pending.indexOf('\n');
    while (newline >= 0) {
      listener(pending.slice(0, newline).replace(/\r$/, ''));
      pending = pending.slice(newline + 1);
      newline = pending.indexOf('\n');
    }
  });
  stream.on('end', () => {
    if (pending) listener(pending);
    pending = '';
  });
}
