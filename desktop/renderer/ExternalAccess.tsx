/** Lets the user connect an AI client of their own to the studio's MCP server. */
import { useEffect, useState } from 'react';
import type { ClientKind, Settings } from '../../shared/types';
import { call, formatTime, useLoad } from './api';
import { ActionButton, Badge, ErrorNote, Panel } from './ui';

const CLIENTS: { kind: ClientKind; title: string; where: string }[] = [
  { kind: 'claude-code', title: 'Claude Code', where: 'Paste the command into PowerShell, then start a new Claude Code session.' },
  { kind: 'claude-desktop', title: 'Claude Desktop', where: 'In Claude Desktop open Settings, Developer, Edit Config. Merge this into the file and restart Claude.' },
  { kind: 'codex', title: 'Codex CLI', where: 'Add this to .codex\\config.toml in your user folder.' },
  { kind: 'hermes', title: 'Hermes Agent', where: 'Add this to config.yaml in your Hermes folder.' },
  { kind: 'json', title: 'Cursor and others', where: 'For clients that accept a JSON entry with a URL and headers.' },
];

export function ExternalAccessPanel({
  draft,
  saved,
  onChange,
  onSettingsChanged,
}: {
  draft: Settings['external'];
  saved: Settings['external'];
  onChange: (next: Settings['external']) => void;
  onSettingsChanged: () => void;
}) {
  const desktop = useLoad(() => call('claudeDesktop:status'), `desktop-${saved.enabled}-${saved.port}`);
  const mcp = useLoad(() => call('mcp:info'), `mcp-${saved.enabled}-${saved.port}`);
  const [copied, setCopied] = useState('');
  const access = mcp.data?.external;
  useEffect(() => {
    if (!saved.enabled) return;
    // Shows when a client connects, without the user having to refresh.
    const timer = setInterval(mcp.reload, 4000);
    return () => clearInterval(timer);
  }, [saved.enabled, mcp.reload]);
  const unsaved = draft.enabled !== saved.enabled || draft.port !== saved.port;
  return (
    <Panel
      title="Connect an AI on this computer"
      aside={
        access?.url ? (
          <Badge tone={access.lastRequestAt ? 'good' : 'live'}>{access.lastRequestAt ? 'Client connected' : 'Waiting for a client'}</Badge>
        ) : (
          <Badge tone="idle">Off</Badge>
        )
      }
    >
      <ErrorNote message={mcp.error || access?.error || ''} />
      <p className="small muted">
        For programs running on this computer: Claude Desktop, Claude Code, Codex, Cursor. No domain needed. Claude’s “Add custom
        connector” box cannot use this local address; use the internet section for that. Keep TurboMesh open while the AI works.
      </p>
      <ErrorNote message={desktop.error || desktop.data?.error || ''} />
      <div className="desktop-setup">
        <div>
          <strong>Claude Desktop</strong>{' '}
          {desktop.data?.installed && <Badge tone={desktop.data.current ? 'good' : 'warn'}>{desktop.data.current ? 'Added' : 'Needs updating'}</Badge>}
          <span className="muted small selectable">
            {desktop.data?.installed
              ? 'Open Claude Desktop again after quitting it completely (also from the icon near the clock).'
              : 'Quit Claude Desktop first, then add the studio here in one step.'}
          </span>
        </div>
        <div className="row">
          <ActionButton
            variant="primary"
            run={async () => {
              await call('claudeDesktop:install');
              onSettingsChanged();
              desktop.reload();
            }}
          >
            {desktop.data?.installed ? 'Update' : 'Add to Claude Desktop'}
          </ActionButton>
          {desktop.data?.installed && (
            <ActionButton variant="quiet" run={async () => (await call('claudeDesktop:remove'), desktop.reload())}>
              Remove
            </ActionButton>
          )}
        </div>
      </div>
      <label className="check">
        <input type="checkbox" checked={draft.enabled} onChange={(e) => onChange({ ...draft, enabled: e.target.checked })} />
        Allow AI clients on this computer to connect
      </label>
      <label className="field">
        Port
        <input type="number" min={1024} max={65535} value={Number.isFinite(draft.port) ? draft.port : ''} onChange={(e) => onChange({ ...draft, port: e.target.valueAsNumber })} />
      </label>
      {unsaved && <p className="note note-warn small">Press “Save changes” at the top to apply this.</p>}
      {access?.url && !unsaved && (
        <>
          <p className="small selectable">
            Address: <code>{access.url}</code>
          </p>
          {access.lastRequestAt && (
            <p className="small muted">
              Last request {formatTime(access.lastRequestAt)}
              {access.lastClient && ` from ${access.lastClient}`}
            </p>
          )}
          <p className="note note-warn small">
            The copied setup contains your connection key. Anyone holding it on this computer can use these tools, including running
            code in Blender. Do not share it.
          </p>
          <ul className="clients">
            {CLIENTS.map((client) => (
              <li key={client.kind}>
                <div>
                  <strong>{client.title}</strong>
                  <span className="muted small">{client.where}</span>
                </div>
                <ActionButton
                  run={async () => {
                    await call('external:copy', client.kind);
                    setCopied(client.kind);
                  }}
                >
                  {copied === client.kind ? 'Copied' : 'Copy setup'}
                </ActionButton>
              </li>
            ))}
          </ul>
          <ActionButton variant="quiet" run={async () => (await call('external:newToken'), setCopied(''), mcp.reload())}>
            Replace the connection key
          </ActionButton>
        </>
      )}
    </Panel>
  );
}
