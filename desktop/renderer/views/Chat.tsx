import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Environment, ProjectDetail, Settings, StampedAgentEvent } from '../../../shared/types';
import { call, label, useLoad, useStudioEvents } from '../api';
import { AgentPicker } from '../AgentPicker';
import { modelLabel } from '../../../shared/models';
import { buildChat, liveStatus, workSummary, type ChatItem, type Step } from '../chat-model';
import { KINDS } from '../kinds';
import { AgentNote, Gem, Icon, Spinner } from '../ui';

/** Code blocks, inline code and bold: enough for an agent's short messages. */
function Text({ value }: { value: string }) {
  const blocks = value.split(/```[a-z]*\n?/i);
  return (
    <>
      {blocks.map((block, index) =>
        index % 2 === 1 ? (
          <pre key={index}>{block.replace(/\n$/, '')}</pre>
        ) : (
          <Fragment key={index}>{paragraphs(block)}</Fragment>
        ),
      )}
    </>
  );
}

/** Paragraphs, bullet and numbered lists, and short headings. */
function paragraphs(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const items = list.items.map((item, i) => <li key={i}>{inline(item)}</li>);
    out.push(list.ordered ? <ol key={out.length}>{items}</ol> : <ul key={out.length}>{items}</ul>);
    list = null;
  };
  for (const line of text.split('\n')) {
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line), number = /^\s*\d+[.)]\s+(.*)$/.exec(line), heading = /^#{1,4}\s+(.*)$/.exec(line);
    if (bullet || number) {
      const ordered = Boolean(number);
      if (list && list.ordered !== ordered) flush();
      list = list ?? { ordered, items: [] };
      list.items.push((bullet ?? number)![1]!);
    } else {
      flush();
      if (heading) out.push(<h4 key={out.length}>{inline(heading[1]!)}</h4>);
      else if (line.trim()) out.push(<p key={out.length}>{inline(line)}</p>);
    }
  }
  flush();
  return out;
}

function inline(text: string): ReactNode[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((part, index) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={index}>{part.slice(1, -1)}</code>;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={index}>{part.slice(2, -2)}</strong>;
    return part;
  });
}

function StepRow({ step }: { step: Step }) {
  return (
    <details className={`step ${step.status}`} open={step.status === 'failed'}>
      <summary>
        <span className={`mark ${step.status}`} />
        <span>{step.title}</span>
        <code className="tool">{step.tool}</code>
      </summary>
      {step.input && <pre>{step.input}</pre>}
      {step.output && <pre>{step.output}</pre>}
    </details>
  );
}

function Work({ item, status }: { item: Extract<ChatItem, { type: 'work' }>; status: string }) {
  const failed = item.steps.some((s) => s.status === 'failed');
  return (
    <details className={`work ${item.live ? 'live' : ''}`}>
      <summary>
        {item.live ? <Spinner /> : <span className="mark" style={{ color: failed ? 'var(--amber)' : 'var(--good)' }}>{failed ? '!' : '✓'}</span>}
        <span>{item.live ? `${status}…` : workSummary(item)}</span>
        {item.live && item.steps.length > 0 && <span className="muted small">{workSummary(item)}</span>}
        <span className="chev">
          <Icon name="chevron" />
        </span>
      </summary>
      <div className="work-steps">
        {item.steps.map((step) => (
          <StepRow key={step.id} step={step} />
        ))}
        {item.notes.map((note, index) => (
          <pre key={index}>{note}</pre>
        ))}
        {!item.steps.length && !item.notes.length && <p className="muted small">Nothing to show yet.</p>}
      </div>
    </details>
  );
}

/** A question the agent is waiting on. The agent cannot continue until this is answered. */
function Question({
  item,
  live,
  onAnswer,
}: {
  item: Extract<ChatItem, { type: 'question' }>;
  /** False once the run has ended: the agent is no longer listening. */
  live: boolean;
  onAnswer: (id: string, text: string) => Promise<void>;
}) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async (text: string) => {
    if (!text.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onAnswer(item.id, text.trim());
      setTyped('');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const open = !item.answered && live;
  return (
    <div className={`ask ${open ? 'open' : 'closed'}`}>
      <div className="ask-head">
        <Icon name="sparkle" />
        <strong>{open ? 'The agent needs your answer' : 'The agent asked'}</strong>
      </div>
      <Text value={item.text} />
      {open ? (
        <>
          {item.options.length > 0 && (
            <div className="chip-row">
              {item.options.map((option) => (
                <button key={option} type="button" className="chip" disabled={busy} onClick={() => void send(option)}>
                  {option}
                </button>
              ))}
            </div>
          )}
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input
              value={typed}
              aria-label="Your answer"
              maxLength={4000}
              placeholder="Or type your own answer…"
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void send(typed)}
            />
            <button type="button" className="button button-primary" disabled={busy || !typed.trim()} onClick={() => void send(typed)}>
              {busy ? <Spinner /> : 'Answer'}
            </button>
          </div>
          <p className="muted small">It waits up to 30 minutes, then decides for itself and says what it assumed.</p>
          {error && (
            <p className="level-warning small" role="alert">
              {error}
            </p>
          )}
        </>
      ) : (
        <p className="ask-answer">{item.answer || 'Not answered.'}</p>
      )}
    </div>
  );
}

function Message({
  item,
  status,
  live,
  onAnswer,
}: {
  item: ChatItem;
  status: string;
  live: boolean;
  onAnswer: (id: string, text: string) => Promise<void>;
}) {
  switch (item.type) {
    case 'question':
      return <Question item={item} live={live} onAnswer={onAnswer} />;
    case 'user':
      return <div className="msg-user">{item.text}</div>;
    case 'assistant':
      return (
        <div className="msg-assistant">
          <div className="avatar">
            <Gem />
          </div>
          <div className="body">
            <Text value={item.text} />
          </div>
          <button type="button" className="copy" title="Copy this message" aria-label="Copy this message" onClick={() => void navigator.clipboard?.writeText(item.text)}>
            <Icon name="copy" />
          </button>
        </div>
      );
    case 'work':
      return <Work item={item} status={status} />;
    case 'system':
      return <div className="sys">{item.text}</div>;
    case 'error':
      return <div className="err-line">{item.text}</div>;
    case 'result':
      return item.usage || !item.ok ? <div className="result-line">{item.ok ? item.usage : `The agent reported a failure. ${item.usage}`}</div> : null;
  }
}

const mergeUnique = (history: StampedAgentEvent[], live: StampedAgentEvent[]) => {
  const seen = new Set(history.map((e) => JSON.stringify(e)));
  return [...history, ...live.filter((e) => !seen.has(JSON.stringify(e)))];
};

export function Chat({
  project,
  settings,
  environment,
  onChanged,
  onSettings,
}: {
  project: ProjectDetail;
  settings: Settings;
  environment: Environment | null;
  onChanged: () => void;
  /** Reloads the saved settings after the agent or model is changed here. */
  onSettings: () => void;
}) {
  const projectId = project.id;
  const runs = useLoad(() => call('runs:list', projectId), `runs-${projectId}`);
  const [byRun, setByRun] = useState<Record<string, StampedAgentEvent[]>>({});
  const agentId = settings.activeAgent;
  const model = settings.agents[agentId].model;
  const [message, setMessage] = useState('');
  const [untilDone, setUntilDone] = useState(true);
  const [panel, setPanel] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [away, setAway] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const running = runs.data?.find((r) => r.status === 'running');
  const history = useMemo(() => [...(runs.data ?? [])].reverse().slice(-8), [runs.data]);

  // Load the events of recent runs once each; live events keep them current.
  const ids = history.map((r) => r.id).join(',');
  useEffect(() => {
    let cancelled = false;
    for (const run of history) {
      call('runs:events', projectId, run.id).then(
        (events) => !cancelled && setByRun((prev) => ({ ...prev, [run.id]: mergeUnique(events, prev[run.id] ?? []) })),
        (failure: Error) => !cancelled && setError(failure.message),
      );
    }
    return () => {
      cancelled = true;
    };
    // The history array changes identity on every reload; its ids are what matter.
  }, [projectId, ids]);

  useStudioEvents((event) => {
    if (event.type === 'unreal-changed' || event.type === 'player-changed' || event.projectId !== projectId) return;
    if (event.type === 'run-event') setByRun((prev) => ({ ...prev, [event.runId]: [...(prev[event.runId] ?? []), event.event].slice(-2000) }));
    else if (event.type === 'runs-changed') runs.reload();
    else if (event.type === 'project-changed') onChanged();
  });

  const agentName = (id: string) => environment?.agents.find((a) => a.id === id)?.name ?? label(id);
  const items = useMemo(
    () =>
      buildChat(
        history.map((r) => ({
          id: r.id,
          status: r.status,
          events: byRun[r.id] ?? [],
          agent: `${agentName(r.agentId)} · ${modelLabel(r.agentId, r.model ?? '')}`,
        })),
      ),
    // agentName comes from the environment, which is reloaded as a whole when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [history, byRun, environment],
  );
  const status = liveStatus(items);
  const tail = items.at(-1);
  const showThinking = Boolean(running) && !(tail?.type === 'work' && tail.live);

  useEffect(() => {
    const element = scroller.current;
    if (element && stick.current) element.scrollTop = element.scrollHeight;
  }, [items, showThinking]);

  const agent = environment?.agents.find((a) => a.id === agentId);
  const canResume = Boolean(project.sessions[agentId]);
  const tasks = project.tasks;
  const done = tasks.filter((t) => t.status === 'done').length;
  const started = Boolean(runs.data?.length);

  const send = async (text: string) => {
    setBusy(true);
    setError('');
    try {
      if (running) await call('runs:stop', running.id);
      await call('runs:start', { projectId, agentId, message: text, resume: canResume, untilDone, model });
      setMessage('');
      stick.current = true;
      runs.reload();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const answer = async (id: string, text: string) => {
    const accepted = await call('questions:answer', id, text);
    if (!accepted) throw new Error('That question is no longer waiting for an answer.');
  };

  const milestones = useMemo(() => {
    const groups = new Map<string, typeof tasks>();
    for (const task of tasks) groups.set(task.milestone ?? '', [...(groups.get(task.milestone ?? '') ?? []), task]);
    return [...groups.entries()];
  }, [tasks]);

  return (
    <div className={`chat ${panel ? 'with-panel' : ''}`}>
      <div className="chat-main">
        <div
          className="chat-scroll"
          ref={scroller}
          aria-live="polite"
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
            setAway(!stick.current);
          }}
        >
          <div className="chat-col">
            {!items.some((i) => i.type === 'user') && <div className="msg-user">{project.prompt}</div>}
            {!started && (
              <div className="chat-empty">
                <Gem />
                <strong>Nothing has been built yet</strong>
                <span>Press Start and your agent begins. You can type changes at any time.</span>
                <button type="button" className="button button-primary" disabled={!agent?.found || busy} onClick={() => void send('')}>
                  <Icon name="play" /> Start with {agent?.name ?? 'the agent'}
                </button>
              </div>
            )}
            {items.map((item) => (
              <Message key={item.key} item={item} status={status} live={Boolean(running)} onAnswer={answer} />
            ))}
            {showThinking && (
              <div className="live-line">
                <Spinner /> {status}…
              </div>
            )}
          </div>
        </div>
        {away && (
          <button type="button" className="jump" onClick={() => { stick.current = true; scroller.current?.scrollTo({ top: scroller.current.scrollHeight }); setAway(false); }}>
            <Icon name="down" /> Latest
          </button>
        )}
        <div className="composer">
          {!running && started && agent?.found && (
            <div className="suggest" aria-label="Suggestions">
              {(project.kind === 'model3d' || project.kind === 'model2d'
                ? ['Make it more detailed', 'Make another variation', 'What would you improve?']
                : ['Make the game longer', 'Polish the look and feel', 'What is still missing?']
              ).map((text) => (
                <button key={text} type="button" className="chip" onClick={() => void send(text)}>
                  {text}
                </button>
              ))}
            </div>
          )}
          {error && (
            <div className="note note-error" role="alert" style={{ maxWidth: 780, margin: '0 auto 10px' }}>
              {error}
            </div>
          )}
          <div style={{ maxWidth: 780, margin: '0 auto' }}>
            <AgentNote agent={agent?.signInHelp ? agent : undefined} />
          </div>
          {project.references.length > 0 && (
            <div className="chip-row" style={{ maxWidth: 780, margin: '0 auto 8px' }} aria-label="Attached files">
              {project.references.slice(0, 12).map((file) => (
                <span key={file.path} className="pill" title={file.path}>
                  {/\.(glb|gltf|fbx|obj|stl|ply|blend)$/i.test(file.name) ? '3D ' : ''}
                  {file.name}
                </span>
              ))}
            </div>
          )}
          <div className="compose">
            <textarea
              rows={1}
              value={message}
              maxLength={20000}
              aria-label="Message to the agent"
              placeholder={running ? 'Type a change. Sending stops the current work and applies it…' : started ? 'Ask for a change, or tell it what to do next…' : 'Add anything the agent should know before it starts…'}
              onChange={(e) => {
                setMessage(e.target.value);
                e.target.style.height = 'auto';
                e.target.style.height = `${Math.min(220, e.target.scrollHeight)}px`;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && message.trim() && agent?.found && !busy) {
                  e.preventDefault();
                  void send(message);
                }
              }}
            />
            <div className="compose-bar">
              <button
                type="button"
                className="button button-quiet"
                title="Attach images, documents or your own 3D models (.glb, .gltf, .fbx, .obj) to this project"
                onClick={async () => {
                  await call('projects:addReferences', projectId);
                  onChanged();
                }}
              >
                <Icon name="attach" />
              </button>
              <AgentPicker
                environment={environment}
                settings={settings}
                agentId={agentId}
                model={model}
                disabled={Boolean(running)}
                onChange={onSettings}
              />
              <label className="pill" title="After each pass, start the next one by itself until the plan is finished">
                <input type="checkbox" checked={untilDone} disabled={Boolean(running)} onChange={(e) => setUntilDone(e.target.checked)} style={{ margin: 0 }} />
                Keep going
              </label>
              <span className="grow" />
              {tasks.length > 0 && (
                <button type="button" className="button button-quiet" onClick={() => setPanel(!panel)} aria-pressed={panel} title="Show or hide the plan">
                  <Icon name="panel" /> {done}/{tasks.length}
                </button>
              )}
              {running && !message.trim() ? (
                <button type="button" className="send stop" aria-label="Stop" title="Stop the agent" onClick={() => void call('runs:stop', running.id).then(() => runs.reload())}>
                  <Icon name="stop" />
                </button>
              ) : (
                <button type="button" className="send" aria-label={running ? 'Stop and send' : 'Send'} disabled={!message.trim() || !agent?.found || busy} onClick={() => void send(message)}>
                  {busy ? <Spinner /> : <Icon name="send" />}
                </button>
              )}
            </div>
          </div>
          <p className="composer-note">
            {KINDS[project.kind].title} · Runs use your own plan or API credit with {agent?.name ?? 'your agent'} ({modelLabel(agentId, model)}). Expand “steps” to see every call.
          </p>
        </div>
      </div>
      {panel && tasks.length > 0 && (
        <aside className="side-panel" aria-label="Plan">
          <h2>Plan · {done} of {tasks.length}</h2>
          <div className="meter" aria-hidden="true">
            <span style={{ width: `${(done / tasks.length) * 100}%` }} />
          </div>
          {milestones.map(([name, group]) => (
            <div key={name}>
              {name && <div className="milestone">{name}</div>}
              {group.map((task) => (
                <div key={task.id} className="task-row">
                  <span className={`state ${task.status}`} aria-label={label(task.status)} />
                  <span>
                    {task.title}
                    <small>{label(task.area)}</small>
                  </span>
                </div>
              ))}
            </div>
          ))}
        </aside>
      )}
    </div>
  );
}

