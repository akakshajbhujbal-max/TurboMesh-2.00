/** Turns an agent run's raw events into the conversation shown in the chat. Pure, so it is tested. */
import type { RunStatus, StampedAgentEvent } from '../../shared/types';

export interface Step {
  id: string;
  /** The tool's own name, without the studio prefix. */
  tool: string;
  title: string;
  status: 'running' | 'done' | 'failed';
  input: string;
  output: string;
  at: string;
}

export type ChatItem =
  | { type: 'user'; key: string; at: string; text: string }
  | { type: 'assistant'; key: string; at: string; text: string }
  | { type: 'work'; key: string; at: string; steps: Step[]; notes: string[]; live: boolean }
  | { type: 'system'; key: string; at: string; text: string }
  | { type: 'error'; key: string; at: string; text: string }
  | { type: 'result'; key: string; at: string; ok: boolean; usage: string }
  /** A question from the agent. `answered` stays false while it is waiting for the person. */
  | { type: 'question'; key: string; at: string; id: string; text: string; options: string[]; answered: boolean; answer: string };

export interface RunEvents {
  id: string;
  status: RunStatus;
  events: StampedAgentEvent[];
  /** Who actually ran this pass, for example "Claude Code · opus". Shown when it changes. */
  agent?: string;
}

export const toolName = (raw: string) => raw.replace(/^mcp__gamegem__|^gamegem[._:\s-]+/i, '').trim();

const TITLES: Record<string, string> = {
  project_get: 'Reading the project',
  project_next: 'Deciding the next step',
  project_set_specification: 'Writing the design',
  project_create_tasks: 'Planning the work',
  project_review_asset: 'Reviewing the result',
  project_log: 'Leaving a note',
  project_ask_user: 'Asking you a question',
  project_read_file: 'Reading a file',
  project_write_file: 'Writing a document',
  studio_list_skills: 'Checking the skills',
  studio_read_skill: 'Reading a skill',
  blender_scene: 'Checking the scene',
  blender_inspect: 'Inspecting objects',
  blender_inspect_data: 'Inspecting the scene data',
  blender_render_views: 'Rendering views',
  blender_checkpoint: 'Saving a checkpoint',
  blender_list_checkpoints: 'Listing checkpoints',
  blender_restore_checkpoint: 'Restoring a checkpoint',
  blender_uv_unwrap: 'Unwrapping UVs',
  blender_generate_lods: 'Making levels of detail',
  blender_bake_textures: 'Baking textures',
  blender_validate_asset: 'Checking the model',
  blender_export_asset: 'Exporting the model',
  blender_templates: 'Looking at the recipes',
  blender_build_template: 'Building from a recipe',
  blender_enhance: 'Adding geometric detail',
  unreal_start: 'Starting Unreal Engine',
  unreal_status: 'Checking Unreal',
  unreal_stop: 'Closing Unreal',
  unreal_toolsets: 'Looking at Unreal’s tools',
  unreal_describe_toolset: 'Reading about an Unreal tool',
  unreal_call: 'Working in Unreal',
  unreal_import_asset: 'Importing into Unreal',
  unreal_create_player: 'Creating the player',
  unreal_screenshot: 'Taking a screenshot',
  unreal_play_test: 'Play-testing',
  unreal_package: 'Packaging the game',
  unreal_package_status: 'Checking the package',
  unreal_check_build: 'Testing the build',
  web_write_file: 'Writing game code',
  web_read_file: 'Reading game code',
  web_list_files: 'Listing the game files',
  web_check: 'Checking the game',
  web_screenshot: 'Playing the game',
  sprite_save: 'Saving artwork',
};

function parse(input: string): Record<string, unknown> {
  try {
    const value = JSON.parse(input) as unknown;
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** A short, human description of a tool call. */
export function toolTitle(raw: string, input: string): string {
  const tool = toolName(raw);
  const args = parse(input);
  if (tool === 'blender_execute') {
    return typeof args.label === 'string' && args.label ? args.label : 'Running a Blender script';
  }
  if (tool === 'project_update_task') {
    return args.status === 'done' ? 'Finishing a task' : args.status === 'in_progress' ? 'Starting a task' : args.status === 'blocked' ? 'Marking a task blocked' : 'Updating a task';
  }
  if (tool === 'web_write_file' && typeof args.path === 'string') return `Writing ${args.path}`;
  if (tool === 'sprite_save' && typeof args.name === 'string') return `Saving artwork: ${args.name}`;
  if (tool === 'blender_build_template' && typeof args.template === 'string') return `Building a ${args.template}`;
  if (tool === 'blender_enhance' && typeof args.object_name === 'string') return `Adding detail to ${args.object_name}`;
  if (tool === 'blender_export_asset' && typeof args.name === 'string') return `Exporting ${args.name}`;
  return TITLES[tool] ?? tool.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

export function buildChat(runs: RunEvents[]): ChatItem[] {
  const items: ChatItem[] = [];
  let work: Extract<ChatItem, { type: 'work' }> | null = null;
  const steps = new Map<string, Step>();
  const asked = new Map<string, Extract<ChatItem, { type: 'question' }>>();
  const push = (item: ChatItem) => {
    work = null;
    items.push(item);
  };
  const ensureWork = (at: string) => {
    if (!work) {
      work = { type: 'work', key: `w${items.length}-${at}`, at, steps: [], notes: [], live: false };
      items.push(work);
    }
    return work;
  };

  let shownAgent = '';
  runs.forEach((run, runIndex) => {
    const last = runIndex === runs.length - 1;
    // Say which agent and model ran, so the chat never disagrees with what was actually used.
    if (run.agent && run.agent !== shownAgent) {
      shownAgent = run.agent;
      push({ type: 'system', key: `${run.id}-agent`, at: run.events[0]?.at ?? '', text: run.agent });
    }
    run.events.forEach((event, index) => {
      const key = `${run.id}-${index}`;
      switch (event.kind) {
        case 'user':
          push({ type: 'user', key, at: event.at, text: event.text });
          break;
        case 'message':
          push({ type: 'assistant', key, at: event.at, text: event.text });
          break;
        case 'tool_start': {
          const step: Step = {
            id: event.callId,
            tool: toolName(event.name),
            title: toolTitle(event.name, event.input),
            status: 'running',
            input: event.input,
            output: '',
            at: event.at,
          };
          steps.set(`${run.id}:${event.callId}`, step);
          ensureWork(event.at).steps.push(step);
          break;
        }
        case 'tool_end': {
          let step = steps.get(`${run.id}:${event.callId}`);
          if (!step) {
            step = { id: event.callId, tool: toolName(event.name), title: toolTitle(event.name, ''), status: 'done', input: '', output: '', at: event.at };
            steps.set(`${run.id}:${event.callId}`, step);
            ensureWork(event.at).steps.push(step);
          }
          step.status = event.isError ? 'failed' : 'done';
          step.output = event.output;
          break;
        }
        case 'reasoning':
          ensureWork(event.at).notes.push(event.text);
          break;
        case 'notice':
          if (/^Next pass started by the studio/.test(event.text)) push({ type: 'system', key, at: event.at, text: 'Continuing automatically' });
          else ensureWork(event.at).notes.push(event.text);
          break;
        case 'question': {
          const item: Extract<ChatItem, { type: 'question' }> = {
            type: 'question',
            key,
            at: event.at,
            id: event.id,
            text: event.text,
            options: event.options,
            answered: false,
            answer: '',
          };
          asked.set(event.id, item);
          push(item);
          break;
        }
        case 'answer': {
          const item = asked.get(event.id);
          if (item) {
            item.answered = true;
            item.answer = event.answered ? event.text : 'No answer — the agent decided for itself.';
          }
          break;
        }
        case 'error':
          push({ type: 'error', key, at: event.at, text: event.message });
          break;
        case 'result':
          push({ type: 'result', key, at: event.at, ok: event.ok, usage: event.usage });
          break;
        case 'prompt':
        case 'session':
          break;
      }
    });
    // A run still going has an open work block; a finished one never does.
    if (last && run.status === 'running') {
      const tail = items.at(-1);
      if (tail?.type === 'work') tail.live = true;
    }
  });
  return items;
}

/** What to show next to the spinner while the agent works. */
export function liveStatus(items: ChatItem[]): string {
  const tail = items.at(-1);
  if (tail?.type === 'question' && !tail.answered) return 'Waiting for your answer';
  if (tail?.type === 'work') {
    const running = [...tail.steps].reverse().find((s) => s.status === 'running');
    if (running) return running.title;
    const lastStep = tail.steps.at(-1);
    if (lastStep) return 'Thinking about the result';
  }
  return 'Thinking';
}

export function workSummary(item: Extract<ChatItem, { type: 'work' }>): string {
  const count = item.steps.length;
  const failed = item.steps.filter((s) => s.status === 'failed').length;
  const start = new Date(item.at).getTime();
  const lastAt = item.steps.length ? Math.max(...item.steps.map((s) => new Date(s.at).getTime())) : start;
  const seconds = Math.max(0, Math.round((lastAt - start) / 1000));
  const duration = seconds >= 90 ? `${Math.round(seconds / 60)} min` : seconds >= 5 ? `${seconds} s` : '';
  return [`${count} step${count === 1 ? '' : 's'}`, failed ? `${failed} failed` : '', duration].filter(Boolean).join(' · ');
}
