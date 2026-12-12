/**
 * Model names the studio offers for each agent, so a model can be picked in the chat instead of
 * typed in Settings. These are suggestions only: "Load from the service" asks the agent's own API
 * for the authoritative list, and any name may still be typed by hand.
 */
import type { AgentId } from './types';

export interface ModelChoice {
  /** Passed to the agent. Empty means "the agent's own default". */
  id: string;
  label: string;
  hint?: string;
}

export const DEFAULT_MODEL: ModelChoice = { id: '', label: 'Default model', hint: 'Whatever the agent is set up to use' };

/** Known model names per agent. Claude Code also accepts the short aliases. */
export const AGENT_MODELS: Record<AgentId, ModelChoice[]> = {
  claude: [
    { id: 'opus', label: 'Opus (alias)', hint: 'Strongest. Best for characters and hard modelling' },
    { id: 'sonnet', label: 'Sonnet (alias)', hint: 'Balanced. A good default for long builds' },
    { id: 'haiku', label: 'Haiku (alias)', hint: 'Fastest and cheapest. Simple assets only' },
    { id: 'claude-opus-5-5', label: 'claude-opus-5-5' },
    { id: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5' },
    { id: 'claude-haiku-5-5', label: 'claude-haiku-5-5' },
    { id: 'claude-fable-5-2', label: 'claude-fable-5-2' },
  ],
  codex: [
    { id: 'gpt-5-codex', label: 'gpt-5-codex' },
    { id: 'gpt-5', label: 'gpt-5' },
    { id: 'gpt-5-mini', label: 'gpt-5-mini' },
    { id: 'o4-mini', label: 'o4-mini' },
  ],
  hermes: [],
  custom: [],
};

/** Agents whose model list can be fetched from the service. */
export const CAN_LIST_MODELS: AgentId[] = ['claude', 'codex', 'custom'];

/** Hermes keeps its own model configuration, so the studio cannot choose one for it. */
export const MODEL_FIXED_BY_AGENT: Partial<Record<AgentId, string>> = {
  hermes: 'Hermes uses the model configured inside Hermes.',
};

export function modelLabel(agentId: AgentId, model: string): string {
  if (!model) return DEFAULT_MODEL.label;
  return AGENT_MODELS[agentId].find((m) => m.id === model)?.label ?? model;
}
