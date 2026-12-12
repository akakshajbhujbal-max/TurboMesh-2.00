import { useEffect, useState } from 'react';
import type { Environment } from '../../../shared/types';
import { call, formatBytes, formatTime, useLoad } from '../api';
import { GamePlayer } from '../GamePlayer';
import { useUnreal } from '../UnrealPanel';
import { ActionButton, Badge, Empty, ErrorNote, Page, Panel } from '../ui';

export function Preview({ projectId, environment }: { projectId: string; environment: Environment | null }) {
  const builds = useLoad(() => call('builds:list', projectId), `builds-${projectId}`);
  const unreal = useUnreal(projectId);
  const packaging = unreal.data?.packaging;
  const [check, setCheck] = useState('');
  useEffect(() => builds.reload(), [packaging?.state, builds.reload]);
  const canPackage = Boolean(environment?.unreal.found && !environment.unreal.detail);
  return (
    <Page
      title="Game Preview"
      subtitle="Play your game here, and package it as a Windows build."
      actions={
        <button type="button" className="button button-secondary" onClick={builds.reload}>
          Refresh
        </button>
      }
    >
      <ErrorNote message={builds.error || unreal.error} />
      <GamePlayer projectId={projectId} canPlay={canPackage} hasBuild={Boolean(builds.data?.length)} />
      <Panel
        title="Build the game"
        aside={
          packaging && packaging.state !== 'idle' ? (
            <Badge tone={packaging.state === 'succeeded' ? 'good' : packaging.state === 'failed' ? 'bad' : 'live'}>
              {packaging.state === 'running' ? 'Building' : packaging.state === 'succeeded' ? 'Built' : 'Failed'}
            </Badge>
          ) : undefined
        }
      >
        <p className="small muted">
          Packages the Unreal project as a Windows game. The project needs its main level, which is created the first time Unreal is
          opened for it.
        </p>
        {packaging?.detail && <pre className={packaging.state === 'failed' ? 'level-error' : ''}>{packaging.detail}</pre>}
        <div className="row">
          <ActionButton
            variant="primary"
            disabled={!canPackage || packaging?.state === 'running'}
            run={async () => {
              setCheck('');
              await call('unreal:package', projectId);
              unreal.reload();
            }}
          >
            Package for Windows
          </ActionButton>
          {packaging?.state === 'succeeded' && (
            <ActionButton
              run={async () => {
                const report = await call('unreal:checkBuild', projectId);
                setCheck(
                  report.started
                    ? 'Launch check passed: the game started and stayed running. This does not show it can be completed.'
                    : `Launch check failed. ${report.problems.join(' ')}`,
                );
              }}
            >
              Check that it launches
            </ActionButton>
          )}
        </div>
        {check && <p className="small selectable">{check}</p>}
      </Panel>
      {builds.data?.length ? (
        <Panel title="Builds">
          <table>
            <tbody>
              {builds.data.map((build) => (
                <tr key={build.path}>
                  <td>
                    <strong>{build.name}</strong>
                    <div className="muted small">{build.path}</div>
                  </td>
                  <td className="muted">{formatBytes(build.bytes)}</td>
                  <td className="muted">{formatTime(build.modifiedAt)}</td>
                  <td>
                    <div className="row">
                      <ActionButton
                        variant="primary"
                        run={async () => {
                          document.querySelector('.content')?.scrollTo({ top: 0 });
                          await call('player:start', { projectId, source: 'build', buildPath: build.path, lockMouse: false });
                        }}
                      >
                        Play here
                      </ActionButton>
                      <ActionButton run={() => call('builds:launch', projectId, build.path)}>Own window</ActionButton>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      ) : (
        <Empty title="This project has no playable build yet">
          Any Windows program placed in the project’s <code>builds</code> folder is listed here.
        </Empty>
      )}
    </Page>
  );
}
