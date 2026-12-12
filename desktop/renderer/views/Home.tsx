import { useRef, useState } from 'react';
import { PROJECT_KINDS, type Environment, type GameLength, type ModelQuality, type Overview, type ProjectKind, type Settings } from '../../../shared/types';
import { call, formatTime } from '../api';
import { AgentPicker } from '../AgentPicker';
import { isGame, is3d, KINDS, LENGTHS, QUALITIES } from '../kinds';
import { Icon, Segmented, Spinner, StatusBadge } from '../ui';

export interface OpenProject {
  (projectId: string, tab?: string): void;
}

export function Home({
  overview,
  settings,
  environment,
  open,
  goSettings,
  onSettings,
}: {
  overview: Overview | null;
  settings: Settings | null;
  environment: Environment | null;
  open: OpenProject;
  goSettings: () => void;
  /** Reloads the saved settings after the agent or model is changed here. */
  onSettings: () => void;
}) {
  const [kind, setKind] = useState<ProjectKind>('game3d');
  const [prompt, setPrompt] = useState('');
  const [length, setLength] = useState<GameLength>('standard');
  const [quality, setQuality] = useState<ModelQuality>('high');
  const [attachments, setAttachments] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);

  const agentId = settings?.activeAgent ?? 'claude';
  const model = settings?.agents[agentId].model ?? '';
  const agent = environment?.agents.find((a) => a.id === agentId);
  const info = KINDS[kind];
  const ready = prompt.trim().length >= 10;
  const projects = overview?.projects ?? [];

  const create = async (withAgent: boolean) => {
    setBusy(withAgent ? 'agent' : 'manual');
    setError('');
    try {
      // The model lab needs no description, so give it a plain one.
      const text = prompt.trim().length >= 10 ? prompt.trim() : 'Models made in the model lab.';
      const project = await call('projects:create', { name: '', prompt: text, attachments, kind, length, quality });
      if (withAgent) {
        await call('runs:start', { projectId: project.id, agentId, message: '', resume: false, untilDone: isGame(kind), model });
        open(project.id, 'chat');
      } else {
        open(project.id, kind === 'model3d' ? 'assets' : 'plan');
      }
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="home">
      <div className="home-hero">
        <h1>New project</h1>
        <p>Choose a type and describe it. The agent works in a chat you can follow or leave.</p>
      </div>

      <div className="mode-grid" role="radiogroup" aria-label="Project type">
        {PROJECT_KINDS.map((id) => (
          <button key={id} type="button" role="radio" aria-checked={kind === id} className={`mode ${kind === id ? 'on' : ''}`} onClick={() => setKind(id)}>
            <Icon name={KINDS[id].icon} />
            <strong>{KINDS[id].title}</strong>
            <span className="hint">{KINDS[id].hint}</span>
          </button>
        ))}
      </div>

      <div className="compose">
        <textarea
          ref={box}
          rows={3}
          autoFocus
          maxLength={20000}
          value={prompt}
          placeholder={info.placeholder}
          aria-label="Describe what to make"
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && ready && agent?.found && !busy) {
              e.preventDefault();
              void create(true);
            }
          }}
        />
        {attachments.length > 0 && (
          <div className="chip-row">
            {attachments.map((file) => (
              <span key={file} className="pill">
                {file.split(/[\\/]/).pop()}
                <button type="button" aria-label={`Remove ${file}`} onClick={() => setAttachments(attachments.filter((f) => f !== file))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="compose-bar">
          <button
            type="button"
            className="button button-quiet"
            title="Attach reference images, documents, or your own 3D models (.glb, .gltf, .fbx, .obj)"
            onClick={async () => {
              const files = await call('dialog:pickFiles');
              setAttachments((current) => [...new Set([...current, ...files])].slice(0, 20));
            }}
          >
            <Icon name="attach" /> Attach
          </button>
          {isGame(kind) && (
            <span className="row" style={{ gap: 6 }}>
              <span className="muted small">Length</span>
              <Segmented value={length} options={LENGTHS} onChange={setLength} />
            </span>
          )}
          {is3d(kind) && (
            <span className="row" style={{ gap: 6 }}>
              <span className="muted small">Detail</span>
              <Segmented value={quality} options={QUALITIES} onChange={setQuality} />
            </span>
          )}
          <span className="grow" />
          <span className="row" style={{ flexWrap: 'nowrap', marginLeft: 'auto' }}>
            <AgentPicker environment={environment} settings={settings} agentId={agentId} model={model} onChange={onSettings} />
            <button type="button" className="send" aria-label="Start with the agent" title={agent?.found ? 'Start with the agent (Enter)' : 'Choose an agent that is set up'} disabled={!ready || !agent?.found || Boolean(busy)} onClick={() => void create(true)}>
              {busy === 'agent' ? <Spinner /> : <Icon name="send" />}
            </button>
          </span>
        </div>
      </div>

      {agent && !agent.found && <p className="note note-warn small selectable">{agent.detail}</p>}
      {agent?.signInHelp && <p className="note note-warn small selectable">{agent.signInHelp}</p>}
      {error && (
        <div className="note note-error" role="alert">
          {error}
        </div>
      )}

      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="chip-row" aria-label="Examples">
          {info.examples.slice(0, 2).map((example) => (
            <button key={example} type="button" className="chip" onClick={() => (setPrompt(example), box.current?.focus())}>
              {example}
            </button>
          ))}
        </div>
        <button type="button" className="button" disabled={Boolean(busy) || (kind !== 'model3d' && !ready)} onClick={() => void create(false)}>
          {kind === 'model3d' ? 'Open model lab' : 'Create without an agent'}
        </button>
      </div>
      {is3d(kind) && <p className="muted small" style={{ margin: 0 }}>You can attach your own .glb, .gltf, .fbx or .obj files and tell the agent how to use them.</p>}

      <div className="status-row" aria-label="Status">
        <Status label={agent?.name ?? 'Agent'} ok={Boolean(agent?.found) && agent?.signedIn !== false} detail={agent?.found ? (agent.signedIn === false ? 'not signed in' : 'ready') : 'not set up'} click={goSettings} />
        <Status label="Blender" ok={Boolean(environment?.blender.found)} detail={environment?.blender.found ? 'ready' : 'missing'} click={goSettings} />
        <Status
          label="Unreal Engine"
          ok={Boolean(environment?.unreal.found && !environment.unreal.detail)}
          detail={environment?.unreal.found ? (environment.unreal.detail ? 'too old' : 'ready') : 'missing'}
          click={goSettings}
          optional={kind !== 'game3d'}
        />
      </div>

      {projects.length > 0 && (
        <section aria-label="Recent projects" className="stack" style={{ gap: 8 }}>
          <h2>Recent projects</h2>
          <div className="panel" style={{ padding: '4px 14px' }}>
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Type</th>
                  <th>Progress</th>
                  <th style={{ textAlign: 'right' }}>Updated</th>
                </tr>
              </thead>
              <tbody>
                {projects.slice(0, 10).map((project) => {
                  const total = Object.values(project.taskCounts).reduce((a, b) => a + b, 0);
                  return (
                    <tr key={project.id} className="click-row" tabIndex={0} onClick={() => open(project.id)} onKeyDown={(e) => e.key === 'Enter' && open(project.id)}>
                      <td>
                        <strong>{project.name}</strong>
                      </td>
                      <td className="muted">{KINDS[project.kind].title}</td>
                      <td>{total ? `${project.taskCounts.done} of ${total} tasks` : <StatusBadge status={project.stage} />}</td>
                      <td className="muted" style={{ textAlign: 'right' }}>{formatTime(project.updatedAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function Status({ label, ok, detail, click, optional }: { label: string; ok: boolean; detail: string; click: () => void; optional?: boolean }) {
  return (
    <button type="button" className="chip" onClick={click} title="Open Settings">
      <span className={`dot ${ok ? 'ok' : optional ? 'idle' : 'warn'}`} /> {label}: {detail}
    </button>
  );
}
