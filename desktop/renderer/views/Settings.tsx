import { useEffect, useState } from 'react';
import type { Environment, Settings } from '../../../shared/types';
import { AgentSettings } from '../AgentSettings';
import { call, useLoad } from '../api';
import { ExternalAccessPanel } from '../ExternalAccess';
import { Detected, PathField } from '../fields';
import { RemoteAccessPanel } from '../RemoteAccess';
import { ActionButton, Badge, ErrorNote, Page, Panel } from '../ui';

export function SettingsView({
  saved,
  environment,
  environmentError,
  onSaved,
  onRescan,
}: {
  saved: Settings;
  environment: Environment | null;
  environmentError: string;
  onSaved: () => void;
  onRescan: () => Promise<void>;
}) {
  const [draft, setDraft] = useState(saved);
  useEffect(() => setDraft(saved), [saved]);
  const mcp = useLoad(() => call('mcp:info'), 'mcp');
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const change = (edit: (next: Settings) => void) => {
    const next = structuredClone(draft);
    edit(next);
    setDraft(next);
  };
  return (
    <Page
      title="Settings"
      actions={
        <>
          <ActionButton run={onRescan}>Check this computer again</ActionButton>
          <ActionButton
            variant="primary"
            disabled={!dirty}
            run={async () => {
              await call('settings:save', draft);
              onSaved();
            }}
          >
            Save changes
          </ActionButton>
        </>
      }
    >
      <ErrorNote message={environmentError || mcp.error} />
      <div className="columns even">
        <div className="stack">
          <RemoteAccessPanel draft={draft.remote} saved={saved.remote} onChange={(v) => change((s) => void (s.remote = v))} />
          <ExternalAccessPanel draft={draft.external} saved={saved.external} onChange={(v) => change((s) => void (s.external = v))} onSettingsChanged={onSaved} />
          <AgentSettings draft={draft} saved={saved} environment={environment} change={change} onSecretSaved={() => void onRescan()} />
          <Panel title="Permissions">
            <div className="note note-warn small">
              Agents run without asking for permission step by step. Blender Python is not a sandbox: code run in Blender can reach
              anything your Windows account can. Use agents you trust.
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={draft.permissions.allowBlenderPython}
                onChange={(e) => change((s) => void (s.permissions.allowBlenderPython = e.target.checked))}
              />
              Allow agents to run Python in Blender (needed for original modelling)
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={draft.permissions.allowShell}
                onChange={(e) => change((s) => void (s.permissions.allowShell = e.target.checked))}
              />
              Allow Claude Code and Hermes to run shell commands
            </label>
            <label className="field">
              Codex sandbox
              <select
                value={draft.permissions.codexSandbox}
                onChange={(e) => change((s) => void (s.permissions.codexSandbox = e.target.value as Settings['permissions']['codexSandbox']))}
              >
                <option value="read-only">Read only</option>
                <option value="workspace-write">May write inside the project</option>
              </select>
            </label>
          </Panel>
        </div>
        <div className="stack">
          <Panel title="Blender">
            <Detected tool={environment?.blender} />
            <PathField
              title="Program"
              value={draft.blender.executable}
              placeholder="Automatic detection"
              pick="dialog:pickExecutable"
              onChange={(v) => change((s) => void (s.blender.executable = v))}
            />
          </Panel>
          <Panel title="Unreal Engine">
            <Detected tool={environment?.unreal} />
            {environment?.unreal.found && environment.unreal.detail && <p className="muted small">{environment.unreal.detail}</p>}
            <p className="small muted">Open Unreal from a project’s page. The studio starts the editor and connects to it.</p>
            <PathField
              title="Engine folder"
              value={draft.unreal.engineDir}
              placeholder="Automatic detection"
              pick="dialog:pickDirectory"
              onChange={(v) => change((s) => void (s.unreal.engineDir = v))}
            />
            <label className="check">
              <input type="checkbox" checked={draft.unreal.hidden} onChange={(e) => change((s) => void (s.unreal.hidden = e.target.checked))} />
              Run the editor without a window
            </label>
            <label className="field">
              Use an editor I open myself (advanced; leave empty otherwise)
              <input value={draft.unreal.attachUrl} placeholder="http://127.0.0.1:8000/mcp" onChange={(e) => change((s) => void (s.unreal.attachUrl = e.target.value.trim()))} />
              <span>In that editor, enable the “Unreal MCP” and “Editor Toolset” plugins and start the MCP server.</span>
            </label>
            <p className="small muted">
              C++ tools:{' '}
              {environment?.cppToolchain.found
                ? environment.cppToolchain.version
                : 'not installed. Blueprint games build without them; C++ code would need them.'}
            </p>
          </Panel>
          <Panel title="Audio tools">
            <p className="muted">
              Not built yet. Optional generated audio needs about 7.4 GB of model downloads; nothing will be installed without your
              approval.
            </p>
          </Panel>
          <Panel title="Projects">
            <PathField
              title="Projects folder"
              value={draft.projectsDir}
              placeholder="Folder"
              pick="dialog:pickDirectory"
              onChange={(v) => change((s) => void (s.projectsDir = v))}
            />
          </Panel>
          <Panel title="This computer">
            {environment && (
              <p className="small muted">
                {environment.hardware.cpu} · {environment.hardware.threads} threads · {environment.hardware.memoryGb} GB RAM
                <br />
                {environment.hardware.gpu}
                <br />
                {environment.hardware.os}
              </p>
            )}
          </Panel>
          <Panel title="MCP server" aside={mcp.data && <Badge tone={mcp.data.running ? 'good' : 'bad'}>{mcp.data.running ? 'Running' : 'Stopped'}</Badge>}>
            <p className="small muted">
              <code>{mcp.data?.url}</code> · this computer only · each agent run gets its own token.
            </p>
            <details>
              <summary>{mcp.data?.tools.length ?? 0} tools offered to agents</summary>
              <ul className="plain small">
                {mcp.data?.tools.map((tool) => (
                  <li key={tool.name}>
                    <code>{tool.name}</code> <span className="muted">{tool.description}</span>
                  </li>
                ))}
              </ul>
            </details>
          </Panel>
        </div>
      </div>
    </Page>
  );
}
