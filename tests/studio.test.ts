/** Project rules, tool server security and tool permissions. */
import { promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveInside } from '../backend/files';
import { slugify } from '../backend/projects';
import { ipcSchemas } from '../shared/ipc';
import { call, connect, connectAs, parsed, temporaryStudio } from './helpers';

let env: Awaited<ReturnType<typeof temporaryStudio>>;
beforeAll(async () => (env = await temporaryStudio()));
afterAll(() => env?.close());

const create = (name: string) => env.studio.projects.create({ name, prompt: 'A game used for testing.', attachments: [] });
const task = (key: string, dependsOn: string[] = [], area = 'modeling' as const) => ({
  key, title: `Task ${key}`, area, description: 'Produce it and check it.', dependsOn,
});

describe('projects', () => {
  it('makes safe, unique folder names', async () => {
    expect(slugify('../..')).toBe('game-project');
    expect(slugify('CON')).toBe('game-con');
    const first = await create('Island: Day 1');
    const second = await create('Island: Day 1');
    expect([first.slug, second.slug]).toEqual(['island-day-1', 'island-day-1-2']);
  });

  it('refuses paths outside a project', () => {
    expect(() => resolveInside('C:\\p', '..\\secret')).toThrow();
    expect(() => resolveInside('C:\\p', 'D:\\secret')).toThrow();
    expect(resolveInside('C:\\p', 'a/b.png')).toBe(path.resolve('C:\\p', 'a/b.png'));
  });

  it('enforces task dependencies, evidence and acyclic plans', async () => {
    const { id } = await create('Plan');
    const [mesh, animation] = await env.studio.projects.createTasks(id, [task('mesh'), task('anim', ['mesh'])], 'Director');
    await expect(env.studio.projects.updateTask(id, animation!.id, { status: 'in_progress' }, 'A')).rejects.toThrow(/waiting/);
    await expect(env.studio.projects.updateTask(id, mesh!.id, { status: 'done' }, 'A')).rejects.toThrow(/note/);
    await expect(env.studio.projects.updateTask(id, mesh!.id, { artifacts: ['exports/none.fbx'] }, 'A')).rejects.toThrow(/does not exist/);
    await env.studio.projects.updateTask(id, mesh!.id, { status: 'done', note: 'Made and checked.' }, 'A');
    await env.studio.projects.updateTask(id, animation!.id, { status: 'in_progress' }, 'A');
    await expect(env.studio.projects.createTasks(id, [task('x', ['y']), task('y', ['x'])], 'D')).rejects.toThrow(/loop/);
    await expect(env.studio.projects.createTasks(id, [task('z', ['ghost'])], 'D')).rejects.toThrow(/unknown task/);
    await expect(env.studio.projects.createTasks(id, [task('mesh')], 'D')).rejects.toThrow(/already exists/);
    const project = await env.studio.projects.get(id);
    expect(project.tasks).toHaveLength(2);
    expect(project.stage).toBe('in_production');
  });

  it('does not lose updates made at the same time', async () => {
    const { id } = await create('Parallel');
    await Promise.all(Array.from({ length: 20 }, (_, i) => env.studio.projects.createTasks(id, [task(`p${i}`)], 'D')));
    expect((await env.studio.projects.get(id)).tasks).toHaveLength(20);
  });

  it('copies attachments into the project', async () => {
    const source = path.join(env.root, 'ref.txt');
    await fs.writeFile(source, 'tall red tower');
    const project = await env.studio.projects.create({ name: 'Refs', prompt: 'With a reference file.', attachments: [source, source] });
    expect(project.references.map((r) => r.name).sort()).toEqual(['ref-2.txt', 'ref.txt']);
  });
});

describe('tool server', () => {
  const request = (headers: Record<string, string>, method = 'POST') =>
    new Promise<number>((resolve, reject) => {
      const url = new URL(env.studio.hub.url);
      const outgoing = http.request({ host: url.hostname, port: url.port, path: url.pathname, method, headers }, (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      outgoing.on('error', reject);
      outgoing.end(method === 'POST' ? '{}' : undefined);
    });

  it('listens on loopback and rejects unauthorised, browser and rebinding requests', async () => {
    const { id } = await create('Security');
    const role = await env.studio.library.builder();
    const grant = env.studio.hub.grant({ projectId: id, role, runId: 'r', actor: 'D' });
    expect(grant.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const auth = { authorization: `Bearer ${grant.token}`, 'content-type': 'application/json' };
    expect(await request({})).toBe(401);
    expect(await request({ authorization: `Bearer ${'0'.repeat(64)}` })).toBe(401);
    expect(await request({ ...auth, origin: 'https://example.com' })).toBe(403);
    expect(await request({ ...auth, host: 'evil.example:80' })).toBe(403);
    expect(await request(auth, 'GET')).toBe(405);
    env.studio.hub.revoke(grant.token);
    expect(await request(auth)).toBe(401);
    await expect(connect(grant.url, grant.token)).rejects.toThrow();
  });

  it('gives the one agent every tool, bound to its own project', async () => {
    const mine = await create('Mine');
    const other = await create('Other');
    const first = (await connectAs(env.studio, mine.id)).client;
    const second = (await connectAs(env.studio, other.id)).client;
    const names = (await first.listTools()).tools.map((t) => t.name);
    for (const expected of ['project_create_tasks', 'blender_execute', 'unreal_start', 'unreal_create_player', 'unreal_play_test', 'unreal_package']) {
      expect(names).toContain(expected);
    }
    expect(parsed(await call(first, 'project_get')).name).toBe('Mine');
    expect(parsed(await call(second, 'project_get')).name).toBe('Other');
    const escape = await call(first, 'project_read_file', { path: '../other/project.json' });
    expect(escape.isError).toBe(true);
  });

  it('refuses tools outside a connection’s groups', async () => {
    const { id } = await create('Narrow');
    const role = { ...(await env.studio.library.builder()), toolGroups: ['project' as const] };
    const client = await connect(env.studio.hub.url, env.studio.hub.grant({ projectId: id, role, runId: 'r', actor: 'N' }).token);
    expect((await client.listTools()).tools.some((t) => t.name.startsWith('blender_'))).toBe(false);
    const hidden = await client.callTool({ name: 'blender_execute', arguments: { code: '1', label: 'x' } }).catch((e: Error) => ({ isError: true, message: e.message }));
    expect(hidden.isError).toBe(true);
  });

  it('plans through the tools and reports bad input', async () => {
    const { id } = await create('Planned');
    const { client } = await connectAs(env.studio, id);
    const spec = {
      title: 'T', summary: 'S', genre: 'G', perspective: 'P', coreLoop: 'L', objective: 'O',
      characters: [], environments: [], props: ['lantern'], mechanics: [], audio: [], interface: [], story: '', outOfScope: [],
    };
    expect((await call(client, 'project_set_specification', spec)).isError).toBeFalsy();
    const bad = await call(client, 'project_create_tasks', { tasks: [{ key: 'a', title: 'A', area: 'wizardry', description: 'd', dependsOn: [] }] }).catch(() => ({ isError: true }));
    expect(bad.isError).toBe(true);
    const made = parsed(await call(client, 'project_create_tasks', { tasks: [task('lantern')] }));
    expect(made).toHaveLength(1);
    const skills = parsed(await call(client, 'studio_list_skills'));
    expect(skills.map((s: { id: string }) => s.id)).toContain('3d-modeling');
    expect((await env.studio.projects.get(id)).spec!.props).toEqual(['lantern']);
  });

  it('hides Blender Python when the user turns it off', async () => {
    const { id } = await create('No python');
    const settings = await env.studio.settings.get();
    settings.permissions.allowBlenderPython = false;
    await env.studio.saveSettings(settings);
    const { client } = await connectAs(env.studio, id);
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain('blender_execute');
  });
});

describe('interface contract', () => {
  it('loads the builder’s instructions, tool groups and guides', async () => {
    const builder = await env.studio.library.builder();
    expect(builder.toolGroups).toEqual(['project', 'blender', 'unreal']);
    expect(builder.instructions).toContain('unreal_create_player');
    expect(builder.instructions).toContain('unreal_play_test');
    expect((await env.studio.library.skills()).length).toBeGreaterThanOrEqual(4);
  });

  it('rejects malformed requests', () => {
    expect(ipcSchemas['projects:get'].safeParse(['..']).success).toBe(false);
    expect(ipcSchemas['projects:create'].safeParse([{ name: '', prompt: 'short', attachments: [] }]).success).toBe(false);
    expect(ipcSchemas['overview:get'].safeParse(['extra']).success).toBe(false);
  });
});
