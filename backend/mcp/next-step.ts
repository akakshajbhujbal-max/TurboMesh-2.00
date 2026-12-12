/**
 * Works out the single next action for an agent, so a model that plans poorly (or one that should
 * not spend tokens planning) can simply do what it is told and ask again.
 */
import type { ProjectDetail, ProjectKind, Task, TaskArea } from '../../shared/types';
import { attachedModelNote, LENGTH_GUIDE, scopeBrief } from '../agents/scope';

export interface NextStep {
  state: 'needs_specification' | 'needs_plan' | 'work' | 'stuck' | 'review';
  progress: string;
  instruction: string;
  task?: Pick<Task, 'id' | 'title' | 'area' | 'milestone' | 'description' | 'status'> & { lastNotes: string[] };
  skills: string[];
  tools: string[];
  example?: unknown;
}

const TOOLS: Record<ProjectKind, Partial<Record<TaskArea, string[]>>> = {
  game3d: {
    modeling: ['blender_import_model', 'blender_execute', 'blender_render_views', 'blender_enhance', 'blender_validate_asset', 'blender_export_asset', 'unreal_import_asset'],
    animation: ['blender_execute', 'blender_render_views', 'blender_export_asset'],
    environment: ['unreal_call', 'unreal_import_asset', 'unreal_screenshot'],
    gameplay: ['unreal_create_player', 'unreal_call', 'unreal_play_test', 'unreal_screenshot'],
    interface: ['unreal_call', 'unreal_screenshot'],
    testing: ['unreal_play_test', 'unreal_screenshot'],
    packaging: ['unreal_package', 'unreal_package_status', 'unreal_check_build'],
    story: ['project_write_file'],
  },
  game2d: {
    modeling: ['sprite_save'],
    gameplay: ['web_write_file', 'web_check', 'web_screenshot'],
    interface: ['web_write_file', 'web_screenshot'],
    environment: ['web_write_file', 'sprite_save', 'web_screenshot'],
    testing: ['web_check', 'web_screenshot'],
    story: ['project_write_file'],
  },
  model3d: {
    modeling: ['blender_import_model', 'blender_build_template', 'blender_execute', 'blender_render_views', 'blender_enhance', 'blender_validate_asset', 'blender_export_asset'],
    animation: ['blender_execute', 'blender_render_views', 'blender_export_asset'],
  },
  model2d: { modeling: ['sprite_save'], interface: ['sprite_save'] },
};

function skillsFor(kind: ProjectKind, area: TaskArea): string[] {
  if (kind === 'game2d') return area === 'modeling' ? ['sprite-art'] : ['web-game-2d', 'long-games'];
  if (kind === 'model2d') return ['sprite-art'];
  const list: string[] = [];
  if (area === 'modeling') list.push('realism', 'high-detail-modeling', '3d-modeling');
  if (area === 'animation') list.push('rigging-and-animation');
  if (area === 'environment') list.push('realism', 'environment-art', 'high-detail-modeling');
  if (['gameplay', 'interface', 'testing', 'packaging'].includes(area)) list.push('unreal-development');
  return list;
}

const SPEC_EXAMPLE = {
  title: 'Lantern Isle',
  summary: 'One sentence on what the game is.',
  genre: 'Exploration',
  perspective: 'Third person',
  coreLoop: 'Explore, collect, return',
  objective: 'Light the beacon',
  characters: ['Keeper'],
  environments: ['Island'],
  props: ['Lantern', 'Beacon'],
  mechanics: ['Walk', 'Collect', 'Interact'],
  audio: [],
  interface: ['Objective text'],
  story: 'Two or three sentences.',
  outOfScope: [],
};

function planHint(project: ProjectDetail): string {
  const common = 'Each task needs a `description` that says what to produce and how you will check it. `dependsOn` lists task keys.';
  switch (project.kind) {
    case 'model3d':
      return `One modeling task per model, then a final task that renders every model together and fixes faults. ${common}`;
    case 'model2d':
      return `One modeling task per image or sprite sheet. ${common}`;
    case 'game2d':
      return `Order: playable core (player, movement, objective) first, then levels or content, then art, then polish and testing. ${LENGTH_GUIDE[project.length].plan} ${common}`;
    default:
      return `Order: Unreal start and player first, then the art the first area needs, the area, gameplay, then more areas, polish, packaging. ${LENGTH_GUIDE[project.length].plan} ${common}`;
  }
}

export function nextStep(project: ProjectDetail): NextStep {
  const { tasks } = project;
  const done = tasks.filter((t) => t.status === 'done').length;
  const progress = `${done} of ${tasks.length} tasks done`;
  if (!project.spec) {
    return {
      state: 'needs_specification',
      progress,
      skills: [],
      tools: ['project_set_specification', 'project_ask_user'],
      instruction:
        'Write the specification now with project_set_specification, from the brief and any reference files (use project_read_file on them). Fill every field; lists may be short. ' +
        'If one thing in the brief is genuinely open and would change what you build (how big the world is, the art style, the difficulty, which of two readings is meant), ask the person with project_ask_user first: one question, with 2 to 4 options. Decide everything else yourself. ' +
        `${scopeBrief(project)} ${attachedModelNote(project)}`.trim(),
      example: SPEC_EXAMPLE,
    };
  }
  if (!tasks.length) {
    return {
      state: 'needs_plan',
      progress,
      skills: ['long-games'].filter(() => project.length === 'long' || project.length === 'epic'),
      tools: ['project_create_tasks'],
      instruction: `Write the plan now with project_create_tasks (up to 100 tasks per call). ${planHint(project)} ${attachedModelNote(project)}`.trim(),
      example: {
        tasks: [
          { key: 'start', title: 'Set up and playable base', area: 'gameplay', milestone: 'Chapter 1', description: 'What to make, and how it is checked.', dependsOn: [] },
          { key: 'art', title: 'Model the first prop', area: 'modeling', milestone: 'Chapter 1', description: 'What to make, and how it is checked.', dependsOn: ['start'] },
        ],
      },
    };
  }
  const doneIds = new Set(tasks.filter((t) => t.status === 'done').map((t) => t.id));
  const active = tasks.find((t) => t.status === 'in_progress');
  const ready = tasks.find((t) => t.status === 'pending' && t.dependsOn.every((d) => doneIds.has(d)));
  const chosen = active ?? ready;
  if (chosen) {
    const area = chosen.area;
    // Anything the person will look at closely has to survive the realism rounds before it is done.
    const visual = ['modeling', 'environment', 'animation'].includes(area) && project.kind !== 'game2d' && project.kind !== 'model2d';
    return {
      state: 'work',
      progress,
      task: {
        id: chosen.id,
        title: chosen.title,
        area,
        milestone: chosen.milestone,
        description: chosen.description,
        status: chosen.status,
        lastNotes: chosen.notes.slice(-2).map((n) => n.text.slice(0, 300)),
      },
      skills: skillsFor(project.kind, area),
      tools: [...(TOOLS[project.kind][area] ?? []), 'project_ask_user'],
      instruction:
        `Do this task now. 1) project_update_task {taskId, status:"in_progress"}${active ? ' (already set)' : ''}. ` +
        '2) Read the listed skills once with studio_read_skill if you have not in this conversation. ' +
        '3) Make the work, using as few tool calls as you can: put a whole step in one script. ' +
        (visual
          ? '4) Run the three-round realism check from the `realism` skill: render with engine "cycles", lighting "studio" and size 768, write out every fault you can see, fix them, and render again. ' +
            'Do this at least three times, and keep going while anything still looks unreal. Judge honestly: a bare primitive, a flat sheet, flat colour or a missing bevel is a fault. ' +
            '5) project_review_asset with your answers to the four verdict questions in the skill. ' +
            '6) project_update_task {taskId, status:"done", note:"what you made, the faults you fixed and how many rounds you ran", artifacts:[...]}. ' +
            '7) Call project_next again.'
          : '4) Check the result by looking at it (render, screenshot or play test), not by assuming. Fix faults. ' +
            '5) project_update_task {taskId, status:"done", note:"what you made and how you checked it", artifacts:[...]}. ' +
            '6) Call project_next again.') +
        ' If a decision here is really the person\'s to make (how big, how hard, which style, which reading of the brief), call project_ask_user once before you build on a guess.' +
        (attachedModelNote(project) && ['modeling', 'animation', 'gameplay', 'environment'].includes(area) ? ` Reminder: ${attachedModelNote(project)}` : ''),
    };
  }
  const open = tasks.filter((t) => t.status === 'pending' || t.status === 'in_progress');
  if (open.length) {
    return {
      state: 'stuck',
      progress,
      skills: [],
      tools: ['project_update_task', 'project_create_tasks'],
      instruction:
        'Every open task waits on a blocked or failed task. Try to unblock the blocking task. If it truly cannot be done, say why in project_log and end your turn.',
    };
  }
  return {
    state: 'review',
    progress,
    skills: [],
    tools: ['project_log'],
    instruction:
      'Every task is done. Check the whole result once against the brief (open it, look at it). If something the user asked for is missing or broken, add tasks with project_create_tasks and do them. ' +
      'Otherwise reply with a short summary of what was made, what to do next and any limits, and stop.',
  };
}


