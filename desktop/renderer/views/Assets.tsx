import { lazy, Suspense, useEffect, useState } from 'react';
import type { Asset, ProjectDetail } from '../../../shared/types';
import { call, fileUrl, label } from '../api';
import { is3d, KINDS } from '../kinds';
import { ActionButton, Badge, Empty, Icon, Segmented } from '../ui';
import { ModelLab, type LabPreset } from './ModelLab';

// The 3D library is large, so it loads only when a model is first shown.
const ModelViewer = lazy(() => import('../ModelViewer').then((m) => ({ default: m.ModelViewer })));

const VISUAL = {
  not_reviewed: { tone: 'idle', text: 'Not reviewed' },
  approved: { tone: 'good', text: 'Looks approved' },
  changes_requested: { tone: 'warn', text: 'Changes requested' },
} as const;

export function changeRequest(asset: Asset, mode: 'recreate' | 'revise', text: string): string {
  const art = asset.category === 'sprite';
  const how = art
    ? `Draw it again with sprite_save under the same name "${asset.name}" so it replaces the current version.`
    : `Take a checkpoint, then ${mode === 'recreate' ? 'rebuild it from scratch in the Blender scene as a new model' : 'edit the existing model in the Blender scene'} and export it with blender_export_asset under the same name "${asset.name}" so it replaces the current version (the studio keeps the previous one in its history). Keep the density at the project's quality target.`;
  const lead =
    mode === 'recreate'
      ? `Recreate the ${art ? 'artwork' : 'model'} "${asset.name}" as a fresh take.`
      : `Change the ${art ? 'artwork' : 'model'} "${asset.name}", keeping everything I do not mention.`;
  return `${lead}\n${text.trim()}\n\n${how} Look at the result before you finish.`;
}

function Detail({
  project,
  asset,
  onChanged,
  askAgent,
  edit,
}: {
  project: ProjectDetail;
  asset: Asset;
  onChanged: () => void;
  askAgent: (message: string) => Promise<void>;
  edit: (preset: LabPreset) => void;
}) {
  const projectId = project.id;
  const [note, setNote] = useState('');
  const [change, setChange] = useState('');
  const [varying, setVarying] = useState(false);
  const glb = asset.files.find((f) => f.path.endsWith('.glb'));
  const fbx = asset.files.find((f) => f.path.endsWith('.fbx'));
  const svg = asset.files.find((f) => f.path.endsWith('.svg'));
  const png = asset.files.find((f) => f.path.endsWith('.png') && f.kind === 'image' && asset.category === 'sprite');
  const images = asset.files.filter((f) => (f.kind === 'image' || f.kind === 'texture') && asset.category !== 'sprite');
  const audio = asset.files.filter((f) => f.kind === 'audio');
  const review = async (status: 'approved' | 'changes_requested') => {
    await call('assets:review', projectId, asset.id, status, note);
    setNote('');
    onChanged();
  };
  const triangles = asset.technical?.stats.triangles;
  return (
    <div className="stack">
      {glb && (
        <Suspense fallback={<p className="muted">Loading the 3D viewer…</p>}>
          <ModelViewer url={fileUrl(projectId, glb.path, asset.updatedAt)} />
        </Suspense>
      )}
      {(svg || png) && (
        <div className="art-frame">
          <img src={fileUrl(projectId, (png ?? svg)!.path, asset.updatedAt)} alt={asset.name} />
        </div>
      )}
      {audio.map((file) => (
        <audio key={file.path} controls src={fileUrl(projectId, file.path, asset.updatedAt)} />
      ))}

      <div className="panel">
        <div className="panel-title">
          <h2>Download</h2>
          {typeof triangles === 'number' && <span className="muted small">{triangles.toLocaleString()} triangles</span>}
        </div>
        <div className="download-bar">
          {glb && <ActionButton run={() => call('assets:download', projectId, asset.id, 'glb')}><Icon name="download" /> GLB</ActionButton>}
          {fbx && <ActionButton run={() => call('assets:download', projectId, asset.id, 'fbx')}><Icon name="download" /> FBX</ActionButton>}
          {svg && <ActionButton run={() => call('assets:download', projectId, asset.id, 'file', svg.path)}><Icon name="download" /> SVG</ActionButton>}
          {png && <ActionButton run={() => call('assets:download', projectId, asset.id, 'file', png.path)}><Icon name="download" /> PNG</ActionButton>}
          <ActionButton run={() => call('assets:download', projectId, asset.id, 'package')} title="Copies the model, preview, textures and pictures into a folder you choose">
            <Icon name="folder" /> Everything
          </ActionButton>
        </div>
        {glb && <p className="muted small">GLB opens in Blender, Unreal, Unity, Godot and web viewers. FBX is for game engines. “Everything” includes the baked textures.</p>}
      </div>

      <div className="panel">
        <div className="panel-title">
          <h2>Change or recreate</h2>
          {asset.recipe ? <Badge tone="idle">Recipe: {label(asset.recipe.template)}</Badge> : asset.origin ? <Badge tone="idle">{asset.origin}</Badge> : null}
        </div>
        <label className="field">
          Describe what you want different, or a completely new take
          <textarea rows={3} value={change} maxLength={4000} placeholder={asset.category === 'sprite' ? 'Make it more cartoonish, with a warmer palette…' : 'Make it taller, add engraved runes around the base, and weather the metal…'} onChange={(e) => setChange(e.target.value)} />
        </label>
        <div className="row">
          <ActionButton variant="primary" disabled={!change.trim()} run={() => askAgent(changeRequest(asset, 'recreate', change)).then(() => setChange(''))}>
            Recreate with the agent
          </ActionButton>
          <ActionButton disabled={!change.trim()} run={() => askAgent(changeRequest(asset, 'revise', change)).then(() => setChange(''))}>
            Revise this one
          </ActionButton>
          {asset.recipe && (
            <>
              <ActionButton
                run={async () => {
                  setVarying(true);
                  try {
                    const recipe = asset.recipe!;
                    await call('models:generate', projectId, { ...recipe, name: asset.name, seed: Math.floor(Math.random() * 999999) });
                    onChanged();
                  } finally {
                    setVarying(false);
                  }
                }}
                title="Build the same recipe again with a new random seed. No agent is used."
              >
                {varying ? 'Building…' : 'New variation'}
              </ActionButton>
              <button type="button" className="button button-quiet" onClick={() => edit({ ...asset.recipe!, name: asset.name })}>
                Edit settings
              </button>
            </>
          )}
        </div>
        <p className="muted small">The agent keeps the old version in the asset’s history folder. Recipes and variations need no agent.</p>
      </div>

      {images.length > 0 && (
        <div className="thumbs">
          {images.map((file) => (
            <figure key={file.path}>
              <img src={fileUrl(projectId, file.path, asset.updatedAt)} alt={file.path} />
              <figcaption>{file.path.split('/').pop()}</figcaption>
            </figure>
          ))}
        </div>
      )}

      <div className="columns even">
        <div className="panel">
          <div className="panel-title">
            <h2>Technical checks</h2>
            {asset.technical && <Badge tone={asset.technical.passed ? 'good' : 'bad'}>{asset.technical.passed ? 'Passed' : 'Failed'}</Badge>}
          </div>
          {asset.technical ? (
            <>
              <dl>
                {Object.entries(asset.technical.stats)
                  .filter(([key]) => key !== 'objects')
                  .map(([key, value]) => (
                    <div key={key} className="pair">
                      <dt>{label(key)}</dt>
                      <dd>{Array.isArray(value) ? value.join(', ') || 'none' : typeof value === 'number' ? value.toLocaleString() : String(value)}</dd>
                    </div>
                  ))}
              </dl>
              <ul className="issues">
                {asset.technical.issues.map((issue, index) => (
                  <li key={index} className={`level-${issue.severity === 'error' ? 'error' : 'warning'}`}>
                    {issue.object && <code>{issue.object}</code>} {issue.message}
                  </li>
                ))}
              </ul>
              {asset.roundTrip && <p className="small muted">Re-imported after export: contents matched.</p>}
            </>
          ) : (
            <p className="muted small">{asset.category === 'sprite' ? 'Vector art has no mesh checks. The SVG was checked to be safe and self-contained.' : 'No report.'}</p>
          )}
        </div>
        <div className="panel">
          <div className="panel-title">
            <h2>Visual review</h2>
            <Badge tone={VISUAL[asset.visual.status].tone}>{VISUAL[asset.visual.status].text}</Badge>
          </div>
          <p className="muted small">Passing the technical checks does not mean an asset looks good. Judge that here.</p>
          {asset.visual.note && (
            <p className="prose">
              <b>{asset.visual.by}:</b> {asset.visual.note}
            </p>
          )}
          <label className="field">
            Your note
            <textarea rows={2} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="row">
            <ActionButton variant="primary" run={() => review('approved')}>
              Approve
            </ActionButton>
            <ActionButton disabled={!note.trim()} run={() => review('changes_requested')}>
              Request changes
            </ActionButton>
          </div>
        </div>
      </div>
    </div>
  );
}

export function Assets({
  project,
  onChanged,
  askAgent,
  focusAsset,
}: {
  project: ProjectDetail;
  onChanged: () => void;
  askAgent: (message: string) => Promise<void>;
  focusAsset?: string;
}) {
  const [selected, setSelected] = useState('');
  const [mode, setMode] = useState<'library' | 'lab'>('library');
  const [preset, setPreset] = useState<LabPreset | null>(null);
  const lab = is3d(project.kind);
  const assets = project.assets;
  const asset = assets.find((a) => a.id === selected) ?? assets[0];
  useEffect(() => {
    if (focusAsset) setSelected(focusAsset);
  }, [focusAsset]);
  const noun = KINDS[project.kind].assets.toLowerCase();

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>{KINDS[project.kind].assets}</h1>
          <p className="muted">{assets.length ? `${assets.length} saved` : `Nothing saved yet. ${lab ? 'Ask the agent, or create one yourself from a description, a picture or a recipe.' : 'The agent saves finished art here.'}`}</p>
        </div>
        {lab && (
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { id: 'library', title: 'Library' },
              { id: 'lab', title: 'Create without agent' },
            ]}
          />
        )}
      </header>
      {mode === 'lab' && lab ? (
        <ModelLab
          project={project}
          preset={preset}
          onBuilt={(built) => {
            setSelected(built.id);
            setMode('library');
            setPreset(null);
            onChanged();
          }}
        />
      ) : !asset ? (
        <Empty title={`No ${noun} yet`}>
          {lab ? (
            <>
              Ask the agent in the chat, or{' '}
              <button type="button" className="link" onClick={() => setMode('lab')}>
                create one from a description, a picture or a recipe, with no agent
              </button>
              .
            </>
          ) : (
            'Art appears here after the agent saves it.'
          )}
        </Empty>
      ) : (
        <div className="lib">
          <div className="panel" style={{ padding: 10 }}>
            <ul className="list">
              {assets.map((a) => {
                const thumbnail = a.files.find((f) => f.kind === 'image' && (a.category !== 'sprite' || f.path.endsWith('.png') || f.path.endsWith('.svg')));
                return (
                  <li key={a.id}>
                    <button type="button" className={a.id === asset.id ? 'selected' : ''} onClick={() => setSelected(a.id)}>
                      {thumbnail && <img src={fileUrl(project.id, thumbnail.path, a.updatedAt)} alt="" />}
                      <span>
                        <strong>{a.name}</strong>
                        <small className="muted">{label(a.category)}</small>
                      </span>
                      <Badge tone={VISUAL[a.visual.status].tone}>{a.visual.status === 'approved' ? '✓' : '•'}</Badge>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          <Detail
            key={asset.id}
            project={project}
            asset={asset}
            onChanged={onChanged}
            askAgent={askAgent}
            edit={(next) => {
              setPreset(next);
              setMode('lab');
            }}
          />
        </div>
      )}
    </div>
  );
}
