import { useEffect } from 'react';
import type { Environment, Settings } from '../../../shared/types';
import { call, useLoad, useStudioEvents } from '../api';
import { isGame, KINDS } from '../kinds';
import { ErrorNote } from '../ui';
import { Assets } from './Assets';
import { Chat } from './Chat';
import { Play2D } from './Play2D';
import { Preview } from './Preview';
import { ProjectView } from './ProjectView';

export type Tab = 'chat' | 'assets' | 'play' | 'plan';

export function ProjectShell({
  projectId,
  tab,
  setTab,
  settings,
  environment,
  onOverview,
  onDeleted,
  onSettings,
}: {
  projectId: string;
  tab: Tab;
  setTab: (tab: Tab) => void;
  settings: Settings;
  environment: Environment | null;
  onOverview: () => void;
  onDeleted: () => void;
  onSettings: () => void;
}) {
  const project = useLoad(() => call('projects:get', projectId), `project-${projectId}`);
  const files = useLoad(() => call('projects:files', projectId), `files-${projectId}`);
  useStudioEvents((event) => {
    if (event.projectId === projectId && (event.type === 'project-changed' || event.type === 'runs-changed')) {
      project.reload();
      files.reload();
    }
  });
  // Files an agent wrote while another tab was open are not announced, so look again when needed.
  useEffect(() => {
    if (tab === 'play' || tab === 'assets') files.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);
  const data = project.data;
  if (!data) {
    return (
      <div className="content">
        <ErrorNote message={project.error} />
        {!project.error && (
          <div className="loading" aria-label="Loading">
            <div className="skeleton" style={{ width: '40%' }} />
            <div className="skeleton" />
            <div className="skeleton" style={{ width: '75%' }} />
          </div>
        )}
      </div>
    );
  }

  const info = KINDS[data.kind];
  const changed = () => {
    project.reload();
    onOverview();
  };
  /** Sends a request to the agent from outside the chat, then shows the chat. */
  const askAgent = async (message: string) => {
    const agentId = settings.activeAgent;
    const agent = environment?.agents.find((a) => a.id === agentId);
    if (!agent?.found) throw new Error(`${agent?.name ?? 'The agent'} is not set up. Open Settings to choose one.`);
    await call('runs:start', { projectId, agentId, message, resume: Boolean(data.sessions[agentId]), untilDone: true });
    setTab('chat');
  };
  const hasGame2d = Boolean(files.data?.some((f) => f.path === 'web/index.html'));
  const tabs: { id: Tab; title: string; count?: number }[] = [
    { id: 'chat', title: 'Chat' },
    { id: 'assets', title: info.assets, count: data.assets.length },
    ...(isGame(data.kind) ? [{ id: 'play' as Tab, title: 'Play' }] : []),
    { id: 'plan', title: isGame(data.kind) ? 'Plan and files' : 'Details' },
  ];
  const active = tabs.some((t) => t.id === tab) ? tab : 'chat';
  const subtitle = [
    info.title,
    isGame(data.kind) ? `${data.length} length` : '',
    data.kind === 'game3d' || data.kind === 'model3d' ? `${data.quality} detail` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      <header className="proj-head">
        <div className="proj-title">
          <strong title={data.name}>{data.name}</strong>
          <span>{subtitle}</span>
        </div>
        <nav className="tabs" aria-label="Project sections">
          {tabs.map((item) => (
            <button key={item.id} type="button" className={`tab ${active === item.id ? 'active' : ''}`} aria-current={active === item.id ? 'page' : undefined} onClick={() => setTab(item.id)}>
              {item.title}
              {item.count ? <span className="count">{item.count}</span> : null}
            </button>
          ))}
        </nav>
      </header>
      <main className={`content ${active === 'chat' ? 'flush' : ''}`}>
        {active === 'chat' && <Chat key={projectId} project={data} settings={settings} environment={environment} onChanged={changed} onSettings={onSettings} />}
        {active === 'assets' && <Assets project={data} onChanged={changed} askAgent={askAgent} />}
        {active === 'play' && data.kind === 'game3d' && <Preview projectId={projectId} environment={environment} />}
        {active === 'play' && data.kind === 'game2d' && <Play2D projectId={projectId} hasGame={hasGame2d} />}
        {active === 'plan' && <ProjectView projectId={projectId} environment={environment} onChat={() => setTab('chat')} onDeleted={onDeleted} />}
      </main>
    </>
  );
}


