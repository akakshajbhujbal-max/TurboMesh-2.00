/**
 * Choosing the agent and, for that agent, the model to run with. The choice is saved at once, so
 * every other part of the studio (the sidebar, the Assets tab) shows and uses the same agent.
 */
import { useEffect, useState } from 'react';
import { AGENT_MODELS, CAN_LIST_MODELS, MODEL_FIXED_BY_AGENT } from '../../shared/models';
import { AGENT_IDS, AGENT_NAMES, type AgentId, type Environment, type Settings } from '../../shared/types';
import { call } from './api';
import { Icon, Spinner } from './ui';

const TYPE_IT = '\u0000type';

export function AgentPicker({
  environment,
  settings,
  agentId,
  model,
  disabled,
  onChange,
}: {
  environment: Environment | null;
  settings: Settings | null;
  agentId: AgentId;
  model: string;
  disabled?: boolean;
  /** Called after the choice is saved, so the rest of the interface can reload settings. */
  onChange: (agentId: AgentId, model: string) => void;
}) {
  const [fetched, setFetched] = useState<Record<string, string[]>>({});
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState(model);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => setDraft(model), [model, agentId]);

  const fixed = MODEL_FIXED_BY_AGENT[agentId];
  const known = AGENT_MODELS[agentId].map((m) => m.id);
  const extra = (fetched[agentId] ?? []).filter((m) => !known.includes(m));
  const unlisted = model && !known.includes(model) && !extra.includes(model) ? model : '';

  const save = async (nextAgent: AgentId, nextModel: string) => {
    setBusy(true);
    setError('');
    try {
      await call('agents:select', nextAgent, nextModel);
      onChange(nextAgent, nextModel);
      setTyping(false);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const loadModels = async () => {
    if (!CAN_LIST_MODELS.includes(agentId) || agentId === 'hermes') return;
    setBusy(true);
    setError('');
    try {
      const list = await call('models:list', agentId as 'claude' | 'codex' | 'custom');
      setFetched((current) => ({ ...current, [agentId]: list }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <select
        value={agentId}
        disabled={disabled || busy}
        aria-label="Agent"
        onChange={(e) => {
          const next = AGENT_IDS.find((id) => id === e.target.value);
          if (!next) return;
          // Each agent keeps its own saved model.
          void save(next, settings?.agents[next]?.model ?? '');
        }}
      >
        {/*
          Every agent is listed from the start. The search of this computer for installed programs
          takes a moment and can fail, and the list used to come from its result alone: until it
          arrived there was nothing to choose, so the agent could not be changed.
        */}
        {AGENT_IDS.map((id) => {
          const found = environment?.agents.find((a) => a.id === id);
          return (
            <option key={id} value={id}>
              {found?.name ?? AGENT_NAMES[id]}
              {!environment ? '' : found?.found ? '' : id === 'custom' ? ' (set up in Settings)' : ' (not found)'}
            </option>
          );
        })}
      </select>
      {fixed ? (
        <span className="muted small" title={fixed}>
          model set in Hermes
        </span>
      ) : typing ? (
        <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
          <input
            value={draft}
            aria-label="Model name"
            placeholder="Model name, or empty for the default"
            style={{ width: 200 }}
            onChange={(e) => setDraft(e.target.value.trim())}
            onKeyDown={(e) => e.key === 'Enter' && void save(agentId, draft)}
          />
          <button type="button" className="button button-quiet" disabled={busy} onClick={() => void save(agentId, draft)}>
            Use
          </button>
          <button type="button" className="button button-quiet" onClick={() => (setTyping(false), setDraft(model))}>
            Cancel
          </button>
        </span>
      ) : (
        <select
          value={model}
          disabled={disabled || busy}
          aria-label="Model"
          title="Which model of this agent to use"
          onChange={(e) => {
            if (e.target.value === TYPE_IT) {
              setTyping(true);
              return;
            }
            void save(agentId, e.target.value);
          }}
        >
          <option value="">Default model</option>
          {AGENT_MODELS[agentId].map((m) => (
            <option key={m.id} value={m.id} title={m.hint}>
              {m.label}
            </option>
          ))}
          {extra.length > 0 && (
            <optgroup label="From the service">
              {extra.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </optgroup>
          )}
          {unlisted && <option value={unlisted}>{unlisted}</option>}
          <option value={TYPE_IT}>Type a model name…</option>
        </select>
      )}
      {!fixed && CAN_LIST_MODELS.includes(agentId) && (
        <button
          type="button"
          className="button button-quiet"
          disabled={busy}
          title="Ask the service for its list of models (needs a saved API key or base URL in Settings)"
          aria-label="Load the model list from the service"
          onClick={() => void loadModels()}
        >
          {busy ? <Spinner /> : <Icon name="refresh" />}
        </button>
      )}
      {error && (
        <span className="level-warning small" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
