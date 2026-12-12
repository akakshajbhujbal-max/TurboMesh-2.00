/**
 * A real agent working in the real studio. It spends the owner's agent quota, so it only runs when
 * asked for:  $env:GAMEGEM_LIVE = '1'; npx vitest run tests/live.test.ts
 *
 * GAMEGEM_LIVE_PROJECTS  where the project is created (default: the app's own projects folder)
 */
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStudio, type Studio } from '../backend/studio';
import type { StampedAgentEvent } from '../shared/types';
import { resourceRoot } from './helpers';

const live = process.env.GAMEGEM_LIVE === '1';

const BRIEF = `A very small third-person 3D game, used to test the studio.
The player walks to a stone pedestal, picks up an old iron lantern and lights a beacon with it.
Keep the production plan small: at most six tasks. The first task must be a single prop, the
hand-held iron lantern, with no dependencies.`;

const LIMIT = `This is a short test of the studio. Write the specification and the plan, then carry out only
the lantern task: model, check and export it. Then stop, leaving the other tasks pending.`;

function describeEvent(event: StampedAgentEvent): string {
  const short = (text: string) => text.replace(/\s+/g, ' ').slice(0, 220);
  switch (event.kind) {
    case 'message':
    case 'notice':
      return `${event.kind}: ${short(event.text)}`;
    case 'tool_start':
      return `call  ${event.name} ${short(event.input)}`;
    case 'tool_end':
      return `${event.isError ? 'ERROR' : 'ok   '} ${event.name} ${event.isError ? short(event.output) : ''}`;
    case 'error':
      return `error: ${short(event.message)}`;
    case 'result':
      return `result ok=${event.ok} ${event.usage}`;
    default:
      return event.kind;
  }
}

const REALISM_BRIEF = `One 3D model, used to test the studio: a weathered tree stump with exposed roots,
bark and patches of moss, as if cut years ago and left in a wood.
I have not decided how tall it should be, and that changes the whole model.
Make exactly one model. Keep the plan to a single modelling task.`;

const REALISM_LIMIT = `This is a short test. Write the specification and a one-task plan, then make that one
stump: model it, run the realism check properly, export it, and stop.`;

describe.skipIf(!live)('live realism loop', () => {
  let studio: Studio;
  let dataDir = '';

  beforeAll(async () => {
    for (const name of Object.keys(process.env)) {
      if (/^(CLAUDE|ANTHROPIC|MCP_)/.test(name)) delete process.env[name];
    }
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gamegem-live-'));
    studio = createStudio({
      dataDir,
      resourceRoot,
      defaultProjectsDir: process.env.GAMEGEM_LIVE_PROJECTS ?? path.join(os.homedir(), 'The Game Gem Projects'),
    });
    await studio.start();
  });

  afterAll(async () => {
    await studio?.stop();
    if (dataDir) await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('reads the realism skill, renders and fixes in rounds, and can ask the person a question', async () => {
    const project = await studio.projects.create({
      name: 'Live test stump',
      prompt: REALISM_BRIEF,
      attachments: [],
      kind: 'model3d',
      length: 'short',
      quality: 'high',
    });
    process.stdout.write(`  project folder: ${project.directory}\n`);

    // Stand in for the person at the keyboard, so a question does not stall the run.
    const askedQuestions: { text: string; options: string[]; answer: string }[] = [];
    studio.questions.on('asked', (question: { id: string; text: string; options: string[] }) => {
      const answer = question.options[0] ?? 'About 1.1 m tall.';
      askedQuestions.push({ text: question.text, options: question.options, answer });
      process.stdout.write(`  QUESTION: ${question.text.replace(/\s+/g, ' ')}\n  ANSWERING: ${answer}\n`);
      setTimeout(() => studio.questions.answer(question.id, answer), 1500);
    });

    const renders: string[] = [];
    let readRealism = false;
    studio.agents.on('event', (payload: { event: StampedAgentEvent }) => {
      const event = payload.event;
      if (event.kind === 'tool_start' && event.name.endsWith('studio_read_skill') && event.input.includes('realism')) readRealism = true;
      if (event.kind === 'tool_start' && event.name.endsWith('blender_render_views')) renders.push(event.input);
      process.stdout.write(`  ${describeEvent(event)}\n`);
    });

    const started = await studio.agents.start({ projectId: project.id, agentId: 'claude', message: REALISM_LIMIT, resume: false, untilDone: false });
    const guard = setTimeout(() => void studio.agents.stop(started.id), 35 * 60_000);
    await studio.agents.wait(started.id);
    clearTimeout(guard);

    const run = (await studio.agents.list(project.id)).find((r) => r.id === started.id)!;
    const after = await studio.projects.get(project.id);
    const cycles = renders.filter((input) => input.includes('cycles')).length;
    process.stdout.write(
      `\n  SUMMARY status=${run.status} renders=${renders.length} cycles=${cycles} realismSkill=${readRealism} questions=${askedQuestions.length}\n`,
    );
    for (const asset of after.assets) {
      process.stdout.write(`  asset: ${asset.name} technical=${asset.technical?.passed} visual=${asset.visual.status}\n  review: ${asset.visual.note}\n`);
    }

    expect(run.status, run.error ?? '').toBe('completed');
    expect(readRealism, 'the agent read the realism skill').toBe(true);
    expect(renders.length, 'rounds of looking at the model').toBeGreaterThanOrEqual(3);
    expect(cycles, 'rounds judged in Cycles, not a fast preview').toBeGreaterThanOrEqual(3);
    expect(after.assets.length).toBeGreaterThan(0);
    expect(after.assets.every((a) => a.technical?.passed)).toBe(true);
    // A recorded verdict, either way. Demanding "approved" would reward an agent for claiming a
    // model is realistic when it is not, which is exactly what the studio must never do.
    const reviewed = after.assets.filter((a) => a.visual.status !== 'not_reviewed');
    expect(reviewed.length, 'the agent recorded a verdict').toBeGreaterThan(0);
    expect(reviewed.every((a) => a.visual.note.length > 120), 'the verdict says what is wrong or right').toBe(true);
  }, 40 * 60_000);
});

describe.skipIf(!live)('live Claude Code session', () => {
  let studio: Studio;
  let dataDir = '';
  let projectId = '';

  beforeAll(async () => {
    // Behave like an application opened from Explorer, not like a child of another agent session.
    for (const name of Object.keys(process.env)) {
      if (/^(CLAUDE|ANTHROPIC|MCP_)/.test(name)) delete process.env[name];
    }
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gamegem-live-'));
    studio = createStudio({
      dataDir,
      resourceRoot,
      defaultProjectsDir: process.env.GAMEGEM_LIVE_PROJECTS ?? path.join(os.homedir(), 'The Game Gem Projects'),
    });
    await studio.start();
  });

  afterAll(async () => {
    await studio?.stop();
    if (dataDir) await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('plans the game, then models, checks and exports a prop with the same agent', async () => {
    const project = await studio.projects.create({ name: 'Live test lantern', prompt: BRIEF, attachments: [] });
    projectId = project.id;
    process.stdout.write(`  project folder: ${project.directory}\n`);
    studio.agents.on('event', (payload: { event: StampedAgentEvent }) =>
      process.stdout.write(`  ${describeEvent(payload.event)}\n`),
    );
    const started = await studio.agents.start({ projectId, agentId: 'claude', message: LIMIT, resume: false, untilDone: false });
    // The app has no time limit; the test does, so it cannot spend the owner's quota without end.
    const guard = setTimeout(() => void studio.agents.stop(started.id), 40 * 60_000);
    await studio.agents.wait(started.id);
    clearTimeout(guard);
    const run = (await studio.agents.list(projectId)).find((r) => r.id === started.id)!;
    expect(run.status, run.error ?? '').toBe('completed');
    const after = await studio.projects.get(projectId);
    for (const asset of after.assets) {
      process.stdout.write(`  asset: ${asset.name} technical=${asset.technical?.passed} visual=${asset.visual.status}\n`);
    }
    expect(after.spec).not.toBeNull();
    expect(after.tasks.some((t) => t.status === 'done')).toBe(true);
    expect(after.assets.length).toBeGreaterThan(0);
    expect(after.assets.every((a) => a.technical?.passed)).toBe(true);
  }, 45 * 60_000);
});
