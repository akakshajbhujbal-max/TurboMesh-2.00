/**
 * Hermes Agent over the Agent Client Protocol (`hermes acp`): newline-delimited JSON-RPC on stdio.
 * ACP lets the studio hand over its MCP server per session without editing Hermes' own config.
 * Not yet tested against a real installation.
 */
import path from 'node:path';
import { killTree, launch, onLines, resolveCommand } from '../process';
import { clip, MCP_SERVER_NAME, type AgentAdapter, type RunContext, type RunOutcome } from './types';

interface Rpc {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

interface PermissionOption {
  optionId: string;
  kind: string;
}

export interface PermissionSubject {
  kind?: string;
  title?: string;
  locations?: { path: string }[];
}

function isInside(root: string, file: string): boolean {
  const relative = path.relative(root, path.resolve(root, file));
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

function permitted(call: PermissionSubject, projectDir: string, allowShell: boolean): boolean {
  switch (call.kind) {
    // Decided by kind first, so a command whose text mentions the studio gains nothing.
    case 'execute':
      return allowShell;
    case 'delete':
    case 'move':
      return false;
    case 'read':
    case 'search':
    case 'think':
      return true;
    case 'edit':
      // Edits are accepted only when every affected file is known to be inside the project.
      return Boolean(call.locations?.length) && call.locations!.every((l) => isInside(projectDir, l.path));
    default:
      return new RegExp(`^(mcp[_:. -]+)?${MCP_SERVER_NAME}\\b|^mcp[_]+${MCP_SERVER_NAME}_`, 'i').test(call.title ?? '');
  }
}

/** Answers a permission request using the studio's settings, since no dialog is shown. */
export function choosePermission(
  toolCall: PermissionSubject,
  options: PermissionOption[],
  projectDir: string,
  allowShell: boolean,
): { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } {
  const wanted = permitted(toolCall, projectDir, allowShell) ? 'allow_once' : 'reject_once';
  const option = options.find((o) => o.kind === wanted);
  return option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' };
}

export const hermesAdapter: AgentAdapter = {
  id: 'hermes',
  async start(context: RunContext) {
    const command = resolveCommand(context.executable, ['acp'], context.env);
    const child = launch(command, context.cwd);
    let stderr = '';
    let nextId = 1;
    let sessionId = '';
    let message = '';
    let thought = '';
    let replaying = false;
    let closed = false;
    const names = new Map<string, string>();
    const waiting = new Map<number | string, { resolve(value: unknown): void; reject(error: Error): void }>();

    const send = (payload: object) => {
      if (!closed) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`);
    };
    const request = <T>(method: string, params: object): Promise<T> => {
      const id = nextId++;
      return new Promise<T>((resolve, reject) => {
        if (closed) return reject(new Error('Hermes has exited.'));
        waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
        send({ id, method, params });
      });
    };
    const flush = () => {
      if (thought.trim()) context.emit({ kind: 'reasoning', text: thought });
      if (message.trim()) context.emit({ kind: 'message', text: message });
      thought = '';
      message = '';
    };

    const update = (value: Record<string, unknown>) => {
      if (replaying) return;
      const text = (value.content as { text?: string } | undefined)?.text ?? '';
      switch (value.sessionUpdate) {
        case 'agent_message_chunk':
          message += text;
          break;
        case 'agent_thought_chunk':
          thought += text;
          break;
        case 'tool_call': {
          flush();
          const callId = String(value.toolCallId);
          names.set(callId, String(value.title ?? 'tool'));
          context.emit({ kind: 'tool_start', callId, name: names.get(callId)!, input: clip(value.rawInput ?? '') });
          break;
        }
        case 'tool_call_update': {
          if (value.status !== 'completed' && value.status !== 'failed') break;
          const callId = String(value.toolCallId);
          context.emit({
            kind: 'tool_end',
            callId,
            name: names.get(callId) ?? 'tool',
            output: clip(value.rawOutput ?? value.content ?? ''),
            isError: value.status === 'failed',
          });
          break;
        }
        case 'plan': {
          const entries = (value.entries ?? []) as { content: string; status: string }[];
          context.emit({ kind: 'notice', text: entries.map((e) => `${e.status === 'completed' ? '✓' : '○'} ${e.content}`).join('\n') });
          break;
        }
      }
    };

    onLines(child.stdout, (line) => {
      let rpc: Rpc;
      try {
        rpc = JSON.parse(line) as Rpc;
      } catch {
        return;
      }
      if (rpc.method === undefined && rpc.id !== undefined) {
        const pending = waiting.get(rpc.id);
        waiting.delete(rpc.id);
        if (rpc.error) pending?.reject(new Error(rpc.error.message));
        else pending?.resolve(rpc.result);
      } else if (rpc.method === 'session/update') {
        update((rpc.params?.update ?? {}) as Record<string, unknown>);
      } else if (rpc.method === 'session/request_permission' && rpc.id !== undefined) {
        const toolCall = (rpc.params?.toolCall ?? {}) as PermissionSubject;
        const outcome = choosePermission(
          toolCall,
          (rpc.params?.options ?? []) as PermissionOption[],
          context.cwd,
          context.settings.permissions.allowShell,
        );
        const chosen = (rpc.params?.options as PermissionOption[] | undefined)?.find(
          (o) => outcome.outcome === 'selected' && o.optionId === outcome.optionId,
        );
        const verb = chosen?.kind.startsWith('allow') ? 'granted' : 'refused';
        context.emit({ kind: 'notice', text: `Permission ${verb}: ${toolCall.title ?? toolCall.kind ?? 'action'}` });
        send({ id: rpc.id, result: { outcome } });
      } else if (rpc.id !== undefined) {
        send({ id: rpc.id, error: { code: -32601, message: 'TurboMesh does not provide this method.' } });
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.stdin.on('error', () => undefined);

    const exited = new Promise<void>((resolve) => {
      const finish = (reason: string) => {
        if (closed) return;
        closed = true;
        for (const pending of waiting.values()) pending.reject(new Error(reason));
        waiting.clear();
        resolve();
      };
      child.on('error', (error) => finish(`Could not start Hermes: ${error.message}`));
      child.on('close', (code) => finish(`Hermes exited with code ${code}. ${stderr.trim().slice(-1500)}`));
    });

    const conversation = async (): Promise<RunOutcome> => {
      const hello = await request<{
        agentCapabilities?: { loadSession?: boolean; mcpCapabilities?: { http?: boolean } };
      }>('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      if (!hello.agentCapabilities?.mcpCapabilities?.http) {
        throw new Error('This Hermes version does not accept HTTP MCP servers over ACP, so the studio tools cannot be offered. Update Hermes.');
      }
      const servers = [
        {
          type: 'http',
          name: MCP_SERVER_NAME,
          url: context.mcp.url,
          headers: [{ name: 'Authorization', value: `Bearer ${context.mcp.token}` }],
        },
      ];
      if (context.resumeSessionId) {
        if (!hello.agentCapabilities.loadSession) throw new Error('This Hermes version cannot resume sessions.');
        // Loading replays the old conversation, which is already in the run history.
        replaying = true;
        await request('session/load', { sessionId: context.resumeSessionId, cwd: context.cwd, mcpServers: servers });
        replaying = false;
        sessionId = context.resumeSessionId;
      } else {
        const created = await request<{ sessionId: string }>('session/new', { cwd: context.cwd, mcpServers: servers });
        sessionId = created.sessionId;
      }
      context.emit({ kind: 'session', sessionId });
      const prompt = context.resumeSessionId ? context.prompt : `${context.instructions}\n\n---\n\n${context.prompt}`;
      const reply = await request<{ stopReason: string }>('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: prompt }],
      });
      const last = message;
      flush();
      const ok = reply.stopReason === 'end_turn';
      context.emit({ kind: 'result', ok, text: last, usage: '' });
      return { ok, error: ok ? '' : `Hermes stopped early: ${reply.stopReason}` };
    };

    const done = conversation()
      .catch((error: Error): RunOutcome => {
        flush();
        return { ok: false, error: error.message };
      })
      .then(async (outcome) => {
        await killTree(closed ? undefined : child.pid);
        await exited;
        return outcome;
      });

    return {
      done,
      async stop() {
        if (sessionId) send({ method: 'session/cancel', params: { sessionId } });
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
        if (!closed) await killTree(child.pid);
      },
    };
  },
};
