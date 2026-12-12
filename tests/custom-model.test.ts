/**
 * The user's own model: address, key and model name, against stand-in servers that speak the
 * OpenAI and Anthropic formats and really drive the studio's tools.
 */
import { promises as fs } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiUrl, parseReply, REPEATED_FAILURE_LIMIT, requestBody, trimHistory, type Turn } from '../backend/agents/custom';
import { claudeEnvironment } from '../backend/agents/claude';
import { codexArgs } from '../backend/agents/codex';
import type { RunContext } from '../backend/agents/types';
import { createStudio } from '../backend/studio';
import { defaultSettings } from '../backend/settings';
import { ipcSchemas, isSafeEndpoint } from '../shared/ipc';
import type { ApiFormat } from '../shared/types';
import { call, connectAs, resourceRoot, temporaryStudio } from './helpers';
import os from 'node:os';

interface Seen {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}

/** Answers each chat request with the next scripted step. */
function modelServer() {
  const seen: Seen[] = [];
  let script: ((body: any) => { status?: number; body: unknown; hang?: boolean })[] = [];
  const server = http.createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) : null;
    seen.push({ path: request.url!, headers: request.headers, body });
    if (request.url!.endsWith('/models')) {
      response.end(JSON.stringify({ data: [{ id: 'zeta/model' }, { id: 'alpha/model' }] }));
      return;
    }
    const step = script.shift()?.(body) ?? { status: 500, body: { error: 'script exhausted' } };
    if (step.hang) return;
    response.writeHead(step.status ?? 200, { 'content-type': 'application/json', 'retry-after': '1' });
    response.end(JSON.stringify(step.body));
  });
  return {
    seen,
    play(steps: typeof script) {
      seen.length = 0;
      script = steps;
    },
    async start() {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    },
    stop() {
      server.closeAllConnections();
      server.close();
    },
  };
}

const openai = {
  call: (name: string, args: unknown, id = 'c1') => () => ({
    body: {
      choices: [{ message: { content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    },
  }),
  say: (content: string) => () => ({ body: { choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1 } } }),
};

// A one-pixel PNG.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const KEY = 'test-key-for-the-stand-in-server';
const cipher = { encrypt: (t: string) => Buffer.from(t).toString('hex'), decrypt: (d: string) => Buffer.from(d, 'hex').toString() };

describe('custom model runs', () => {
  const server = modelServer();
  let base = '';
  let root = '';
  let studio: ReturnType<typeof createStudio>;
  let projectId = '';
  let directory = '';

  beforeAll(async () => {
    base = await server.start();
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'gamegem-custom-'));
    studio = createStudio({ dataDir: path.join(root, 'data'), resourceRoot, defaultProjectsDir: path.join(root, 'projects'), cipher });
    await studio.start();
    const project = await studio.projects.create({ name: 'Custom', prompt: 'Test the custom model.', attachments: [] });
    projectId = project.id;
    directory = project.directory;
    await fs.writeFile(path.join(directory, 'references', 'ref.png'), PIXEL);
  });
  afterAll(async () => {
    server.stop();
    await studio.stop();
    await fs.rm(root, { recursive: true, force: true });
  });

  const configure = async (format: ApiFormat = 'openai', baseUrl = base) => {
    const settings = await studio.settings.get();
    settings.agents.custom = { executable: '', model: 'alpha/model', baseUrl };
    settings.custom = { apiFormat: format, vision: true };
    await studio.saveSettings(settings);
    await studio.setSecret('custom', KEY);
  };
  beforeEach(() => configure());

  const run = async (resume = false, message = '') => {
    const started = await studio.agents.start({ projectId, agentId: 'custom', message, resume, untilDone: false });
    await studio.agents.wait(started.id);
    const saved = (await studio.agents.list(projectId)).find((r) => r.id === started.id)!;
    return { saved, events: await studio.agents.events(projectId, started.id) };
  };

  it('sends the key and model, runs studio tools, shows images to the model and writes files', async () => {
    server.play([
      openai.call('project_write_file', { path: 'docs/story.md', content: '# The beacon' }),
      openai.call('project_read_file', { path: 'references/ref.png' }, 'c2'),
      openai.say('I wrote the story.'),
    ]);
    const { saved, events } = await run();
    expect(saved.status, saved.error ?? '').toBe('completed');
    expect(await fs.readFile(path.join(directory, 'docs', 'story.md'), 'utf8')).toBe('# The beacon');
    const [first, , third] = server.seen;
    expect(first!.path).toBe('/v1/chat/completions');
    expect(first!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(first!.body.model).toBe('alpha/model');
    expect(first!.body.tools.map((t: any) => t.function.name)).toContain('project_get');
    expect(first!.body.tools.map((t: any) => t.function.name)).toEqual(expect.arrayContaining(['blender_execute', 'unreal_start']));
    expect(first!.body.messages[0].content).toContain('whole studio');
    const last = third!.body.messages.at(-1);
    expect(last.role).toBe('user');
    expect(last.content[1].image_url.url).toContain('data:image/png;base64,');
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(['tool_start', 'tool_end', 'message', 'result']));
    expect(JSON.stringify(events)).not.toContain(KEY);
    expect(events.find((e) => e.kind === 'result')).toMatchObject({ usage: '25 input / 5 output tokens' });
  });

  it('resumes the saved conversation', async () => {
    server.play([openai.say('Continuing.')]);
    const { saved } = await run(true, 'Add a second quest.');
    expect(saved.status).toBe('completed');
    const messages = server.seen[0]!.body.messages;
    expect(messages.length).toBeGreaterThan(4);
    expect(messages.at(-1).content).toContain('Add a second quest.');
  });

  it('tells the model about bad arguments and failed tools instead of stopping', async () => {
    server.play([
      openai.call('project_log', '{not json'),
      openai.call('project_write_file', { path: 'state/tasks.json', content: '[]' }, 'c2'),
      openai.say('Understood.'),
    ]);
    const { saved } = await run();
    expect(saved.status).toBe('completed');
    expect(server.seen[1]!.body.messages.at(-1).content).toContain('not a valid JSON');
    expect(server.seen[2]!.body.messages.at(-1).content).toContain('cannot be written there');
  });

  it('has no step limit, but ends a model that only repeats one failing call', async () => {
    const steps = Array.from({ length: 40 }, (_, i) => openai.call('project_log', { message: `step ${i}`, level: 'info' }, `s${i}`));
    server.play([...steps, openai.say('All forty done.')]);
    expect((await run()).saved.status).toBe('completed');
    server.play(Array.from({ length: 40 }, () => openai.call('project_write_file', { path: 'state/tasks.json', content: '[]' })));
    const { saved } = await run();
    expect(saved.status).toBe('failed');
    expect(saved.error).toContain('repeated the same failing action');
    expect(server.seen).toHaveLength(REPEATED_FAILURE_LIMIT + 1);
  });

  it('works without images when the model refuses them', async () => {
    server.play([
      openai.call('project_read_file', { path: 'references/ref.png' }),
      () => ({ status: 400, body: { error: { message: 'This model does not support image input' } } }),
      openai.say('Done without looking.'),
    ]);
    const { saved, events } = await run();
    expect(saved.status).toBe('completed');
    expect(JSON.stringify(server.seen[2]!.body)).not.toContain('image_url');
    expect(events.some((e) => e.kind === 'notice' && e.text.includes('does not accept images'))).toBe(true);
  });

  it('retries a busy server', async () => {
    server.play([() => ({ status: 429, body: {} }), openai.say('Fine now.')]);
    expect((await run()).saved.status).toBe('completed');
  });

  it('explains a wrong key without repeating it', async () => {
    server.play([() => ({ status: 401, body: { error: `bad key ${KEY}` } })]);
    const { saved, events } = await run();
    expect(saved.status).toBe('failed');
    expect(saved.error).toContain('Check the API key');
    expect(JSON.stringify(events)).not.toContain(KEY);
  });

  it('stops while waiting for the model', async () => {
    server.play([() => ({ body: {}, hang: true })]);
    const started = await studio.agents.start({ projectId, agentId: 'custom', message: '', resume: false, untilDone: false });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await studio.agents.stop(started.id);
    expect((await studio.agents.list(projectId)).find((r) => r.id === started.id)!.status).toBe('stopped');
  });

  it('speaks the Anthropic format too', async () => {
    await configure('anthropic');
    server.play([
      () => ({ body: { content: [{ type: 'tool_use', id: 't1', name: 'project_read_file', input: { path: 'references/ref.png' } }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } } }),
      () => ({ body: { content: [{ type: 'text', text: 'Seen.' }], stop_reason: 'end_turn' } }),
    ]);
    const { saved } = await run();
    expect(saved.status, saved.error ?? '').toBe('completed');
    expect(server.seen[0]!.path).toBe('/v1/messages');
    expect(server.seen[0]!.headers['x-api-key']).toBe(KEY);
    const result = server.seen[1]!.body.messages.at(-1).content[0];
    expect(result.type).toBe('tool_result');
    expect(result.content.at(-1)).toMatchObject({ type: 'image' });
  });

  it('lists the server’s models', async () => {
    expect(await studio.models('custom')).toEqual(['alpha/model', 'zeta/model']);
  });

  it('never sends a saved key to a changed address, and stores it encrypted', async () => {
    const stored = await fs.readFile(path.join(root, 'data', 'secrets.json'), 'utf8');
    expect(stored).not.toContain(KEY);
    const settings = await studio.settings.get();
    settings.agents.custom.baseUrl = 'https://somewhere-else.example/v1';
    await studio.saveSettings(settings);
    await expect(studio.models('custom')).rejects.toThrow(/Enter the key again/);
    await expect(studio.agents.start({ projectId, agentId: 'custom', message: '', resume: false, untilDone: false })).rejects.toThrow(/Enter the key again/);
    expect((await studio.secrets.status()).custom.saved).toBe(true);
  });

  it('refuses to save a key without encryption', async () => {
    const plain = await temporaryStudio();
    await expect(plain.studio.setSecret('claude', KEY)).rejects.toThrow(/encryption/);
    await plain.close();
  });

  it('keeps file writes inside the project’s allowed places', async () => {
    const { client } = await connectAs(studio, projectId);
    expect((await call(client, 'project_write_file', { path: '../escape.md', content: 'x' })).isError).toBe(true);
    expect((await call(client, 'project_write_file', { path: 'project.json', content: '{}' })).isError).toBe(true);
    expect((await call(client, 'project_write_file', { path: 'docs/run.cmd', content: 'x' })).isError).toBe(true);
  });
});

describe('endpoint rules', () => {
  it('requires https except on this computer', () => {
    expect(isSafeEndpoint('https://openrouter.ai/api/v1')).toBe(true);
    expect(isSafeEndpoint('http://127.0.0.1:11434/v1')).toBe(true);
    expect(isSafeEndpoint('http://example.com/v1')).toBe(false);
    expect(isSafeEndpoint('https://user:pass@example.com')).toBe(false);
    expect(isSafeEndpoint('file:///c:/x')).toBe(false);
    const settings = defaultSettings('C:\\p');
    settings.agents.custom.baseUrl = 'http://evil.example';
    expect(ipcSchemas['settings:save'].safeParse([settings]).success).toBe(false);
  });

  it('builds addresses for both formats', () => {
    expect(apiUrl('https://x.test/api/v1/', 'openai', 'chat')).toBe('https://x.test/api/v1/chat/completions');
    expect(apiUrl('https://api.anthropic.com', 'anthropic', 'chat')).toBe('https://api.anthropic.com/v1/messages');
    expect(apiUrl('https://x.test/v1', 'anthropic', 'models')).toBe('https://x.test/v1/models');
  });

  it('re-sends only recent images and trims very long histories', () => {
    const image = { mimeType: 'image/png', data: 'AAAA' };
    const turns: Turn[] = Array.from({ length: 10 }, (_, i) => ({
      role: 'tools' as const,
      results: [{ id: `c${i}`, name: 'render', text: 'x'.repeat(100), isError: false, images: [{ ...image }] }],
    }));
    const body = JSON.stringify(requestBody('openai', 'm', 's', turns, [], true));
    expect(body.match(/image_url":\{/g)).toHaveLength(6);
    trimHistory(turns, 500);
    expect(turns[0]).toMatchObject({ results: [{ text: expect.stringContaining('removed') }] });
    expect(() => parseReply('openai', { error: 'x' })).toThrow(/no message/);
  });

  it('points Claude Code and Codex at the user’s service without leaking other keys', () => {
    const context = {
      env: { ANTHROPIC_API_KEY: 'from-the-computer' },
      model: 'vendor/model',
      endpoint: { baseUrl: 'https://gateway.example', apiKey: KEY, format: 'anthropic' },
      settings: defaultSettings('C:\\p'),
      cwd: 'C:\\p', mcp: { url: 'u', token: 't' }, resumeSessionId: null,
    } as unknown as RunContext;
    const env = claudeEnvironment(context);
    expect(env).toMatchObject({ ANTHROPIC_BASE_URL: 'https://gateway.example', ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_DEFAULT_HAIKU_MODEL: 'vendor/model' });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(claudeEnvironment({ ...context, endpoint: { ...context.endpoint, baseUrl: '' } }).ANTHROPIC_API_KEY).toBe(KEY);
    expect(claudeEnvironment({ ...context, endpoint: { ...context.endpoint, apiKey: '' } }).ANTHROPIC_API_KEY).toBeUndefined();
    const codex = codexArgs(context).join(' ');
    expect(codex).toContain('model_providers.gamegem_endpoint.base_url="https://gateway.example"');
    expect(codex).not.toContain(KEY);
  });
});

