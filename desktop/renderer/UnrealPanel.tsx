/** Open, watch and close the project's Unreal Editor, and build the playable game. */
import { useEffect } from 'react';
import type { Environment } from '../../shared/types';
import { call, useLoad, useStudioEvents } from './api';
import { ActionButton, Badge, ErrorNote, Panel, type Tone } from './ui';

const EDITOR: Record<string, { tone: Tone; text: string }> = {
  stopped: { tone: 'idle', text: 'Closed' },
  starting: { tone: 'live', text: 'Starting' },
  ready: { tone: 'good', text: 'Connected' },
  failed: { tone: 'bad', text: 'Failed' },
};

export function useUnreal(projectId: string) {
  const unreal = useLoad(() => call('unreal:status', projectId), `unreal-${projectId}`);
  useStudioEvents((event) => {
    if (event.type === 'unreal-changed') unreal.reload();
  });
  const busy = unreal.data?.editor.state === 'starting' || unreal.data?.packaging.state === 'running';
  useEffect(() => {
    if (!busy) return;
    // Progress text changes without an event while Unreal works.
    const timer = setInterval(unreal.reload, 5000);
    return () => clearInterval(timer);
  }, [busy, unreal.reload]);
  return unreal;
}

export function UnrealPanel({ projectId, environment }: { projectId: string; environment: Environment | null }) {
  const unreal = useUnreal(projectId);
  const editor = unreal.data?.editor;
  const engine = environment?.unreal;
  const open = editor?.state === 'ready' || editor?.state === 'starting';
  return (
    <Panel title="Unreal Editor" aside={editor && <Badge tone={EDITOR[editor.state]!.tone}>{EDITOR[editor.state]!.text}</Badge>}>
      <ErrorNote message={unreal.error} />
      {engine && (!engine.found || engine.detail) ? (
        <p className="note note-warn small">{engine.detail}</p>
      ) : (
        <>
          <p className="small muted">
            Agents work inside the Unreal Editor, so it has to be running. The studio opens it for you
            {engine ? ` (Unreal ${engine.version})` : ''}; the first start can take several minutes.
          </p>
          {editor?.detail && <p className={`small selectable ${editor.state === 'failed' ? 'level-error' : ''}`}>{editor.detail}</p>}
          {editor?.state === 'ready' && (
            <p className="small muted selectable">
              Unreal’s MCP address: <code>{editor.url}</code>
            </p>
          )}
          <div className="row">
            {open ? (
              <ActionButton run={async () => (await call('unreal:close', projectId), unreal.reload())}>
                {editor?.attached ? 'Disconnect' : 'Save and close Unreal'}
              </ActionButton>
            ) : (
              <ActionButton variant="primary" run={async () => (await call('unreal:open', projectId), unreal.reload())}>
                Open Unreal and connect
              </ActionButton>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}
