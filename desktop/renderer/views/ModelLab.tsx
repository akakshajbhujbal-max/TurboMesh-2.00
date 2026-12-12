import { useEffect, useMemo, useState } from 'react';
import type { Asset, ModelQuality, ModelTemplate, ProjectDetail } from '../../../shared/types';
import { interpretPrompt } from '../../../shared/prompt-model';
import { call, fileUrl, useLoad } from '../api';
import { QUALITIES } from '../kinds';
import { Empty, ErrorNote, Icon, Segmented, Spinner } from '../ui';

export interface LabPreset {
  template: string;
  params: Record<string, number | string>;
  seed: number;
  quality: ModelQuality;
  name: string;
}

type Mode = 'describe' | 'image' | 'recipes';
type Built = (asset: Asset) => void;

const defaults = (template: ModelTemplate) => Object.fromEntries(template.params.map((p) => [p.key, p.default])) as Record<string, number | string>;
const stem = (name: string) => name.trim().replace(/[^A-Za-z0-9_-]+/g, '_').toLowerCase();
const randomSeed = () => Math.floor(Math.random() * 999999);

/** Builds a 3D model with no agent, no internet and no AI model: from a sentence, a picture or a recipe. */
export function ModelLab({ project, preset, onBuilt }: { project: ProjectDetail; preset: LabPreset | null; onBuilt: Built }) {
  const templates = useLoad(() => call('models:templates', project.id), `templates-${project.id}`);
  const [mode, setMode] = useState<Mode>(preset ? 'recipes' : 'describe');
  const [carried, setCarried] = useState<LabPreset | null>(preset);

  return (
    <div className="stack">
      <div className="row spread">
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { id: 'describe', title: 'Describe it', hint: 'Type what you want' },
            { id: 'image', title: 'From a picture', hint: 'Turn a picture into 3D' },
            { id: 'recipes', title: 'Recipes', hint: 'Choose a shape and adjust it' },
          ]}
        />
        <span className="muted small">Built by the studio itself: no agent, no internet, no AI model.</span>
      </div>
      {mode === 'image' && <FromImage project={project} onBuilt={onBuilt} />}
      {mode !== 'image' &&
        (templates.error ? (
          <ErrorNote message={templates.error} />
        ) : !templates.data ? (
          <div className="empty">
            <Spinner />
            <span>Starting Blender…</span>
          </div>
        ) : !templates.data.length ? (
          <Empty title="No recipes found" />
        ) : mode === 'describe' ? (
          <Describe
            project={project}
            templates={templates.data}
            onBuilt={onBuilt}
            adjust={(next) => {
              setCarried(next);
              setMode('recipes');
            }}
          />
        ) : (
          <Recipes project={project} templates={templates.data} preset={carried} onBuilt={onBuilt} />
        ))}
    </div>
  );
}

function Describe({ project, templates, onBuilt, adjust }: { project: ProjectDetail; templates: ModelTemplate[]; onBuilt: Built; adjust: (preset: LabPreset) => void }) {
  const [text, setText] = useState('');
  const [quality, setQuality] = useState<ModelQuality | null>(null);
  const [seed, setSeed] = useState(randomSeed);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const read = useMemo(() => interpretPrompt(text, templates), [text, templates]);
  const understood = text.trim().length >= 3 && read.ok ? read.value : null;
  const level = quality ?? understood?.quality ?? project.quality;
  const finalName = name.trim() || understood?.name || '';

  const build = async () => {
    if (!understood) return;
    setBusy(true);
    setError('');
    try {
      onBuilt(await call('models:generate', project.id, { template: understood.template, params: understood.params, seed, quality: level, name: finalName }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lab">
      <div className="panel">
        <label className="field">
          What do you want to make?
          <textarea rows={4} autoFocus maxLength={500} value={text} placeholder="A tall weathered oak barrel with four iron hoops, very detailed" onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="chip-row">
          {['a dark walnut treasure chest with a gold lock', 'a mossy boulder, 2 m wide', 'a slim cobalt blue bottle', 'a golden dagger', 'a spotted red mushroom cluster'].map((example) => (
            <button key={example} type="button" className="chip" onClick={() => setText(example)}>
              {example}
            </button>
          ))}
        </div>
        <p className="muted small" style={{ marginTop: 12 }}>
          The studio reads your words for a shape, a material, a size and a detail level among its recipes. It cannot picture anything else: for that, use a picture, or ask the agent in the chat.
        </p>
      </div>
      <div className="panel" aria-label="What was understood">
        <div className="panel-title">
          <h2>What the studio understood</h2>
        </div>
        {!text.trim() ? (
          <p className="muted small">Type a description to see it.</p>
        ) : !read.ok ? (
          <p className="note note-warn small">{read.reason}</p>
        ) : (
          <>
            <p style={{ margin: 0 }}>
              <strong>{read.value.title}</strong>
            </p>
            <ul className="plain small muted">
              {read.value.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
            <div className="param">
              Density
              <Segmented value={level} options={QUALITIES} onChange={setQuality} />
            </div>
            <label className="param">
              Name
              <input value={name} placeholder={read.value.name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </label>
            {project.assets.some((a) => a.name.toLowerCase() === stem(finalName)) && <p className="note note-warn small">A model with this name exists. Building replaces it; the previous file is kept in its history folder.</p>}
            <ErrorNote message={error} />
            <div className="row">
              <button type="button" className="button button-primary" disabled={busy || !finalName} onClick={() => void build()}>
                {busy ? (
                  <>
                    <Spinner /> Building…
                  </>
                ) : (
                  'Build model'
                )}
              </button>
              <button type="button" className="button" onClick={() => setSeed(randomSeed())} title="A different variation of the same description">
                New variation
              </button>
              <button type="button" className="button button-quiet" onClick={() => adjust({ template: read.value.template, params: read.value.params, seed, quality: level, name: finalName })}>
                Adjust settings
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const METHODS = [
  { id: 'inflate', title: 'Inflate', text: 'The silhouette becomes a puffy solid with the picture on both sides. For characters, creatures, signs, leaves, swords, logos.' },
  { id: 'revolve', title: 'Revolve', text: 'A side view is spun around a vertical axis. For bottles, vases, goblets, lamps, towers. Handles are lost.' },
  { id: 'relief', title: 'Relief', text: 'Brightness becomes height on a slab. For terrain, carvings, coins, textures.' },
] as const;

function FromImage({ project, onBuilt }: { project: ProjectDetail; onBuilt: Built }) {
  const [image, setImage] = useState('');
  const [method, setMethod] = useState<'inflate' | 'revolve' | 'relief'>('inflate');
  const [height, setHeight] = useState(1);
  const [depth, setDepth] = useState(0.25);
  const [roundness, setRoundness] = useState(0.7);
  const [quality, setQuality] = useState<ModelQuality>(project.quality);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const picked = image.split('/').pop()?.replace(/\.[^.]+$/, '') ?? '';
  const finalName = name.trim() || picked;

  const build = async () => {
    setBusy(true);
    setError('');
    try {
      onBuilt(await call('models:fromImage', project.id, { image, method, height, depth, roundness, quality, name: finalName }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lab">
      <div className="panel">
        <div className="panel-title">
          <h2>Picture</h2>
          <button
            type="button"
            className="button"
            onClick={async () => {
              try {
                const chosen = await call('models:pickImage', project.id);
                if (chosen) setImage(chosen);
              } catch (failure) {
                setError((failure as Error).message);
              }
            }}
          >
            <Icon name="attach" /> {image ? 'Choose another' : 'Choose a picture'}
          </button>
        </div>
        {image ? (
          <div className="art-frame" style={{ minHeight: 280 }}>
            <img src={fileUrl(project.id, image)} alt={picked} />
          </div>
        ) : (
          <Empty title="No picture chosen">PNG, JPG or WebP. One subject on a plain or transparent background gives the best result.</Empty>
        )}
        <div className="stack" style={{ gap: 8, marginTop: 14 }}>
          {METHODS.map((m) => (
            <button key={m.id} type="button" className={`mode ${method === m.id ? 'on' : ''}`} onClick={() => setMethod(m.id)} aria-pressed={method === m.id}>
              <strong>{m.title}</strong>
              <span className="hint">{m.text}</span>
            </button>
          ))}
        </div>
        <p className="muted small" style={{ marginTop: 12 }}>
          This is geometry, not understanding: it cannot know the back of a photographed object, and it does not recognise what it sees. For a faithful, detailed model of what is in a picture, attach the picture in a chat and let the agent model it.
        </p>
      </div>
      <div className="panel">
        <div className="panel-title">
          <h2>Settings</h2>
        </div>
        <label className="param">
          Height (m)
          <span className="row">
            <input type="range" min={0.1} max={4} step={0.05} value={height} onChange={(e) => setHeight(Number(e.target.value))} />
            <output>{height.toFixed(2)}</output>
          </span>
        </label>
        {method !== 'revolve' && (
          <label className="param">
            {method === 'inflate' ? 'Thickness (m)' : 'Relief height (m)'}
            <span className="row">
              <input type="range" min={0.02} max={1.5} step={0.01} value={depth} onChange={(e) => setDepth(Number(e.target.value))} />
              <output>{depth.toFixed(2)}</output>
            </span>
          </label>
        )}
        {method === 'inflate' && (
          <label className="param">
            Roundness
            <span className="row">
              <input type="range" min={0} max={1} step={0.05} value={roundness} onChange={(e) => setRoundness(Number(e.target.value))} />
              <output>{roundness.toFixed(2)}</output>
            </span>
          </label>
        )}
        <div className="param">
          Density
          <Segmented value={quality} options={QUALITIES} onChange={setQuality} />
        </div>
        <label className="param">
          Name
          <input value={name} placeholder={picked} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </label>
        <ErrorNote message={error} />
        <button type="button" className="button button-primary" style={{ width: '100%' }} disabled={busy || !image || !finalName} onClick={() => void build()}>
          {busy ? (
            <>
              <Spinner /> Building… up to a minute
            </>
          ) : (
            'Build model'
          )}
        </button>
        <p className="muted small">The studio builds it in Blender, bakes the picture into textures, checks it and exports FBX and GLB.</p>
      </div>
    </div>
  );
}

function Recipes({ project, templates, preset, onBuilt }: { project: ProjectDetail; templates: ModelTemplate[]; preset: LabPreset | null; onBuilt: Built }) {
  const [templateId, setTemplateId] = useState(preset?.template ?? templates[0]!.id);
  const [params, setParams] = useState<Record<string, number | string>>(preset?.params ?? defaults(templates[0]!));
  const [seed, setSeed] = useState(preset?.seed ?? 7);
  const [quality, setQuality] = useState<ModelQuality>(preset?.quality ?? project.quality);
  const [name, setName] = useState(preset?.name ?? templates[0]!.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const template = templates.find((t) => t.id === templateId);
  useEffect(() => {
    if (!preset && !name) setName(template?.title ?? '');
  }, [preset, name, template]);
  const exists = useMemo(() => project.assets.some((a) => a.name.toLowerCase() === stem(name)), [project.assets, name]);

  const choose = (next: ModelTemplate) => {
    setTemplateId(next.id);
    setParams(defaults(next));
    setName(next.title);
  };
  const build = async () => {
    if (!template) return;
    setBusy(true);
    setError('');
    try {
      onBuilt(await call('models:generate', project.id, { template: template.id, params, seed, quality, name: name.trim() || template.title }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lab">
      <div className="panel">
        <div className="panel-title">
          <h2>Choose a recipe</h2>
        </div>
        <div className="template-grid">
          {templates.map((item) => (
            <button key={item.id} type="button" className={`template ${item.id === templateId ? 'on' : ''}`} onClick={() => choose(item)} aria-pressed={item.id === templateId}>
              <img src={`./templates/${item.id}.png`} alt="" loading="lazy" onError={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = 'hidden')} />
              <strong>{item.title}</strong>
              <span>{item.description.split('.')[0]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="panel" aria-label="Settings">
        <div className="panel-title">
          <h2>{template?.title ?? 'Settings'}</h2>
        </div>
        {template?.params.map((p) => {
          const value = params[p.key] ?? p.default;
          return p.type === 'choice' ? (
            <label key={p.key} className="param">
              {p.label}
              <select value={String(value)} onChange={(e) => setParams({ ...params, [p.key]: e.target.value })}>
                {p.options!.map((option) => (
                  <option key={option}>{option}</option>
                ))}
              </select>
            </label>
          ) : (
            <label key={p.key} className="param">
              {p.label}
              <span className="row">
                <input type="range" min={p.min} max={p.max} step={p.step} value={Number(value)} onChange={(e) => setParams({ ...params, [p.key]: Number(e.target.value) })} />
                <output>{Number(Number(value).toFixed(2))}</output>
              </span>
            </label>
          );
        })}
        <div className="param">
          Density
          <Segmented value={quality} options={QUALITIES} onChange={setQuality} />
        </div>
        <label className="param">
          Variation seed
          <span className="row">
            <input type="number" min={0} max={999999} value={seed} onChange={(e) => setSeed(Math.max(0, Math.min(999999, Math.floor(Number(e.target.value) || 0))))} style={{ flex: 1 }} />
            <button type="button" className="button" onClick={() => setSeed(randomSeed())}>
              Randomise
            </button>
          </span>
        </label>
        <label className="param">
          Name
          <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </label>
        {exists && <p className="note note-warn small">A model with this name exists. Building replaces it; the previous file is kept in its history folder.</p>}
        <ErrorNote message={error} />
        <button type="button" className="button button-primary" style={{ width: '100%' }} disabled={busy || !template || !name.trim()} onClick={() => void build()}>
          {busy ? (
            <>
              <Spinner /> Building… this takes a minute or less
            </>
          ) : (
            'Build model'
          )}
        </button>
        <p className="muted small">The studio builds it in Blender, bakes textures, checks it and exports FBX and GLB.</p>
      </div>
    </div>
  );
}
