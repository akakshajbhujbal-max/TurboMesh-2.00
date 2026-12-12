/**
 * OpenAI Codex CLI, `codex exec --json`. Written from codex-rs/exec at release rust-v0.172.0.
 * Not yet tested against a real installation.
 */
import type { AgentEvent } from '../../shared/types';
import { runJsonLines, type LineParser } from './jsonl';
import { clip, MCP_SERVER_NAME, TOOL_TIMEOUT_SECONDS, type AgentAdapter, type RunContext, type RunOutcome } from './types';

const TOKEN_VARIABLE = 'GAMEGEM_MCP_TOKEN';
const KEY_VARIABLE = 'GAMEGEM_API_KEY';

export function codexArgs(context: RunContext): string[] {
  const server = `mcp_servers.${MCP_SERVER_NAME}`;
  const quoted = (value: string) => JSON.stringify(value);
  const args = [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--cd',
    context.cwd,
    '--sandbox',
    context.settings.permissions.codexSandbox,
    '-c',
    `${server}.url=${quoted(context.mcp.url)}`,
    '-c',
    `${server}.bearer_token_env_var=${quoted(TOKEN_VARIABLE)}`,
    // exec mode cannot ask the user, so the studio's own tools are approved in advance.
    '-c',
    `${server}.default_tools_approval_mode="approve"`,
    '-c',
    `${server}.tool_timeout_sec=${TOOL_TIMEOUT_SECONDS}`,
    '-c',
    `${server}.required=true`,
  ];
  if (context.endpoint.baseUrl) {
    const provider = 'model_providers.gamegem_endpoint';
    args.push(
      '-c', 'model_provider="gamegem_endpoint"',
      '-c', `${provider}.name="Custom endpoint"`,
      '-c', `${provider}.base_url=${quoted(context.endpoint.baseUrl)}`,
      // Current Codex versions speak only the Responses API.
      '-c', `${provider}.wire_api="responses"`,
    );
    if (context.endpoint.apiKey) args.push('-c', `${provider}.env_key="${KEY_VARIABLE}"`);
  }
  if (context.model) args.push('--model', context.model);  if (context.resumeSessionId) args.push('resume', context.resumeSessionId);
  args.push('-');
  return args;
}

export function codexParser(emit: (event: AgentEvent) => void): LineParser {
  let verdict: RunOutcome | null = null;
  let lastMessage = '';
  const item = (phase: string, value: Record<string, unknown>) => {
    const id = String(value.id);
    const finished = phase === 'item.completed';
    switch (value.type) {
      case 'agent_message':
        if (finished) {
          lastMessage = String(value.text);
          emit({ kind: 'message', text: lastMessage });
        }
        break;
      case 'reasoning':
        if (finished) emit({ kind: 'reasoning', text: String(value.text) });
        break;
      case 'mcp_tool_call':
      case 'command_execution': {
        const mcp = value.type === 'mcp_tool_call';
        const name = mcp ? `${String(value.server)}.${String(value.tool)}` : 'shell';
        if (phase === 'item.started') {
          emit({ kind: 'tool_start', callId: id, name, input: clip(mcp ? value.arguments : value.command) });
        } else if (finished) {
          const failure = (value.error as { message?: string } | null | undefined)?.message;
          emit({
            kind: 'tool_end',
            callId: id,
            name,
            output: clip(mcp ? (failure ?? value.result ?? '') : value.aggregated_output),
            isError: value.status !== 'completed',
          });
        }
        break;
      }
      case 'file_change':
        if (finished) {
          const changes = (value.changes ?? []) as { path: string; kind: string }[];
          emit({ kind: 'notice', text: `File changes (${String(value.status)}): ${changes.map((c) => `${c.kind} ${c.path}`).join(', ')}` });
        }
        break;
      case 'todo_list': {
        const todos = (value.items ?? []) as { text: string; completed: boolean }[];
        if (finished) emit({ kind: 'notice', text: todos.map((t) => `${t.completed ? '✓' : '○'} ${t.text}`).join('\n') });
        break;
      }
      case 'error':
        if (finished) emit({ kind: 'error', message: String(value.message) });
        break;
    }
  };
  return {
    push(message) {
      switch (message.type) {
        case 'thread.started':
          emit({ kind: 'session', sessionId: String(message.thread_id) });
          break;
        case 'item.started':
        case 'item.updated':
        case 'item.completed':
          item(message.type, message.item as Record<string, unknown>);
          break;
        case 'turn.completed': {
          const usage = message.usage as { input_tokens?: number; output_tokens?: number } | undefined;
          const text = usage ? `${usage.input_tokens ?? 0} input / ${usage.output_tokens ?? 0} output tokens` : '';
          emit({ kind: 'result', ok: true, text: lastMessage, usage: text });
          verdict = { ok: true, error: '' };
          break;
        }
        case 'turn.failed': {
          const reason = (message.error as { message?: string } | undefined)?.message ?? 'Codex reported a failed turn.';
          emit({ kind: 'result', ok: false, text: reason, usage: '' });
          verdict = { ok: false, error: reason };
          break;
        }
        case 'error':
          // Codex also uses this for retries, so it is shown without deciding the outcome.
          emit({ kind: 'error', message: String(message.message) });
          break;
      }
    },
    verdict: () => verdict,
  };
}

export const codexAdapter: AgentAdapter = {
  id: 'codex',
  start(context) {
    const prompt = context.resumeSessionId ? context.prompt : `${context.instructions}\n\n---\n\n${context.prompt}`;
    const { apiKey, baseUrl } = context.endpoint;
    return runJsonLines(context, codexArgs(context), prompt, codexParser(context.emit), {
      [TOKEN_VARIABLE]: context.mcp.token,
      ...(apiKey && { [baseUrl ? KEY_VARIABLE : 'CODEX_API_KEY']: apiKey }),
    });
  },
};
