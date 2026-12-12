/**
 * The in-app game screen. The game itself is a native window that the main process lays exactly
 * over the "stage" element, so this component reports where the stage is whenever that changes.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlaySource, PlayStatus } from '../../shared/types';
import { call, useLoad, useStudioEvents } from './api';
import { ActionButton, Badge, ErrorNote, Panel } from './ui';

export function usePlayer() {
  const status = useLoad(() => call('player:status'), 'player');
  useStudioEvents((event) => {
    if (event.type === 'player-changed') status.reload();
  });
  return status;
}

/** Reports the stage's rectangle while it is completely visible, and null otherwise. */
function usePlayArea(stage: React.RefObject<HTMLDivElement | null>, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let last = '';
    const report = () => {
      const element = stage.current;
      const view = element?.closest('.content')?.getBoundingClientRect();
      if (!element || !view) return;
      const box = element.getBoundingClientRect();
      // A native window cannot be clipped by the page, so it is hidden when scrolled out of view.
      const visible = box.top >= view.top - 1 && box.bottom <= view.bottom + 1 && box.width >= 160 && box.height >= 90;
      const area = visible
        ? { x: Math.max(0, box.left), y: Math.max(0, box.top), width: box.width, height: box.height }
        : null;
      const next = JSON.stringify(area);
      if (next === last) return;
      last = next;
      call('player:area', area).catch((error: Error) => console.error(error));
    };
    report();
    const observer = new ResizeObserver(report);
    if (stage.current) observer.observe(stage.current);
    window.addEventListener('resize', report);
    document.addEventListener('scroll', report, true);
    // Content above the stage can change height without any of the events above.
    const timer = setInterval(report, 300);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', report);
      document.removeEventListener('scroll', report, true);
      clearInterval(timer);
      call('player:area', null).catch((error: Error) => console.error(error));
    };
  }, [stage, active]);
}

const TITLES: Record<PlayStatus['state'], string> = {
  stopped: 'Not running',
  starting: 'Starting',
  running: 'Playing',
  failed: 'Failed',
};

export function GamePlayer({ projectId, canPlay, hasBuild }: { projectId: string; canPlay: boolean; hasBuild: boolean }) {
  const player = usePlayer();
  const stage = useRef<HTMLDivElement>(null);
  const [lockMouse, setLockMouse] = useState(false);
  const status = player.data;
  const mine = status?.projectId === projectId;
  const state = status && mine ? status.state : 'stopped';
  const active = state === 'starting' || state === 'running';
  usePlayArea(stage, active);
  const other = status && !mine && (status.state === 'starting' || status.state === 'running');

  const start = useCallback(
    async (source: PlaySource) => {
      // The game needs the whole stage on screen.
      stage.current?.scrollIntoView({ block: 'nearest' });
      const box = stage.current?.getBoundingClientRect();
      if (box) await call('player:area', { x: Math.max(0, box.left), y: Math.max(0, box.top), width: box.width, height: box.height });
      await call('player:start', { projectId, source, buildPath: null, lockMouse });
      player.reload();
    },
    [projectId, lockMouse, player.reload],
  );

  return (
    <Panel
      title="Play"
      aside={<Badge tone={state === 'running' ? 'good' : state === 'starting' ? 'live' : state === 'failed' ? 'bad' : 'idle'}>{TITLES[state]}</Badge>}
    >
      <ErrorNote message={player.error} />
      <div className="row player-bar">
        <ActionButton variant="primary" disabled={!canPlay || active} run={() => start('project')}>
          Play current project
        </ActionButton>
        <ActionButton disabled={!canPlay || !hasBuild || active} title={hasBuild ? undefined : 'Package the game first'} run={() => start('build')}>
          Play packaged game
        </ActionButton>
        {active && (
          <>
            <ActionButton variant="danger" run={async () => (await call('player:stop'), player.reload())}>
              Stop
            </ActionButton>
            {state === 'running' && <ActionButton variant="quiet" run={() => call('player:focus')}>Give the game the keyboard</ActionButton>}
          </>
        )}
        <label className="check" title="Takes effect the next time the game starts">
          <input type="checkbox" checked={lockMouse} disabled={active} onChange={(e) => setLockMouse(e.target.checked)} />
          Let the game lock the mouse
        </label>
      </div>
      {other && <p className="note note-warn small">Another project’s game is running. Starting this one closes it.</p>}
      <div className="stage" ref={stage}>
        <div className="stage-message">
          {state === 'running' ? (
            <p>The game is shown here. Scroll so this whole area is visible.</p>
          ) : state === 'starting' ? (
            <p>{status?.detail}</p>
          ) : state === 'failed' ? (
            <pre className="level-error selectable">{status?.detail}</pre>
          ) : (
            <p>
              {mine && status?.detail ? `${status.detail} ` : ''}Press Play to run your game inside the studio.
            </p>
          )}
        </div>
      </div>
      <p className="small muted">
        Click inside the game to control it. {lockMouse ? 'If the pointer is locked, press Alt+Tab to get it back.' : 'Hold a mouse button to look around.'}{' '}
        What the controls do depends on the game: a new level has only a free-flying camera (W, A, S, D).
      </p>
    </Panel>
  );
}
