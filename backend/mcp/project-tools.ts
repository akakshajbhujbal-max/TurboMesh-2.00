/** Shared project state: agents read and write it through these tools. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { TASK_AREAS } from '../../shared/types';
import { resolveInside } from '../files';
import type { Library } from '../library';
import { dependenciesMet, type ProjectStore } from '../projects';
import type { QuestionDesk } from '../questions';
import { nextStep } from './next-step';
import { defineTool, json, type StudioTool } from './tool';

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
const TEXT_TYPES = new Set(['.txt', '.md', '.json', '.csv']);
const MODEL_TYPES = new Set(['.glb', '.gltf', '.fbx', '.obj', '.stl', '.ply', '.blend']);

/** What an attached file is, so an agent knows which tool opens it. */
export function referenceType(file: string): 'model' | 'image' | 'text' | 'other' {
  const extension = path.extname(file).toLowerCase();
  if (MODEL_TYPES.has(extension)) return 'model';
  if (IMAGE_TYPES[extension] || extension === '.svg') return 'image';
  return TEXT_TYPES.has(extension) ? 'text' : 'other';
}

const text = z.string().min(1).max(4000);
const list = z.array(z.string().min(1).max(1000)).max(200);

export function projectTools(projects: ProjectStore, library: Library, questions?: QuestionDesk): StudioTool[] {
  return [
    defineTool({
      name: 'project_get',
      group: 'project',
      readOnly: true,
      description:
        'Read the project: brief, type, length and quality targets, a short specification, a compact task list (status and readiness), assets and reference files. ' +
        'Compact by default, which keeps long plans cheap. Use view "full" for every note and the full specification, or `task` for one task in full.',
      input: {
        view: z.enum(['summary', 'full']).optional(),
        task: z.string().max(80).optional().describe('A task id: returns that task with all its notes.'),
      },
      async handler(args, context) {
        const project = await projects.get(context.projectId);
        const withReady = project.tasks.map((t) => ({ ...t, ready: t.status === 'pending' && dependenciesMet(t, project.tasks) }));
        const base = {
          name: project.name,
          directory: project.directory,
          brief: project.prompt,
          kind: project.kind,
          length: project.length,
          quality: project.quality,
          references: project.references.map((r) => ({
            ...r,
            type: referenceType(r.name),
            ...(referenceType(r.name) === 'model' && { use: 'blender_import_model' }),
            ...(referenceType(r.name) === 'image' && { use: 'project_read_file to look at it' }),
          })),
        };
        if (args.task) {
          const found = withReady.find((t) => t.id === args.task);
          if (!found) throw new Error(`Unknown task: ${args.task}. Call project_get without arguments to list tasks.`);
          return json({ ...base, task: found });
        }
        if (args.view === 'full') {
          return json({ ...base, specification: project.spec, tasks: withReady, assets: project.assets });
        }
        const spec = project.spec;
        return json({
          ...base,
          specification: spec && {
            title: spec.title,
            summary: spec.summary,
            genre: spec.genre,
            perspective: spec.perspective,
            coreLoop: spec.coreLoop,
            objective: spec.objective,
            outOfScope: spec.outOfScope,
            note: 'Lists (characters, environments, props, mechanics, story) are in project_get {view:"full"}.',
          },
          tasks: withReady.map((t) => ({
            id: t.id,
            title: t.title,
            area: t.area,
            ...(t.milestone && { milestone: t.milestone }),
            status: t.status,
            ready: t.ready,
            dependsOn: t.dependsOn,
            // Only work in flight needs its latest note repeated.
            ...((t.status === 'in_progress' || t.status === 'blocked' || t.status === 'failed') && t.notes.length
              ? { lastNote: t.notes.at(-1)!.text.slice(0, 300) }
              : {}),
          })),
          assets: project.assets.map((a) => ({
            id: a.id,
            name: a.name,
            category: a.category,
            checks: a.technical ? (a.technical.passed ? 'passed' : 'failed') : 'none',
            triangles: a.technical?.stats.triangles,
            review: a.visual.status,
          })),
        });
      },
    }),
    defineTool({
      name: 'project_next',
      group: 'project',
      readOnly: true,
      description:
        'Ask what to do next. Returns the one next step with the exact tools, skills and an example. Call it at the start, after finishing every task, and whenever you are unsure. It replaces planning in your head.',
      input: {},
      async handler(_args, context) {
        return json(nextStep(await projects.get(context.projectId)));
      },
    }),
    defineTool({
      name: 'project_set_specification',
      group: 'project',
      description: 'Save the structured game specification. Replaces the previous one.',
      input: {
        title: text,
        summary: text,
        genre: text,
        perspective: text,
        coreLoop: text,
        objective: text,
        characters: list,
        environments: list,
        props: list,
        mechanics: list,
        audio: list,
        interface: list,
        story: z.string().max(20000),
        outOfScope: list.describe('Requested things that this version will not include, stated honestly.'),
      },
      async handler(args, context) {
        return json(await projects.setSpec(context.projectId, args, context.actor));
      },
    }),
    defineTool({
      name: 'project_create_tasks',
      group: 'project',
      description: 'Add production tasks. dependsOn may contain keys from this call or existing task ids. Loops are rejected.',
      input: {
        tasks: z
          .array(
            z.object({
              key: z.string().min(1).max(60),
              title: z.string().min(1).max(160),
              area: z.enum(TASK_AREAS),
              milestone: z.string().max(80).optional().describe('Chapter or level this belongs to. Use it for long games.'),
              description: text.describe('What to produce and the checks that prove it is finished.'),
              dependsOn: z.array(z.string().max(80)).max(50),
            }),
          )
          .min(1)
          .max(100),
      },
      async handler(args, context) {
        return json(await projects.createTasks(context.projectId, args.tasks, context.actor));
      },
    }),
    defineTool({
      name: 'project_update_task',
      group: 'project',
      description: 'Change a task status, add a note, or attach produced files. "done" requires a note and finished dependencies.',
      input: {
        taskId: z.string().max(80),
        status: z.enum(['pending', 'in_progress', 'blocked', 'done', 'failed']).optional(),
        note: z.string().max(4000).optional(),
        artifacts: z.array(z.string().max(500)).max(50).optional().describe('Paths relative to the project folder.'),
      },
      async handler({ taskId, ...change }, context) {
        return json(await projects.updateTask(context.projectId, taskId, change, context.actor));
      },
    }),
    defineTool({
      name: 'project_review_asset',
      group: 'project',
      description: 'Record your visual judgement of an asset after looking at rendered images of it. Separate from technical validation.',
      input: {
        assetId: z.string().max(80),
        verdict: z.enum(['approved', 'changes_requested']),
        note: text,
      },
      async handler(args, context) {
        await projects.reviewAsset(context.projectId, args.assetId, args.verdict, args.note, context.actor);
        return json({ recorded: true });
      },
    }),
    defineTool({
      name: 'project_ask_user',
      group: 'project',
      // Only available where there is a chat to ask in.
      enabled: async (context) => Boolean(questions && context.emit),
      description:
        'Ask the person one question and wait for their answer. Use it for a decision only they can make: how big the map should be, which art style, how hard the game should be, which of two readings of the brief is right, or whether to spend much longer on something. ' +
        'Ask early, before you build on the assumption, and ask one question at a time. Give 2 to 4 concrete options when you can; they can also type a free answer. ' +
        'Do not use it for things you can decide yourself or find in the project, and do not ask the same question twice. If nobody answers you are told to decide for yourself.',
      input: {
        question: z.string().min(3).max(1000).describe('One clear question in plain words, with any units ("How big should the island be, in metres across?").'),
        options: z
          .array(z.string().min(1).max(120))
          .max(4)
          .optional()
          .describe('2 to 4 short answers to offer as buttons, each a complete choice ("About 200 m across").'),
        context: z.string().max(600).optional().describe('One sentence on why you are asking, shown under the question.'),
      },
      async handler(args, toolContext) {
        if (!questions || !toolContext.emit) throw new Error('This caller has no chat to ask in; decide yourself and say what you assumed.');
        const options = args.options ?? [];
        const text = args.context ? `${args.question}\n\n${args.context}` : args.question;
        const asked = questions.ask({ projectId: toolContext.projectId, runId: toolContext.runId, text, options });
        // The question goes into the chat before the wait starts, so the person can see it.
        toolContext.emit({ kind: 'question', id: asked.question.id, text, options });
        await projects.log(toolContext.projectId, toolContext.actor, `Asked the user: ${args.question.slice(0, 300)}`);
        const answer = await asked.answer;
        toolContext.emit({ kind: 'answer', id: asked.question.id, text: answer.text, answered: answer.answered });
        return json({ answered: answer.answered, answer: answer.text });
      },
    }),
    defineTool({
      name: 'project_log',
      group: 'project',
      description: 'Tell the user something important: progress, a limitation or a problem.',
      input: { message: z.string().min(1).max(2000), level: z.enum(['info', 'warning', 'error']) },
      async handler(args, context) {
        await projects.log(context.projectId, context.actor, args.message, args.level);
        return json({ logged: true });
      },
    }),
    defineTool({
      name: 'project_read_file',
      group: 'project',
      readOnly: true,
      description: 'Look at a reference image or render, or read a text file, inside the project folder.',
      input: { path: z.string().min(1).max(500) },
      async handler(args, context) {
        const file = resolveInside(await projects.directory(context.projectId), args.path);
        // Resolve links so a shortcut inside the project cannot expose files elsewhere.
        const real = await fs.realpath(file);
        resolveInside(await fs.realpath(await projects.directory(context.projectId)), real);
        const extension = path.extname(real).toLowerCase();
        const size = (await fs.stat(real)).size;
        const mimeType = IMAGE_TYPES[extension];
        if (mimeType) {
          if (size > 4 * 1024 * 1024) throw new Error('Image is larger than 4 MB.');
          return { content: [{ type: 'image', mimeType, data: (await fs.readFile(real)).toString('base64') }] };
        }
        if (!TEXT_TYPES.has(extension)) throw new Error(`This tool reads images and text files, not ${extension || 'this file'}.`);
        if (size > 200_000) throw new Error('Text file is larger than 200 KB.');
        return { content: [{ type: 'text', text: await fs.readFile(real, 'utf8') }] };
      },
    }),
    defineTool({
      name: 'project_write_file',
      group: 'project',
      description: 'Write a text document (story, dialogue, design notes, data) inside the project, for example docs/story.md.',
      input: { path: z.string().min(1).max(300), content: z.string().max(200_000) },
      async handler(args, context) {
        const directory = await projects.directory(context.projectId);
        const file = resolveInside(directory, args.path);
        const relative = path.relative(directory, file).split(path.sep).join('/').toLowerCase();
        // The studio's own records and the scene are changed only through their tools.
        if (/^(state|blender|unreal|builds|\.)(\/|$)/.test(relative) || relative === 'project.json' || relative.includes('/.')) {
          throw new Error('Documents cannot be written there. Use a folder such as docs/.');
        }
        if (!TEXT_TYPES.has(path.extname(relative))) throw new Error('Only .txt, .md, .json and .csv documents can be written.');
        await fs.mkdir(path.dirname(file), { recursive: true });
        // Refuse to follow a link that leads outside the project.
        resolveInside(await fs.realpath(directory), await fs.realpath(path.dirname(file)));
        const existing = await fs.lstat(file).catch(() => null);
        if (existing?.isSymbolicLink()) throw new Error('That path is a link and cannot be written.');
        await fs.writeFile(file, args.content, 'utf8');
        await projects.log(context.projectId, context.actor, `Wrote ${relative}.`);
        return json({ written: relative });
      },
    }),
    defineTool({
      name: 'studio_list_skills',
      group: 'project',
      readOnly: true,
      needsProject: false,
      description: 'List the production skills (professional workflows) available in the studio.',
      input: {},
      async handler() {
        return json((await library.skills()).map(({ id, title, description }) => ({ id, title, description })));
      },
    }),
    defineTool({
      name: 'studio_read_skill',
      group: 'project',
      readOnly: true,
      needsProject: false,
      description: 'Read one production skill. Do this before producing the kind of work it covers.',
      input: { id: z.string().max(80) },
      async handler(args) {
        const skill = (await library.skills()).find((s) => s.id === args.id);
        if (!skill) throw new Error(`Unknown skill: ${args.id}`);
        return { content: [{ type: 'text', text: `# ${skill.title}\n\n${skill.content}` }] };
      },
    }),
  ];
}

