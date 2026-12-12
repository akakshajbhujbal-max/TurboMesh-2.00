/** Adapters and run management, against a stand-in program that really calls the MCP server. */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claudeArgs } from '../backend/agents/claude';
import { codexArgs } from '../backend/agents/codex';
import { choosePermission } from '../backend/agents/hermes';
import type { RunContext } from '../backend/agents/types';
import { parseClaudeAuth } from '../backend/detect';
import { resolveCommand } from '../backend/process';
import { defaultSettings } from '../backend/settings';
import { openTasks, STALLED_PASSES, workableTasks } from '../backend/agents/manager';
import { AGENT_IDS, type AgentId, type Task } from '../shared/types';
import { resourceRoot, temporaryStudio } from './helpers';

const standIn = path.join(resourceRoot, 'tests', 'fixtures', 'stand-in-agent.mjs');
/** The command-line agents. The built-in custom model client has its own tests. */
const CLI_AGENTS = AGENT_IDS.filter((id) => id !== 'custom');

function context(overrides: Partial<RunContext> = {}): RunContext {
  return {
    executable: 'agent', cwd: 'C:\\project', prompt: 'p', instructions: 'role', resumeSessionId: null,
    mcp: { url: 'http://127.0.0.1:1/mcp', token: 'secret-token' }, model: '', settings: defaultSettings('C:\\projects'),
    endpoint: { baseUrl: '', apiKey: '', format: 'openai' },
    tempDir: '', env: {}, emit: () => undefined, ...overrides,
  };
}

describe('launch arguments', () => {
  it('keeps the token off the command line and shell off by default', () => {
    const claude = claudeArgs(context(), 'C:\\tmp\\mcp.json');
    expect(claude.join(' ')).not.toContain('secret-token');
    expect(claude).toContain('--strict-mcp-config');
    expect(claude[claude.indexOf('--disallowedTools') + 1]).toBe('Bash,PowerShell');
    expect(claude[claude.indexOf('--allowedTools') + 1]).not.toContain('Bash');
    const codex = codexArgs(context());
    expect(codex.join(' ')).not.toContain('secret-token');
    expect(codex.at(-1)).toBe('-');
  });

  it('places the Codex resume subcommand after the global options', () => {
    const args = codexArgs(context({ resumeSessionId: 'abc', model: 'm1' }));
    expect(args.slice(-3)).toEqual(['resume', 'abc', '-']);
    expect(args.indexOf('--sandbox')).toBeLessThan(args.indexOf('resume'));
  });

  it('refuses a shell command for Hermes unless allowed', () => {
    const options = [{ optionId: 'y', kind: 'allow_once' }, { optionId: 'n', kind: 'reject_once' }];
    const ask = (call: Parameters<typeof choosePermission>[0], shell = false) => {
      const outcome = choosePermission(call, options, 'C:\\project', shell);
      return outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome;
    };
    expect(ask({ kind: 'execute' })).toBe('n');
    expect(ask({ kind: 'execute', title: 'gamegem: del C:\\Users' })).toBe('n');
    expect(ask({ kind: 'execute' }, true)).toBe('y');
    expect(ask({ kind: 'delete' }, true)).toBe('n');
    expect(ask({ kind: 'edit', locations: [{ path: 'C:\\project\\notes.md' }] })).toBe('y');
    expect(ask({ kind: 'edit', locations: [{ path: 'C:\\project\\..\\other.md' }] })).toBe('n');
    expect(ask({ kind: 'edit' })).toBe('n');
    expect(ask({ kind: 'other', title: 'gamegem: project_log' })).toBe('y');
    expect(ask({ kind: 'other', title: 'send email about gamegem' })).toBe('n');
  });

  it('does not grant Claude file tools outside the project', () => {
    const args = claudeArgs(context(), 'mcp.json');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__gamegem');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('acceptEdits');
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Glob,Grep,Edit,Write,TodoWrite');
    expect(args).not.toContain('--max-budget-usd');
  });

  it('reads only the signed-in flag from the auth status reply', () => {
    expect(parseClaudeAuth('{"loggedIn": false, "authMethod": "none"}')).toBe(false);
    expect(parseClaudeAuth('{"loggedIn": true}')).toBe(true);
    expect(parseClaudeAuth('Unknown command')).toBeNull();
  });

  it('never routes arguments through cmd.exe', () => {
    expect(() => resolveCommand('C:\\x\\run.ps1', [], {})).toThrow();
  });
});

describe('agent runs', () => {
  let env: Awaited<ReturnType<typeof temporaryStudio>>;
  let projectId = '';

  beforeAll(async () => {
    env = await temporaryStudio();
    const settings = await env.studio.settings.get();
    for (const id of CLI_AGENTS) settings.agents[id].executable = standIn;
    await env.studio.saveSettings(settings);
    projectId = (await env.studio.projects.create({ name: 'Runs', prompt: 'A game used to test runs.', attachments: [] })).id;
  });
  afterAll(() => env?.close());

  const start = (agentId: AgentId, message = '', resume = false) =>
    env.studio.agents.start({ projectId, agentId, message, resume, untilDone: false });

  it.each(CLI_AGENTS)('%s: connects the studio tools, records events and saves the session', async (agentId) => {
    const run = await start(agentId);
    await env.studio.agents.wait(run.id);
    const saved = (await env.studio.agents.list(projectId)).find((r) => r.id === run.id)!;
    const events = await env.studio.agents.events(projectId, run.id);
    expect(saved.status, `${saved.error}\n${JSON.stringify(events, null, 1)}`).toBe('completed');
    expect(saved.sessionId).toBeTruthy();
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(['prompt', 'session', 'tool_start', 'tool_end', 'message', 'result']));
    expect((await env.studio.projects.get(projectId)).sessions[agentId]).toBe(saved.sessionId);
    const log = await env.studio.projects.activity(projectId);
    expect(log.some((e) => e.message === 'Hello from the stand-in agent' && e.actor.toLowerCase().includes(agentId))).toBe(true);
    if (agentId === 'hermes') expect(events.find((e) => e.kind === 'message')).toMatchObject({ text: 'shell no; done' });
  });

  it('runs with the model chosen for the run, and falls back to the saved one', async () => {
    const settings = await env.studio.settings.get();
    settings.agents.claude.model = 'saved-model';
    await env.studio.saveSettings(settings);

    const chosen = await env.studio.agents.start({ projectId, agentId: 'claude', message: '', resume: false, untilDone: false, model: 'picked-model' });
    await env.studio.agents.wait(chosen.id);
    expect((await env.studio.agents.list(projectId)).find((r) => r.id === chosen.id)!.model).toBe('picked-model');

    const fallback = await start('claude');
    await env.studio.agents.wait(fallback.id);
    expect((await env.studio.agents.list(projectId)).find((r) => r.id === fallback.id)!.model).toBe('saved-model');

    settings.agents.claude.model = '';
    await env.studio.saveSettings(settings);
  });

  it('resumes the saved session', async () => {
    const run = await start('claude', 'carry on', true);
    expect(run.sessionId).toBe('session-1');
    await env.studio.agents.wait(run.id);
    const events = await env.studio.agents.events(projectId, run.id);
    expect(events.find((e) => e.kind === 'prompt')).toMatchObject({ text: expect.stringContaining('carry on') });
  });

  it('stops a running agent and allows only one agent per game', async () => {
    const run = await start('claude', 'PLEASE HANG');
    await expect(start('codex')).rejects.toThrow(/already working/);
    await env.studio.agents.stop(run.id);
    expect((await env.studio.agents.list(projectId)).find((r) => r.id === run.id)!.status).toBe('stopped');
    expect(env.studio.agents.active()).toEqual([]);
  });

  it('reports a crash with the program’s own message', async () => {
    const run = await start('claude', 'PLEASE CRASH');
    await env.studio.agents.wait(run.id);
    const saved = (await env.studio.agents.list(projectId)).find((r) => r.id === run.id)!;
    expect(saved.status).toBe('failed');
    expect(saved.error).toContain('stand-in crashed on purpose');
  });

  describe('working until the game is finished', () => {
    const task = (key: string, dependsOn: string[] = []) => ({
      key, title: key, area: 'modeling' as const, description: 'd', dependsOn,
    });
    /** Starts an automatic build and waits until nothing more starts by itself. */
    const build = async (name: string, prepare: (id: string) => Promise<unknown>) => {
      const { id } = await env.studio.projects.create({ name, prompt: 'A game built in passes.', attachments: [] });
      await prepare(id);
      await env.studio.agents.start({ projectId: id, agentId: 'claude', message: '', resume: false, untilDone: true });
      let log: string[] = [];
      await expect
        .poll(
          async () => {
            log = (await env.studio.projects.activity(id)).filter((e) => e.actor === 'Studio').map((e) => e.message);
            return log.some((m) => /^(Stopped|Every task)/.test(m)) && !env.studio.agents.active().length;
          },
          { timeout: 60_000, interval: 100 },
        )
        .toBe(true);
      return { runs: await env.studio.agents.list(id), log };
    };

    it('starts further passes and gives up when they change nothing', async () => {
      const { runs, log } = await build('Stalls', (id) => env.studio.projects.createTasks(id, [task('mesh')], 'D'));
      // The first run, one continuation to compare with, then the allowed passes without progress.
      expect(runs).toHaveLength(STALLED_PASSES + 1);
      expect(runs.every((r) => r.status === 'completed')).toBe(true);
      expect(log.join('\n')).toContain('changed nothing');
    }, 120_000);

    it('ends when every task is done', async () => {
      const { runs, log } = await build('Done', async (id) => {
        const [made] = await env.studio.projects.createTasks(id, [task('mesh')], 'D');
        await env.studio.projects.updateTask(id, made!.id, { status: 'done', note: 'Checked.' }, 'D');
      });
      expect(runs).toHaveLength(1);
      expect(log).toContain('Every task in the plan is marked done.');
    });

    it('ends when the remaining tasks are stuck', async () => {
      const { runs, log } = await build('Stuck', async (id) => {
        const [sound] = await env.studio.projects.createTasks(id, [task('sound'), task('mix', ['sound'])], 'D');
        await env.studio.projects.updateTask(id, sound!.id, { status: 'blocked', note: 'No audio tools.' }, 'D');
      });
      expect(runs).toHaveLength(1);
      expect(log.join('\n')).toContain('cannot continue');
    });

    it('does not continue a run the user stopped', async () => {
      const { id } = await env.studio.projects.create({ name: 'Halted', prompt: 'A game the user stops.', attachments: [] });
      await env.studio.projects.createTasks(id, [task('mesh')], 'D');
      const run = await env.studio.agents.start({ projectId: id, agentId: 'claude', message: 'PLEASE HANG', resume: false, untilDone: true });
      await env.studio.agents.stop(run.id);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await env.studio.agents.list(id)).toHaveLength(1);
      expect(env.studio.agents.active()).toEqual([]);
    });

    it('knows which tasks can still be worked on', () => {
      const t = (id: string, status: Task['status'], dependsOn: string[] = []) => ({ id, status, dependsOn }) as Task;
      const tasks = [t('a', 'blocked'), t('b', 'pending', ['a']), t('c', 'pending', ['b']), t('d', 'pending'), t('e', 'done')];
      expect(openTasks(tasks).map((x) => x.id)).toEqual(['b', 'c', 'd']);
      expect(workableTasks(tasks).map((x) => x.id)).toEqual(['d']);
    });
  });

  it('explains a missing program instead of pretending to start', async () => {
    const settings = await env.studio.settings.get();
    settings.agents.codex.executable = path.join(env.root, 'nope.exe');
    await env.studio.saveSettings(settings);
    await expect(start('codex')).rejects.toThrow(/does not exist/);
  });
});
