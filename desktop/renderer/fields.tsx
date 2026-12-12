/** Form pieces shared by the settings screens. */
import type { ToolStatus } from '../../shared/types';
import { call } from './api';
import { ActionButton, Badge } from './ui';

export function Detected({ tool }: { tool: ToolStatus | undefined }) {
  if (!tool) return <p className="muted small">Checking…</p>;
  return (
    <p className="small">
      <Badge tone={tool.found ? 'good' : 'bad'}>{tool.found ? `Found ${tool.version}` : 'Not found'}</Badge>{' '}
      <span className="muted selectable">{tool.found ? tool.path : tool.detail}</span>
    </p>
  );
}

export function PathField({
  title,
  value,
  placeholder,
  pick,
  onChange,
}: {
  title: string;
  value: string;
  placeholder: string;
  pick: 'dialog:pickExecutable' | 'dialog:pickDirectory';
  onChange: (value: string) => void;
}) {
  return (
    <div className="field">
      <span>{title}</span>
      <div className="row">
        <input readOnly value={value} placeholder={placeholder} aria-label={title} />
        <ActionButton
          run={async () => {
            const chosen = await call(pick);
            if (chosen) onChange(chosen);
          }}
        >
          Browse
        </ActionButton>
        {value && placeholder.startsWith('Automatic') && (
          <button type="button" className="button button-quiet" onClick={() => onChange('')}>
            Reset
          </button>
        )}
      </div>
    </div>
  );
}
