/** An HTTPS address on the user's Cloudflare domain, for AI services on the internet. */
import { useEffect, useState } from 'react';
import type { Settings } from '../../shared/types';
import { KeyField } from './AgentSettings';
import { call, formatTime, useLoad } from './api';
import { ActionButton, Badge, ErrorNote, Panel } from './ui';

export function RemoteAccessPanel({
  draft,
  saved,
  onChange,
}: {
  draft: Settings['remote'];
  saved: Settings['remote'];
  onChange: (next: Settings['remote']) => void;
}) {
  const status = useLoad(() => call('remote:status'), `remote-${saved.enabled}-${saved.hostname}-${saved.port}-${saved.mode}`);
  const secrets = useLoad(() => call('secrets:status'), 'secrets-remote');
  const [test, setTest] = useState('');
  const data = status.data;
  useEffect(() => {
    // Progress, new clients and tunnel state change on their own.
    const timer = setInterval(status.reload, 3000);
    return () => clearInterval(timer);
  }, [status.reload]);
  const unsaved = draft.hostname !== saved.hostname || draft.port !== saved.port || draft.mode !== saved.mode;
  const tunnel = data?.tunnel.state ?? 'off';
  return (
    <Panel
      title="Connect from the internet (HTTPS)"
      aside={
        <Badge tone={tunnel === 'connected' ? 'good' : tunnel === 'working' ? 'live' : tunnel === 'failed' || data?.error ? 'bad' : 'idle'}>
          {tunnel === 'connected' ? 'Online' : tunnel === 'working' ? 'Connecting' : tunnel === 'failed' || data?.error ? 'Problem' : 'Off'}
        </Badge>
      }
    >
      <ErrorNote message={status.error || data?.error || ''} />
      <p className="small muted">
        Claude’s website and other online services accept only a public <b>https</b> address. This gives your studio one on your own
        Cloudflare domain. Keep TurboMesh open while the AI works.
      </p>
      <label className="field">
        Hostname on your Cloudflare domain
        <input value={draft.hostname} placeholder="gem.yourdomain.com" onChange={(e) => onChange({ ...draft, hostname: e.target.value.trim().toLowerCase() })} />
        <span>Use a new name that has no DNS record yet.</span>
      </label>
      <details>
        <summary className="small">Advanced</summary>
        <label className="field">
          How the tunnel is made
          <select value={draft.mode} onChange={(e) => onChange({ ...draft, mode: e.target.value as 'managed' | 'token' })}>
            <option value="managed">The studio sets it up (sign in to Cloudflare once)</option>
            <option value="token">I made a tunnel in Cloudflare’s dashboard</option>
          </select>
        </label>
        <label className="field">
          Local port
          <input type="number" min={1024} max={65535} value={Number.isFinite(draft.port) ? draft.port : ''} onChange={(e) => onChange({ ...draft, port: e.target.valueAsNumber })} />
        </label>
        {draft.mode === 'token' && (
          <>
            <p className="small muted selectable">
              In Cloudflare’s dashboard, give the tunnel a public hostname <b>{draft.hostname || 'gem.yourdomain.com'}</b> with the
              service <code>http://127.0.0.1:{draft.port}</code>, then paste the tunnel token here.
            </p>
            <KeyField title="Tunnel token" name="cloudflare" status={secrets.data} blocked="" onSaved={secrets.reload} />
          </>
        )}
      </details>
      {data && !data.cloudflared.found && <p className="note note-warn small selectable">{data.cloudflared.detail}</p>}
      {unsaved && <p className="note note-warn small">Press “Save changes” at the top to apply this.</p>}
      <div className="row">
        <ActionButton
          variant="primary"
          disabled={unsaved || !saved.hostname || tunnel === 'working'}
          run={async () => {
            setTest('');
            await call('remote:setup');
            status.reload();
          }}
        >
          {tunnel === 'connected' ? 'Reconnect' : 'Set up and connect'}
        </ActionButton>
        {(data?.enabled || tunnel !== 'off') && (
          <>
            <ActionButton variant="danger" run={async () => (await call('remote:stop'), setTest(''), status.reload())}>
              Turn off
            </ActionButton>
            <ActionButton run={async () => setTest((await call('remote:test')).detail)}>Test the address</ActionButton>
          </>
        )}
      </div>
      {data?.tunnel.detail && <pre className={`small selectable ${tunnel === 'failed' ? 'level-error' : 'muted'}`}>{data.tunnel.detail}</pre>}
      {test && <p className="small selectable">{test}</p>}
      {data?.enabled && data.url && (
        <>
          <p className="selectable">
            Address for your AI: <code>{data.url}</code>
          </p>
          <ol className="steps small">
            <li>In Claude open Settings, Connectors, then Add custom connector.</li>
            <li>Paste the address above and press Connect. Leave the other fields empty.</li>
            <li>A page shows a code. Check that TurboMesh shows the same code, then press Allow here.</li>
          </ol>
          <p className="small muted">
            {data.allowBlenderPython ? 'Approved clients may run Python in Blender.' : 'Approved clients may not run code in Blender, so they cannot model.'}{' '}
            Press “Set up and connect” again to change that.
          </p>
        </>
      )}
      {data && data.clients.length > 0 && (
        <>
          <h4>Signed-in clients</h4>
          <ul className="plain small">
            {data.clients.map((client, index) => (
              <li key={index}>
                {client.name} <span className="muted">since {formatTime(client.connectedAt)}{client.lastUsedAt && `, last used ${formatTime(client.lastUsedAt)}`}</span>
              </li>
            ))}
          </ul>
          <ActionButton variant="danger" run={async () => (await call('remote:revokeAll'), status.reload())}>
            Sign everyone out
          </ActionButton>
        </>
      )}
    </Panel>
  );
}
