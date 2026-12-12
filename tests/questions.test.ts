/**
 * Questions an agent asks the person, choosing the agent and its model, and the realism rules that
 * reach the agent's instructions.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_INFO } from '../backend/detect';
import { nextStep } from '../backend/mcp/next-step';
import { QuestionDesk } from '../backend/questions';
import { buildChat, liveStatus } from '../desktop/renderer/chat-model';
import { AGENT_MODELS, modelLabel } from '../shared/models';
import { AGENT_IDS, AGENT_NAMES, type AgentEvent, type ProjectDetail, type StampedAgentEvent } from '../shared/types';
import { call, connect, parsed, resourceRoot, temporaryStudio } from './helpers';

type Env = Awaited<ReturnType<typeof temporaryStudio>>;

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe('the question desk', () => {
  it('hands the person’s answer back to the agent', async () => {
    const desk = new QuestionDesk();
    const asked = desk.ask({ projectId: 'p1', runId: 'r1', text: 'How big?', options: ['Small', 'Large'] });
    expect(desk.pending('p1')).toHaveLength(1);
    expect(desk.pending('other')).toHaveLength(0);
    expect(desk.answer(asked.question.id, 'Large')).toBe(true);
    await expect(asked.answer).resolves.toEqual({ answered: true, text: 'Large' });
    // The question is gone, so a second answer changes nothing.
    expect(desk.answer(asked.question.id, 'Small')).toBe(false);
    expect(desk.pending()).toHaveLength(0);
  });

  it('tells the agent to decide for itself when nobody answers', async () => {
    const desk = new QuestionDesk();
    const asked = desk.ask({ projectId: 'p1', runId: 'r1', text: 'How hard?', options: [], timeoutMs: 5 });
    const answer = await asked.answer;
    expect(answer.answered).toBe(false);
    expect(answer.text).toContain('Decide this yourself');
    expect(desk.pending()).toHaveLength(0);
  });

  it('releases questions when the run they belong to ends', async () => {
    const desk = new QuestionDesk();
    const mine = desk.ask({ projectId: 'p1', runId: 'r1', text: 'A?', options: [] });
    const other = desk.ask({ projectId: 'p1', runId: 'r2', text: 'B?', options: [] });
    desk.cancelRun('r1');
    await expect(mine.answer).resolves.toMatchObject({ answered: false });
    expect(desk.pending('p1').map((q) => q.id)).toEqual([other.question.id]);
    desk.cancelRun('r2');
    await other.answer;
  });
});

describe('project_ask_user', () => {
  let env: Env;
  beforeAll(async () => (env = await temporaryStudio()));
  afterAll(() => env.close());

  it('waits for the person, shows the question in the chat and returns the answer', async () => {
    const project = await env.studio.projects.create({ name: 'Ask', prompt: 'A small island game to test asking.', attachments: [], kind: 'game3d', length: 'short', quality: 'standard' });
    const role = await env.studio.library.builder();
    const events: AgentEvent[] = [];
    const grant = env.studio.hub.grant({
      projectId: project.id,
      role,
      runId: 'run-ask',
      actor: 'Test',
      emit: (event) => events.push(event),
    });
    const client = await connect(grant.url, grant.token);
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).toContain('project_ask_user');

      const pending = call(client, 'project_ask_user', {
        question: 'How big should the island be?',
        options: ['150 m', '400 m'],
        context: 'It changes how far you walk.',
      });
      // The question reaches the chat and the studio before the answer is given.
      for (let tries = 0; tries < 200 && !env.studio.questions.pending(project.id).length; tries += 1) await settle();
      const question = env.studio.questions.pending(project.id)[0]!;
      expect(question.text).toContain('How big should the island be?');
      expect(question.options).toEqual(['150 m', '400 m']);
      expect(events.some((e) => e.kind === 'question')).toBe(true);

      expect(env.studio.questions.answer(question.id, '400 m')).toBe(true);
      expect(parsed(await pending)).toEqual({ answered: true, answer: '400 m' });
      expect(events.some((e) => e.kind === 'answer' && e.text === '400 m')).toBe(true);
      // The activity log records that the person was asked.
      const activity = await env.studio.projects.activity(project.id, 20);
      expect(activity.some((entry) => entry.message.includes('Asked the user'))).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('is hidden from callers that have no chat to ask in', async () => {
    const project = await env.studio.projects.create({ name: 'NoChat', prompt: 'Another project for the tool list.', attachments: [], kind: 'model3d', length: 'short', quality: 'standard' });
    const role = await env.studio.library.role('model3d', 'claude');
    const grant = env.studio.hub.grant({ projectId: project.id, role, runId: 'run-nochat', actor: 'Outside client' });
    const client = await connect(grant.url, grant.token);
    try {
      expect((await client.listTools()).tools.map((t) => t.name)).not.toContain('project_ask_user');
    } finally {
      await client.close();
    }
  });
});

describe('choosing the agent and its model', () => {
  let env: Env;
  beforeAll(async () => (env = await temporaryStudio()));
  afterAll(() => env.close());

  it('saves the choice so the whole studio agrees on it', async () => {
    expect((await env.studio.settings.get()).activeAgent).toBe('claude');
    const saved = await env.studio.selectAgent('claude', 'claude-opus-5-5');
    expect(saved.activeAgent).toBe('claude');
    expect(saved.agents.claude.model).toBe('claude-opus-5-5');
    // Reading it back from disk gives the same answer the sidebar and the chat both use.
    const reloaded = await env.studio.settings.get();
    expect(reloaded.activeAgent).toBe('claude');
    expect(reloaded.agents.claude.model).toBe('claude-opus-5-5');
    // Each agent keeps its own model.
    const codex = await env.studio.selectAgent('codex', 'gpt-5-codex');
    expect(codex.activeAgent).toBe('codex');
    expect(codex.agents.claude.model).toBe('claude-opus-5-5');
    expect(codex.agents.codex.model).toBe('gpt-5-codex');
  });

  it('offers models for the agents that take one, and names the chosen one', () => {
    expect(AGENT_MODELS.claude.length).toBeGreaterThan(0);
    expect(AGENT_MODELS.codex.length).toBeGreaterThan(0);
    expect(AGENT_MODELS.hermes).toHaveLength(0);
    expect(modelLabel('claude', '')).toBe('Default model');
    expect(modelLabel('claude', 'claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(modelLabel('custom', 'some/model')).toBe('some/model');
  });

  it('knows every agent by name without searching this computer', () => {
    for (const id of AGENT_IDS) {
      expect(AGENT_NAMES[id], id).toBeTruthy();
      // The same name the search of this computer reports, so the list does not change under the
      // person when that search finishes.
      expect(AGENT_NAMES[id], id).toBe(AGENT_INFO[id].name);
    }
    expect(AGENT_NAMES.claude).toBe('Claude Code');
  });

  /**
   * The agent dropdown once took its options from the search of this computer for installed
   * programs. That search takes a moment and can fail, and until it arrived the dropdown was empty,
   * so the agent could not be chosen at all. There is no browser in these tests, so this reads the
   * source; the application smoke test counts the options in the real window.
   */
  it('builds the agent list from the known agents, not from what was found', async () => {
    const source = await fs.readFile(path.join(resourceRoot, 'desktop', 'renderer', 'AgentPicker.tsx'), 'utf8');
    expect(source).toContain('AGENT_IDS.map(');
    expect(source, 'the options must not come from the search result alone').not.toMatch(
      /\(environment\??\.?\.agents \?\? \[\]\)\.map\(/,
    );
    // An unexpected value in the dropdown must not throw where the choice is read.
    expect(source).toContain('settings?.agents[next]?.model');
  });
});

describe('realism rules', () => {
  let env: Env;
  beforeAll(async () => (env = await temporaryStudio()));
  afterAll(() => env.close());

  it('ships the realism skill and points every 3D agent at it', async () => {
    const skills = await env.studio.library.skills();
    const realism = skills.find((s) => s.id === 'realism');
    expect(realism).toBeDefined();
    expect(realism!.content).toContain('three-round realism check');
    for (const kind of ['game3d', 'model3d'] as const) {
      expect((await env.studio.library.role(kind, 'claude')).instructions).toContain('realism');
    }
  });

  it('makes the next step demand three rounds of checking for 3D work', () => {
    const base = {
      spec: { title: 'T' },
      assets: [],
      references: [],
      kind: 'model3d',
      length: 'short',
      quality: 'high',
    } as unknown as ProjectDetail;
    const task = {
      id: 't1',
      title: 'Model the tree',
      area: 'modeling',
      description: 'A tree.',
      dependsOn: [],
      status: 'pending',
      notes: [],
      artifacts: [],
      createdAt: '',
      updatedAt: '',
    };
    const step = nextStep({ ...base, tasks: [task] } as ProjectDetail);
    expect(step.state).toBe('work');
    expect(step.skills).toContain('realism');
    expect(step.instruction).toContain('three-round realism check');
    expect(step.instruction).toContain('cycles');
    expect(step.tools).toContain('project_ask_user');
    // 2D work is checked, but not with the 3D realism rounds.
    const flat = nextStep({ ...base, kind: 'model2d', tasks: [task] } as ProjectDetail);
    expect(flat.instruction).not.toContain('three-round realism check');
  });
});

describe('the chat shows questions', () => {
  it('pairs an answer with the question it belongs to', () => {
    const at = '2026-12-05T00:00:00.000Z';
    const events: StampedAgentEvent[] = [
      { at, kind: 'question', id: 'q_0000000000000001', text: 'How big?', options: ['Small', 'Large'] },
      { at, kind: 'answer', id: 'q_0000000000000001', text: 'Large', answered: true },
      { at, kind: 'question', id: 'q_0000000000000002', text: 'How hard?', options: [] },
    ];
    const items = buildChat([{ id: 'r1', status: 'running', events }]);
    const questions = items.filter((item) => item.type === 'question');
    expect(questions).toHaveLength(2);
    expect(questions[0]).toMatchObject({ answered: true, answer: 'Large', options: ['Small', 'Large'] });
    expect(questions[1]).toMatchObject({ answered: false });
  });

  it('names the agent and model that actually ran, once per change', () => {
    const at = '2026-12-05T00:00:00.000Z';
    const message = (text: string): StampedAgentEvent => ({ at, kind: 'message', text });
    const items = buildChat([
      { id: 'r1', status: 'completed', events: [message('one')], agent: 'Claude Code · opus' },
      { id: 'r2', status: 'completed', events: [message('two')], agent: 'Claude Code · opus' },
      { id: 'r3', status: 'completed', events: [message('three')], agent: 'OpenAI Codex CLI · gpt-5-codex' },
    ]);
    expect(items.filter((i) => i.type === 'system').map((i) => (i.type === 'system' ? i.text : ''))).toEqual([
      'Claude Code · opus',
      'OpenAI Codex CLI · gpt-5-codex',
    ]);
  });

  it('says it is waiting while a question is open', () => {
    const at = '2026-12-05T00:00:00.000Z';
    const items = buildChat([
      { id: 'r1', status: 'running', events: [{ at, kind: 'question', id: 'q_0000000000000003', text: 'Which style?', options: [] }] },
    ]);
    expect(items.at(-1)?.type).toBe('question');
    expect(liveStatus(items)).toBe('Waiting for your answer');
  });
});
