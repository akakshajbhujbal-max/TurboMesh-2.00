/** Choosing agents, and pointing them at any model service with the user's own address and key. */
import { useState } from 'react';
import { AGENT_IDS, type AgentId, type Environment, type SecretName, type SecretStatus, type Settings } from '../../shared/types';
import { call, label, useLoad } from './api';
import { ActionButton, AgentNote, Badge, ErrorNote, Panel } from './ui';
import { Detected, PathField } from './fields';

const PRESETS: { title: string; baseUrl: string; apiFormat: Settings['custom']['apiFormat'] }[] = [
  { title: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', apiFormat: 'openai' },
  { title: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiFormat: 'openai' },
  { title: 'Anthropic', baseUrl: 'https://api.anthropic.com', apiFormat: 'anthropic' },
  { title: 'Ollama (this PC)', baseUrl: 'http://127.0.0.1:11434/v1', apiFormat: 'openai' },
  { title: 'LM Studio (this PC)', baseUrl: 'http://127.0.0.1:1234/v1', apiFormat: 'openai' },
];

export function KeyField({
  title,
  name,
  status,
  blocked,
  onSaved,
}: {
  title: string;
  name: SecretName;
  status: SecretStatus | null;
  /** Why a key cannot be saved right now. */
  blocked: string;
  onSaved: () => void;
}) {
  const [value, setValue] = useState('');
  const saved = status?.[name].saved;
  return (
    <div className="field">
      <span>
        {title} {saved && <Badge tone="good">Saved</Badge>}
      </span>
      <div className="row">
        <input
          type="password"
          autoComplete="off"
          aria-label={title}
          value={value}
          placeholder={saved ? 'Saved and encrypted. Type to replace it.' : 'Paste your key'}
          onChange={(e) => setValue(e.target.value.trim())}
        />
        <ActionButton
          disabled={!value || Boolean(blocked)}
          run={async () => {
            await call('secrets:set', name, value);
            setValue('');
            onSaved();
          }}
        >
          Save key
        </ActionButton>
        {saved && (
          <ActionButton variant="quiet" run={async () => (await call('secrets:set', name, ''), onSaved())}>
            Remove
          </ActionButton>
        )}
      </div>
      {blocked && value && <span className="level-warning">{blocked}</span>}
    </div>
  );
}

function ModelService({
  id,
  draft,
  saved,
  secrets,
  change,
  onSecretSaved,
}: {
  id: 'claude' | 'codex' | 'custom';
  draft: Settings;
  saved: Settings;
  secrets: SecretStatus | null;
  change: (edit: (next: Settings) => void) => void;
  onSecretSaved: () => void;
}) {
  const [models, setModels] = useState<string[]>([]);
  const unsaved = draft.agents[id].baseUrl !== saved.agents[id].baseUrl || (id === 'custom' && draft.custom.apiFormat !== saved.custom.apiFormat);
  const placeholder = {
    claude: 'Empty = Anthropic. Or an Anthropic-compatible address',
    codex: 'Empty = OpenAI. Or an address that supports the Responses API',
    custom: 'https://openrouter.ai/api/v1',
  }[id];
  return (
    <>
      <label className="field">
        Base URL
        <input value={draft.agents[id].baseUrl} placeholder={placeholder} onChange={(e) => change((s) => void (s.agents[id].baseUrl = e.target.value.trim()))} />
      </label>
      <KeyField
        title="API key"
        name={id}
        status={secrets}
        blocked={unsaved ? 'Press “Save changes” first, so the key is tied to the right address.' : ''}
        onSaved={onSecretSaved}
      />
      <div className="field">
        <span>Model {id === 'custom' ? '' : '(empty = the agent’s default)'}</span>
        <div className="row">
          <input
            list={`models-${id}`}
            aria-label="Model"
            value={draft.agents[id].model}
            placeholder="Type a model name or load the list"
            onChange={(e) => change((s) => void (s.agents[id].model = e.target.value.trim()))}
          />
          <ActionButton disabled={unsaved} title={unsaved ? 'Save changes first' : undefined} run={async () => setModels(await call('models:list', id))}>
            Load models
          </ActionButton>
        </div>
        <datalist id={`models-${id}`}>
          {models.map((model) => (
            <option key={model} value={model} />
          ))}
        </datalist>
        {models.length > 0 && <span>{models.length} models found. Click the model box (clear it first) to choose one.</span>}
      </div>
    </>
  );
}

export function AgentSettings({
  draft,
  saved,
  environment,
  change,
  onSecretSaved,
}: {
  draft: Settings;
  saved: Settings;
  environment: Environment | null;
  change: (edit: (next: Settings) => void) => void;
  onSecretSaved: () => void;
}) {
  const secrets = useLoad(() => call('secrets:status'), 'secrets');
  const savedSecret = () => {
    secrets.reload();
    onSecretSaved();
  };
  // The custom model first: it works with any service and needs no extra program.
  const order: AgentId[] = ['custom', ...AGENT_IDS.filter((id) => id !== 'custom')];
  return (
    <Panel title="AI agents and models">
      <ErrorNote message={secrets.error} />
      <label className="field">
        How closely to guide the agent
        <select value={draft.guidance} onChange={(e) => change((s) => void (s.guidance = e.target.value as Settings['guidance']))}>
          <option value="auto">Automatic: short instructions for Claude, step by step for the others</option>
          <option value="compact">Always short (fewest tokens; best for strong agents)</option>
          <option value="guided">Always step by step (most reliable for Codex, Hermes and your own models)</option>
        </select>
        <span className="muted small">
          Step by step mode makes the agent ask the studio what to do next and gives it worked examples, so weaker models still make good games and models.
        </span>
      </label>
      {order.map((id) => {
        const status = environment?.agents.find((a) => a.id === id);
        const service = (target: 'claude' | 'codex' | 'custom') => (
          <ModelService id={target} draft={draft} saved={saved} secrets={secrets.data} change={change} onSecretSaved={savedSecret} />
        );
        return (
          <fieldset key={id}>
            <legend>
              <label className="check">
                <input type="radio" name="agent" checked={draft.activeAgent === id} onChange={() => change((s) => void (s.activeAgent = id))} />
                {status?.name ?? label(id)}
                {draft.activeAgent === id && <span className="muted small">(default)</span>}
              </label>
            </legend>
            {id === 'custom' ? (
              <>
                <p className="small muted">Any model, from any service, with your own address and key. It must support tool calling.</p>
                <div className="row presets">
                  {PRESETS.map((preset) => (
                    <button
                      key={preset.title}
                      type="button"
                      className="button button-quiet"
                      onClick={() =>
                        change((s) => {
                          s.agents.custom.baseUrl = preset.baseUrl;
                          s.custom.apiFormat = preset.apiFormat;
                        })
                      }
                    >
                      {preset.title}
                    </button>
                  ))}
                </div>
                <label className="field">
                  API style
                  <select value={draft.custom.apiFormat} onChange={(e) => change((s) => void (s.custom.apiFormat = e.target.value as Settings['custom']['apiFormat']))}>
                    <option value="openai">OpenAI compatible (most services)</option>
                    <option value="anthropic">Anthropic compatible</option>
                  </select>
                </label>
                {service('custom')}
                <label className="check">
                  <input type="checkbox" checked={draft.custom.vision} onChange={(e) => change((s) => void (s.custom.vision = e.target.checked))} />
                  The model can look at images (needed to judge its own 3D work)
                </label>
                {status && !status.found && <p className="muted small">{status.detail}</p>}
              </>
            ) : (
              <>
                <Detected tool={status} />
                {status?.found && <AgentNote agent={status} />}
                <PathField
                  title="Program"
                  value={draft.agents[id].executable}
                  placeholder="Automatic detection"
                  pick="dialog:pickExecutable"
                  onChange={(v) => change((s) => void (s.agents[id].executable = v))}
                />
                {id === 'hermes' ? (
                  <p className="muted small">Hermes uses the model and key set inside Hermes.</p>
                ) : (
                  <details open={Boolean(saved.agents[id].baseUrl || secrets.data?.[id].saved)}>
                    <summary>Your own address, API key and model</summary>
                    {service(id)}
                  </details>
                )}
              </>
            )}
          </fieldset>
        );
      })}
    </Panel>
  );
}
