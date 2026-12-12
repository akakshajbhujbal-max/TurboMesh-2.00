/** Connecting an AI client that the user runs outside the studio. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, connect, parsed, resourceRoot, temporaryStudio } from './helpers';

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

describe('outside AI connection', () => {
  let env: Awaited<ReturnType<typeof temporaryStudio>>;
  let port = 0;

  beforeAll(async () => (env = await temporaryStudio()));
  afterAll(() => env?.close());

  const enable = async (enabled: boolean, chosen = port) => {
    const settings = await env.studio.settings.get();
    await env.studio.saveSettings({ ...settings, external: { enabled, port: chosen } });
  };
  const entry = async () => JSON.parse(await env.studio.clientSetup('json')).mcpServers.gamegem as { url: string; headers: { Authorization: string } };
  const tokenOf = (header: string) => header.replace('Bearer ', '');

  it('is off by default and gives out nothing', async () => {
    expect(env.studio.hub.info().external.enabled).toBe(false);
    await expect(env.studio.clientSetup('json')).rejects.toThrow(/Turn on/);
  });

  it('serves a fixed address where a client chooses a project and then works on it', async () => {
    port = await freePort();
    await enable(true);
    const { url, headers } = await entry();
    expect(url).toBe(`http://127.0.0.1:${port}/mcp`);
    const client = await connect(url, tokenOf(headers.Authorization));
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['studio_list_projects', 'project_get', 'blender_execute', 'unreal_start']));

    const early = await call(client, 'project_get');
    expect(early.isError).toBe(true);
    expect(early.content[0]!.text).toContain('studio_open_project');
    expect((await call(client, 'studio_list_skills')).isError).toBeFalsy();

    const made = parsed(await call(client, 'studio_create_project', { name: 'From outside', brief: 'Made by an outside client.' }));
    expect(parsed(await call(client, 'project_get')).name).toBe('From outside');
    expect(env.studio.hub.info().external).toMatchObject({ lastClient: 'studio-test 1.0.0', projectId: made.open_project });
    // The chosen project is remembered for later requests from the same connection.
    const again = await connect(url, tokenOf(headers.Authorization));
    expect(parsed(await call(again, 'studio_list_projects')).open_project).toBe(made.open_project);
  });

  it('does not offer project switching to runs the studio starts itself', async () => {
    const project = (await env.studio.projects.list())[0]!;
    const role = await env.studio.library.builder();
    const grant = env.studio.hub.grant({ projectId: project.id, role, runId: 'r', actor: 'D' });
    const client = await connect(grant.url, grant.token);
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain('studio_open_project');
  });

  it('works through the stdio bridge used by Claude Desktop', async () => {
    const config = JSON.parse(await env.studio.clientSetup('claude-desktop')).mcpServers.gamegem;
    const client = new Client({ name: 'desktop-like', version: '1' });
    await client.connect(new StdioClientTransport({ command: config.command, args: config.args, env: { ...config.env } }));
    try {
      expect((await client.listTools()).tools.map((t) => t.name)).toContain('studio_list_projects');
      const reply = (await client.callTool({ name: 'studio_list_projects', arguments: {} })) as { content: { text: string }[] };
      expect(reply.content[0]!.text).toContain('From outside');
    } finally {
      await client.close();
    }
  });

  // In the application the bridge is run by the app's own program, so Node need not be installed.
  const electron = path.join(resourceRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
  it.skipIf(!existsSync(electron))('runs the bridge with the application’s own program', async () => {
    const config = JSON.parse(await env.studio.clientSetup('claude-desktop')).mcpServers.gamegem;
    const client = new Client({ name: 'desktop-electron', version: '1' });
    await client.connect(
      new StdioClientTransport({ command: electron, args: config.args, env: { ...config.env, ELECTRON_RUN_AS_NODE: '1' } }),
    );
    try {
      expect((await client.listTools()).tools.length).toBeGreaterThan(20);
    } finally {
      await client.close();
    }
  });

  it('writes setup text for each kind of client', async () => {
    const { url } = await entry();
    for (const kind of ['claude-code', 'codex', 'hermes'] as const) {
      const text = await env.studio.clientSetup(kind);
      expect(text).toContain(url);
      expect(text).toMatch(/Bearer [a-f0-9]{64}/);
    }
  });

  it('keeps the same key across restarts and drops old keys when replaced', async () => {
    const before = await entry();
    await enable(false);
    await expect(connect(env.studio.hub.url, tokenOf(before.headers.Authorization))).rejects.toThrow();
    await enable(true);
    expect((await entry()).headers.Authorization).toBe(before.headers.Authorization);
    await env.studio.newExternalToken();
    await expect(connect(before.url, tokenOf(before.headers.Authorization))).rejects.toThrow();
    const after = await entry();
    await connect(after.url, tokenOf(after.headers.Authorization));
  });

  it('explains a busy port and keeps the studio’s own tools working', async () => {
    const blocker = net.createServer();
    const busy = await freePort();
    await new Promise<void>((resolve) => blocker.listen(busy, '127.0.0.1', resolve));
    try {
      await enable(true, busy);
      const info = env.studio.hub.info();
      expect(info.running).toBe(true);
      expect(info.external.error).toContain(String(busy));
      expect(info.external.url).toBe('');
    } finally {
      blocker.close();
    }
  });
});
