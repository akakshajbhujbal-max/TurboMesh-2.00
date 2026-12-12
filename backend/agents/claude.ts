/** Claude Code, non-interactive mode with streaming JSON output. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentEvent } from '../../shared/types';
import { runJsonLines, type LineParser } from './jsonl';
import { clip, MCP_SERVER_NAME, TOOL_TIMEOUT_SECONDS, type AgentAdapter, type RunContext, type RunOutcome } from './types';

export function claudeArgs(context: RunContext, mcpConfigFile: string): string[] {
  const { permissions } = context.settings;
  // File tools are deliberately not listed here: that would allow them anywhere on the computer.
  // acceptEdits already permits them inside the working folder, which is the project.
  const allowed = [`mcp__${MCP_SERVER_NAME}`];
  // The only built-in tools a studio agent receives. Without this list it would also get tools for
  // scheduling jobs, sending notifications and messaging the user's other sessions.
  // TodoWrite is its own checklist, which helps it through long builds.
  const builtin = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'TodoWrite'];
  if (permissions.allowShell) {
    allowed.push('Bash', 'PowerShell');
    builtin.push('Bash', 'PowerShell');
  }
  const args = [
    '--print',
    '--output-format',
    'stream-json',
    '--verbose',
    '--mcp-config',
    mcpConfigFile,
    '--strict-mcp-config',
    '--permission-mode',
    'acceptEdits',
    '--tools',
    builtin.join(','),
    '--allowedTools',
    allowed.join(','),
    '--append-system-prompt',
    context.instructions,
  ];
  if (!permissions.allowShell) args.push('--disallowedTools', 'Bash,PowerShell');
  if (context.model) args.push('--model', context.model);
  if (context.resumeSessionId) args.push('--resume', context.resumeSessionId);
  return args;
}

export function claudeMcpConfig(url: string, token: string): object {
  return {
    mcpServers: {
      [MCP_SERVER_NAME]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } },
    },
  };
}

/** Points Claude Code at the user's own service and key, when they set them. */
export function claudeEnvironment(context: RunContext): NodeJS.ProcessEnv {
  const env = { ...context.env };
  // Lets the studio start Claude Code even when it was itself opened from a Claude session.
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  const { baseUrl, apiKey } = context.endpoint;
  if (baseUrl) {
    env.ANTHROPIC_BASE_URL = baseUrl;
    // Claude Code also uses smaller models in the background; other services may not have them.
    if (context.model) {
      env.ANTHROPIC_DEFAULT_HAIKU_MODEL = context.model;
      env.ANTHROPIC_DEFAULT_SONNET_MODEL = context.model;
      env.ANTHROPIC_DEFAULT_OPUS_MODEL = context.model;
    }
    // A key meant for one service must not be offered to another.
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
  }
  if (apiKey) {
    const official = !baseUrl || new URL(baseUrl).hostname.endsWith('anthropic.com');
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    env[official ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN'] = apiKey;
  }
  return env;
}

type Block = Record<string, unknown>;

function blocks(message: Record<string, unknown>): Block[] {
  const content = (message.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) ? (content as Block[]) : [];
}

function toolOutput(content: unknown): string {
  if (!Array.isArray(content)) return clip(content ?? '');
  return clip(
    content
      .map((part: Block) => (part.type === 'text' ? String(part.text) : `[${String(part.type)}]`))
      .join('\n'),
  );
}

export function claudeParser(emit: (event: AgentEvent) => void): LineParser {
  let verdict: RunOutcome | null = null;
  const names = new Map<string, string>();
  return {
    push(message) {
      if (message.type === 'system' && message.subtype === 'init') {
        if (typeof message.session_id === 'string') emit({ kind: 'session', sessionId: message.session_id });
        const servers = (message.mcp_servers ?? []) as { name: string; status: string }[];
        const studio = servers.find((s) => s.name === MCP_SERVER_NAME);
        // "pending" means still connecting; anything else without a connection is a real problem.
        if (!studio || (studio.status !== 'connected' && studio.status !== 'pending')) {
          emit({ kind: 'error', message: `Claude Code could not connect to the studio tools (${studio?.status ?? 'not loaded'}).` });
        }
      } else if (message.type === 'assistant') {
        for (const block of blocks(message)) {
          if (block.type === 'text' && String(block.text).trim()) {
            emit({ kind: 'message', text: String(block.text) });
          } else if (block.type === 'tool_use') {
            names.set(String(block.id), String(block.name));
            emit({ kind: 'tool_start', callId: String(block.id), name: String(block.name), input: clip(block.input) });
          }
        }
      } else if (message.type === 'user') {
        for (const block of blocks(message)) {
          if (block.type !== 'tool_result') continue;
          const callId = String(block.tool_use_id);
          emit({
            kind: 'tool_end',
            callId,
            name: names.get(callId) ?? 'tool',
            output: toolOutput(block.content),
            isError: block.is_error === true,
          });
        }
      } else if (message.type === 'result') {
        const ok = message.is_error !== true && message.subtype === 'success';
        const text = typeof message.result === 'string' ? message.result : '';
        const cost = typeof message.total_cost_usd === 'number' ? `$${message.total_cost_usd.toFixed(4)} reported by Claude Code` : '';
        const denials = (message.permission_denials ?? []) as { tool_name?: string }[];
        if (denials.length) {
          emit({
            kind: 'notice',
            text: `Blocked by permissions: ${[...new Set(denials.map((d) => d.tool_name ?? 'tool'))].join(', ')}`,
          });
        }
        emit({ kind: 'result', ok, text, usage: cost });
        verdict = { ok, error: ok ? '' : text || `Claude Code stopped: ${String(message.subtype)}` };
      }
    },
    verdict: () => verdict,
  };
}

export const claudeAdapter: AgentAdapter = {
  id: 'claude',
  async start(context) {
    // The token goes in a file so it never appears in the process command line.
    const configFile = path.join(context.tempDir, 'mcp.json');
    await fs.writeFile(configFile, JSON.stringify(claudeMcpConfig(context.mcp.url, context.mcp.token)), {
      encoding: 'utf8',
      mode: 0o600,
    });
    return runJsonLines(
      { ...context, env: claudeEnvironment(context) },
      claudeArgs(context, configFile),
      context.prompt,
      claudeParser(context.emit),
      {
        MCP_TOOL_TIMEOUT: String(TOOL_TIMEOUT_SECONDS * 1000),
        // Unreal's tool descriptions and logs are far longer than Claude Code's default allows.
        MAX_MCP_OUTPUT_TOKENS: '200000',
      },
    );
  },
};
