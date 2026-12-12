import { useEffect, useState } from 'react';
import { call, useLoad, useStudioEvents } from './api';
import { KINDS } from './kinds';
import { ErrorNote, Gem, Icon } from './ui';
import { Home } from './views/Home';
import { ProjectShell, type Tab } from './views/ProjectShell';
import { SettingsView } from './views/Settings';

type Route = { name: 'home' } | { name: 'settings' } | { name: 'project'; id: string; tab: Tab };

function stored(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Remembering is a convenience only.
  }
}

function ago(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
}

export function App() {
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [collapsed, setCollapsed] = useState(() => stored('sidebar') === 'collapsed');
  const [filter, setFilter] = useState('');
  const overview = useLoad(() => call('overview:get'), 'overview');
  const settings = useLoad(() => call('settings:get'), 'settings');
  const [environmentVersion, setEnvironmentVersion] = useState(0);
  const environment = useLoad(() => call('environment:detect', false), `environment-${environmentVersion}`);

  useStudioEvents((event) => {
    if (event.type === 'project-changed' || event.type === 'runs-changed') overview.reload();
  });

  // Reopen the project that was open last time, once, unless the person went to the home screen.
  useEffect(() => {
    const last = stored('project');
    if (last && overview.data?.projects.some((p) => p.id === last) && route.name === 'home' && !stored('home-visited')) {
      setRoute({ name: 'project', id: last, tab: 'chat' });
    }
    // Only on the first load of the project list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview.data !== null]);

  useEffect(() => {
    if (route.name === 'project') remember('project', route.id);
  }, [route]);
  useEffect(() => remember('sidebar', collapsed ? 'collapsed' : 'open'), [collapsed]);

  // Ctrl+B folds the sidebar, Ctrl+K starts something new.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === 'b') (e.preventDefault(), setCollapsed((c) => !c));
      if (e.key.toLowerCase() === 'k') (e.preventDefault(), remember('home-visited', '1'), setRoute({ name: 'home' }));
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const projects = overview.data?.projects ?? [];
  const shown = filter.trim() ? projects.filter((p) => p.name.toLowerCase().includes(filter.trim().toLowerCase())) : projects;
  const live = new Set((overview.data?.runs ?? []).map((r) => r.projectId));
  const openProject = (id: string, tab: string = 'chat') => {
    overview.reload();
    setRoute({ name: 'project', id, tab: tab as Tab });
  };
  const activeAgent = environment.data?.agents.find((a) => a.id === settings.data?.activeAgent);

  return (
    <div className={`shell ${collapsed ? 'collapsed' : ''}`}>
      <nav className="sidebar" aria-label="TurboMesh">
        <div className="brand">
          <Gem />
          <span>TurboMesh</span>
          <button type="button" className="fold" onClick={() => setCollapsed(!collapsed)} title="Show or hide the sidebar (Ctrl+B)" aria-label="Show or hide the sidebar">
            <Icon name="sidebar" />
          </button>
        </div>
        <button
          type="button"
          className={`new-chat ${route.name === 'home' ? 'active' : ''}`}
          title="Start something new (Ctrl+K)"
          onClick={() => {
            remember('home-visited', '1');
            setRoute({ name: 'home' });
          }}
        >
          <Icon name="plus" />
          <span>New creation</span>
        </button>
        {projects.length > 5 && (
          <label className="side-search">
            <Icon name="search" />
            <input value={filter} placeholder="Search projects" aria-label="Search projects" onChange={(e) => setFilter(e.target.value)} />
          </label>
        )}
        <div className="side-label">Projects</div>
        <div className="side-list">
          {projects.length === 0 && <p className="muted small" style={{ padding: '4px 10px' }}>Nothing here yet.</p>}
          {filter && shown.length === 0 && <p className="muted small" style={{ padding: '4px 10px' }}>No match.</p>}
          {shown.map((project) => {
            const active = route.name === 'project' && route.id === project.id;
            return (
              <div key={project.id} className={`side-row ${active ? 'active' : ''}`}>
                <button
                  type="button"
                  title={project.name}
                  className={`side-item ${active ? 'active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => openProject(project.id)}
                >
                  <Icon name={KINDS[project.kind].icon} />
                  <span className="name">{project.name}</span>
                  {live.has(project.id) ? <span className="dot-live" role="status" aria-label="Agent working" /> : <span className="when">{ago(project.updatedAt)}</span>}
                </button>
                <button
                  type="button"
                  className="side-del"
                  title="Delete (moves to the Recycle Bin)"
                  aria-label={`Delete ${project.name}`}
                  onClick={async () => {
                    if (await call('projects:delete', project.id).catch(() => false)) {
                      overview.reload();
                      if (active) setRoute({ name: 'home' });
                    }
                  }}
                >
                  <Icon name="trash" />
                </button>
              </div>
            );
          })}
        </div>
        <div className="side-foot">
          <button type="button" className={`side-item ${route.name === 'settings' ? 'active' : ''}`} onClick={() => setRoute({ name: 'settings' })}>
            <Icon name="settings" />
            <span className="name">Settings</span>
          </button>
          {activeAgent && (
            <p className="agent-state" title={activeAgent.found ? activeAgent.support : activeAgent.detail}>
              <i className={activeAgent.found && activeAgent.signedIn !== false ? 'ok' : 'bad'} />
              {activeAgent.name}
              {activeAgent.found ? (activeAgent.signedIn === false ? ' · not signed in' : '') : ' · not set up'}
            </p>
          )}
        </div>
      </nav>
      <div className="main">
        {route.name === 'project' ? (
          settings.data && projects.some((p) => p.id === route.id) ? (
            <ProjectShell
              key={route.id}
              projectId={route.id}
              tab={route.tab}
              setTab={(tab) => setRoute({ name: 'project', id: route.id, tab })}
              settings={settings.data}
              environment={environment.data}
              onOverview={overview.reload}
              onSettings={settings.reload}
              onDeleted={() => {
                overview.reload();
                setRoute({ name: 'home' });
              }}
            />
          ) : (
            <main className="content">
              <ErrorNote message={overview.error || settings.error} />
              {overview.data && !projects.some((p) => p.id === route.id) && <p className="muted">That project no longer exists.</p>}
            </main>
          )
        ) : (
          <main className="content">
            <ErrorNote message={overview.error || settings.error} />
            {route.name === 'home' && (
              <Home
                overview={overview.data}
                settings={settings.data}
                environment={environment.data}
                open={openProject}
                goSettings={() => setRoute({ name: 'settings' })}
                onSettings={settings.reload}
              />
            )}
            {route.name === 'settings' && settings.data && (
              <SettingsView
                saved={settings.data}
                environment={environment.data}
                environmentError={environment.error}
                onSaved={() => {
                  settings.reload();
                  overview.reload();
                  setEnvironmentVersion((v) => v + 1);
                }}
                onRescan={async () => {
                  await call('environment:detect', true);
                  setEnvironmentVersion((v) => v + 1);
                }}
              />
            )}
          </main>
        )}
      </div>
    </div>
  );
}
