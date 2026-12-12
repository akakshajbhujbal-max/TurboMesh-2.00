import type { AgentEvent, AgentId, ApiFormat, Settings } from '../../shared/types';

export const MCP_SERVER_NAME = 'gamegem';

/** How long one tool call may take. Long enough for any bake, build or render; only a hang reaches it. */
export const TOOL_TIMEOUT_SECONDS = 4 * 60 * 60;

/** The user's own model service. All empty means the agent's normal sign-in and service. */
export interface Endpoint {
  baseUrl: string;
  apiKey: string;
  format: ApiFormat;
}

export interface RunContext {
  executable: string;
  cwd: string;
  prompt: string;
  /** Role instructions. Adapters without a system-prompt option place them before the prompt. */
  instructions: string;
  resumeSessionId: string | null;
  mcp: { url: string; token: string };
  model: string;
  endpoint: Endpoint;
  settings: Settings;
  /** Private folder for this run's temporary files. Removed afterwards. */
  tempDir: string;
  env: NodeJS.ProcessEnv;
  emit(event: AgentEvent): void;
}

export interface RunOutcome {
  ok: boolean;
  error: string;
}

export interface RunHandle {
  done: Promise<RunOutcome>;
  stop(): Promise<void>;
}

export interface AgentAdapter {
  id: AgentId;
  start(context: RunContext): Promise<RunHandle>;
}

export function clip(value: unknown, limit = 4000): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  return text.length > limit ? `${text.slice(0, limit)}\n… (${text.length - limit} more characters)` : text;
}
