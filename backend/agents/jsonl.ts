/** Shared runner for command-line agents that read a prompt on stdin and print JSON lines. */
import { killTree, launch, onLines, resolveCommand } from '../process';
import { clip, type RunContext, type RunHandle, type RunOutcome } from './types';

export interface LineParser {
  /** Handles one parsed object. */
  push(message: Record<string, unknown>): void;
  /** The agent's own verdict, or null if it never reported one. */
  verdict(): RunOutcome | null;
}

export async function runJsonLines(
  context: RunContext,
  args: string[],
  stdin: string,
  parser: LineParser,
  extraEnv: Record<string, string> = {},
): Promise<RunHandle> {
  const command = resolveCommand(context.executable, args, { ...context.env, ...extraEnv });
  const child = launch(command, context.cwd);
  let stderr = '';
  let stray = '';

  onLines(child.stdout, (line) => {
    if (!line.trim()) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      stray = `${stray}${line}\n`.slice(-4000);
      return;
    }
    if (typeof message !== 'object' || message === null) return;
    try {
      parser.push(message as Record<string, unknown>);
    } catch (error) {
      context.emit({ kind: 'error', message: `Could not read an agent message: ${(error as Error).message}` });
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-8000);
  });
  // The agent may exit before reading its prompt; that failure is reported through the exit code.
  child.stdin.on('error', () => undefined);
  child.stdin.end(stdin, 'utf8');

  const done = new Promise<RunOutcome>((resolve) => {
    child.on('error', (error) => resolve({ ok: false, error: `Could not start the agent: ${error.message}` }));
    child.on('close', (code) => {
      const verdict = parser.verdict();
      if (code === 0 && verdict?.ok) return resolve(verdict);
      if (verdict && !verdict.ok) return resolve(verdict);
      const detail = clip((stderr.trim() || stray.trim() || 'No error output.').slice(-2000));
      resolve({
        ok: false,
        error:
          code === 0
            ? `The agent exited without reporting a result. ${detail}`
            : `The agent exited with code ${code}. ${detail}`,
      });
    });
  });

  return { done, stop: () => killTree(child.pid) };
}
