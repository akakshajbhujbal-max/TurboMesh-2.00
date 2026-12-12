import type { Environment, GameSpec, ProjectFile } from '../../../shared/types';
import { call, formatBytes, label, useLoad, useStudioEvents } from '../api';
import { UnrealPanel } from '../UnrealPanel';
import { ActionButton, Empty, ErrorNote, Page, Panel, StatusBadge } from '../ui';

const GROUPS: { id: ProjectFile['group']; title: string }[] = [
  { id: 'models', title: '3D models and animations' },
  { id: 'textures', title: 'Textures' },
  { id: 'renders', title: 'Renders' },
  { id: 'audio', title: 'Audio' },
  { id: 'levels', title: 'Levels' },
  { id: 'blueprints', title: 'Unreal assets and Blueprints' },
  { id: 'source', title: 'Source code' },
  { id: 'documents', title: 'Documents and project state' },
  { id: 'other', title: 'Other files' },
];

function Specification({ spec }: { spec: GameSpec }) {
  const lists: [string, string[]][] = [
    ['Characters', spec.characters],
    ['Environments', spec.environments],
    ['Props', spec.props],
    ['Mechanics', spec.mechanics],
    ['Audio', spec.audio],
    ['Interface', spec.interface],
    ['Out of scope', spec.outOfScope],
  ];
  return (
    <div className="spec">
      <h3>{spec.title}</h3>
      <p>{spec.summary}</p>
      <dl>
        <dt>Genre</dt>
        <dd>{spec.genre}</dd>
        <dt>Perspective</dt>
        <dd>{spec.perspective}</dd>
        <dt>Core loop</dt>
        <dd>{spec.coreLoop}</dd>
        <dt>Objective</dt>
        <dd>{spec.objective}</dd>
      </dl>
      <div className="spec-lists">
        {lists
          .filter(([, items]) => items.length)
          .map(([title, items]) => (
            <div key={title}>
              <h4>{title}</h4>
              <ul>
                {items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ))}
      </div>
      {spec.story && (
        <>
          <h4>Story</h4>
          <p className="prose">{spec.story}</p>
        </>
      )}
    </div>
  );
}

export function ProjectView({
  projectId,
  environment,
  onChat,
  onDeleted,
}: {
  projectId: string;
  environment: Environment | null;
  onChat: () => void;
  onDeleted: () => void;
}) {
  const project = useLoad(() => call('projects:get', projectId), `project-${projectId}`);
  const files = useLoad(() => call('projects:files', projectId), `files-${projectId}`);
  useStudioEvents((event) => {
    if (event.projectId === projectId && (event.type === 'project-changed' || event.type === 'runs-changed')) {
      project.reload();
      files.reload();
    }
  });
  const data = project.data;
  if (!data) return <ErrorNote message={project.error} />;
  return (
    <Page
      title={data.name}
      subtitle={data.directory}
      actions={
        <>
          <button type="button" className="button button-primary" onClick={onChat}>
            Open the chat
          </button>
          <ActionButton run={() => call('projects:openFolder', projectId)}>Open folder</ActionButton>
          <ActionButton
            variant="danger"
            run={async () => {
              if (await call('projects:delete', projectId)) onDeleted();
            }}
          >
            Delete
          </ActionButton>
        </>
      }
    >
      <div className="columns">
        <div className="stack">
          <Panel title="Brief">
            <p className="prose">{data.prompt}</p>
          </Panel>
          <Panel title="Game specification">
            {data.spec ? <Specification spec={data.spec} /> : <Empty title="Not written yet">The agent writes it when it starts.</Empty>}
          </Panel>
          <Panel title="Production plan" aside={<StatusBadge status={data.stage} />}>
            {data.tasks.length ? (
              <table>
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Work</th>
                    <th>Depends on</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.tasks.map((task) => (
                    <tr key={task.id}>
                      <td>
                        <details>
                          <summary>{task.title}</summary>
                          <p className="prose muted">{task.description}</p>
                          {task.notes.map((note) => (
                            <p key={note.at} className="small">
                              <b>{note.by}:</b> {note.text}
                            </p>
                          ))}
                          {task.artifacts.map((artifact) => (
                            <code key={artifact}>{artifact}</code>
                          ))}
                        </details>
                      </td>
                      <td>{task.area ? label(task.area) : '—'}</td>
                      <td className="muted">
                        {task.dependsOn.map((d) => data.tasks.find((t) => t.id === d)?.title ?? d).join(', ') || '—'}
                      </td>
                      <td>
                        <StatusBadge status={task.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">No tasks yet.</p>
            )}
          </Panel>
        </div>
        <div className="stack">
          {data.kind === 'game3d' && <UnrealPanel projectId={projectId} environment={environment} />}
          <Panel title="References" aside={<ActionButton variant="quiet" run={async () => (await call('projects:addReferences', projectId), project.reload(), files.reload())}>Add</ActionButton>}>
            {data.references.length ? (
              <ul className="plain">
                {data.references.map((r) => (
                  <li key={r.path}>
                    {r.name} <span className="muted small">{formatBytes(r.bytes)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">None attached.</p>
            )}
          </Panel>
          <Panel title="Project files" aside={<button type="button" className="button button-quiet" onClick={() => files.reload()}>Refresh</button>}>
            <ErrorNote message={files.error} />
            {GROUPS.map((group) => {
              const members = files.data?.filter((f) => f.group === group.id) ?? [];
              return (
                <details key={group.id} className="file-group" aria-disabled={!members.length}>
                  <summary>
                    {group.title} <span className="muted">{members.length}</span>
                  </summary>
                  <ul>
                    {members.slice(0, 300).map((file) => (
                      <li key={file.path}>
                        <button type="button" className="link" title="Show in Explorer" onClick={() => void call('projects:revealFile', projectId, file.path)}>
                          {file.path}
                        </button>
                        <span className="muted small">{formatBytes(file.bytes)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              );
            })}
          </Panel>
        </div>
      </div>
    </Page>
  );
}
