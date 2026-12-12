import { useState, type ReactNode } from 'react';
import type { AgentStatus, ProjectStage, RunStatus, TaskStatus } from '../../shared/types';
import { label } from './api';

export function Page({ title, subtitle, actions, children }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>{title}</h1>
          {subtitle && <p className="muted">{subtitle}</p>}
        </div>
        {actions && <div className="row">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

export function Panel({ title, aside, children, className = '' }: { title?: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${className}`}>
      {(title || aside) && (
        <div className="panel-title">
          <h2>{title}</h2>
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}

export function ErrorNote({ message }: { message: string }) {
  return message ? (
    <div className="note note-error" role="alert">
      {message}
    </div>
  ) : null;
}

export type Tone = 'good' | 'warn' | 'bad' | 'idle' | 'live';

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

const TONES: Record<TaskStatus | RunStatus | ProjectStage, Tone> = {
  pending: 'idle',
  in_progress: 'live',
  blocked: 'warn',
  done: 'good',
  failed: 'bad',
  running: 'live',
  completed: 'good',
  stopped: 'idle',
  interrupted: 'warn',
  new: 'idle',
  planned: 'idle',
  in_production: 'live',
  tasks_complete: 'good',
};

export function StatusBadge({ status }: { status: TaskStatus | RunStatus | ProjectStage }) {
  return <Badge tone={TONES[status]}>{label(status)}</Badge>;
}

/** What the user should know about the chosen agent before starting it. */
export function AgentNote({ agent }: { agent: AgentStatus | undefined }) {
  if (!agent) return null;
  if (agent.signInHelp) return <p className="note note-warn small selectable">{agent.signInHelp}</p>;
  return <p className="muted small selectable">{agent.found ? agent.support : agent.detail}</p>;
}

export function AgentBadge({ agent }: { agent: AgentStatus }) {
  if (!agent.found) return <Badge tone="bad">{agent.id === 'custom' ? 'Not set up' : 'Not found'}</Badge>;
  return agent.signedIn === false ? <Badge tone="warn">Not signed in</Badge> : <Badge tone="good">Installed</Badge>;
}

/** A button for an asynchronous action: disabled while it runs, and it shows the failure. */
export function ActionButton({
  run,
  children,
  variant = 'secondary',
  disabled,
  title,
}: {
  run: () => Promise<unknown>;
  children: ReactNode;
  variant?: 'primary' | 'secondary' | 'danger' | 'quiet';
  disabled?: boolean;
  title?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <span className="action">
      <button
        type="button"
        className={`button button-${variant}`}
        disabled={disabled || busy}
        title={title}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            await run();
          } catch (failure) {
            setError((failure as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Working…' : children}
      </button>
      {error && (
        <span className="action-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}

const ICONS = {
  game3d: 'M6 8h12a4 4 0 014 4v3a3 3 0 01-5.3 1.9L15 15H9l-1.7 1.9A3 3 0 012 15v-3a4 4 0 014-4zM8 10.5v3M6.5 12h3M16 11.5h.01M18 13h.01',
  game2d: 'M4 4h16v16H4zM4 12h16M12 4v16',
  model3d: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  model2d: 'M4 20l4-1L19 8l-3-3L5 16zM14 6l3 3',
  send: 'M12 19V5M5 12l7-7 7 7',
  stop: 'M7 7h10v10H7z',
  attach: 'M20 11l-8.5 8.5a5 5 0 01-7-7L13 4a3.5 3.5 0 015 5l-8.5 8.5a2 2 0 01-3-3L14 7',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  plus: 'M12 5v14M5 12h14',
  chevron: 'M9 6l6 6-6 6',
  panel: 'M4 5h16v14H4zM15 5v14',
  download: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  refresh: 'M20 12a8 8 0 11-2.5-5.8M20 4v5h-5',
  folder: 'M3 6h7l2 2h9v11H3z',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  play: 'M7 4l13 8-13 8z',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-4.5-4.5',
  sidebar: 'M4 5h16v14H4zM9 5v14',
  copy: 'M9 9h10v11H9zM5 15V4h10',
  down: 'M12 5v14M5 12l7 7 7-7',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
} as const;
export type IconName = keyof typeof ICONS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

export function Gem() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <path className="gem-body" d="M16 2.8 27.2 9.4v13.2L16 29.2 4.8 22.6V9.4z" />
      <path className="gem-cut" d="M16 2.8V16M4.8 9.4 16 16l11.2-6.6M16 16v13.2M4.8 22.6 16 16l11.2 6.6" />
      <path className="bolt" d="M18 7 11.2 17.2h4.4L14 25.4 21.6 14.6h-4.5z" />
    </svg>
  );
}
/** A row of exclusive choices. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T;
  options: { id: T; title: string; hint?: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="seg" role="radiogroup">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="radio"
          aria-checked={value === option.id}
          className={value === option.id ? 'on' : ''}
          title={option.hint}
          disabled={disabled}
          onClick={() => onChange(option.id)}
        >
          {option.title}
        </button>
      ))}
    </div>
  );
}

export function Spinner() {
  return <span className="spinner" role="status" aria-label="Working" />;
}
