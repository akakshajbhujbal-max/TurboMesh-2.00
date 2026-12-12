/**
 * Project kinds, scope tiers, compact tools, the guided next step, 2D tools, and (when Blender is
 * installed) the no-agent model lab and the high-detail tools.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPrompt, PASSES_PER_CONVERSATION } from '../backend/agents/manager';
import { digest, scopeBrief } from '../backend/agents/scope';
import { detectBlender } from '../backend/detect';
import { nameFromPrompt } from '../backend/projects';
import { checkSvg, checkWebGame } from '../backend/web';
import type { ProjectKind } from '../shared/types';
import { interpretPrompt } from '../shared/prompt-model';
import { call, connect, makePng, parsed, temporaryStudio } from './helpers';

const blender = await detectBlender(process.env.GAMEGEM_BLENDER ?? '');

type Env = Awaited<ReturnType<typeof temporaryStudio>>;

async function connectKind(env: Env, projectId: string, kind: ProjectKind) {
  const role = await env.studio.library.role(kind, 'claude');
  const grant = env.studio.hub.grant({ projectId, role, runId: `run-${kind}`, actor: 'Test' });
  return connect(grant.url, grant.token);
}

describe('roles and guidance', () => {
  let env: Env;
  beforeAll(async () => (env = await temporaryStudio()));
  afterAll(() => env.close());

  it('gives each kind of project only the tools it needs', async () => {
    const { library } = env.studio;
    expect((await library.role('game3d')).toolGroups).toEqual(['project', 'blender', 'unreal']);
    expect((await library.role('model3d')).toolGroups).toEqual(['project', 'blender']);
    expect((await library.role('game2d')).toolGroups).toEqual(['project', 'web']);
    expect((await library.role('model2d')).toolGroups).toEqual(['project', 'web']);
    const modeler = await library.role('model3d');
    expect(modeler.instructions).toContain('blender_enhance');
    expect(modeler.instructions).not.toContain('unreal_start');
  });

  it('writes step by step instructions for agents that need them', async () => {
    const { library } = env.studio;
    const claude = await library.role('game3d', 'claude', 'auto');
    const codex = await library.role('game3d', 'codex', 'auto');
    const hermes = await library.role('model3d', 'hermes', 'auto');
    const custom = await library.role('game2d', 'custom', 'auto');
    expect(claude.instructions).not.toContain('[GUIDED MODE]');
    for (const role of [codex, hermes, custom]) {
      expect(role.instructions).toContain('[GUIDED MODE]');
      expect(role.instructions).toContain('project_next');
    }
    expect((await library.role('game3d', 'codex', 'compact')).instructions).not.toContain('[GUIDED MODE]');
    expect((await library.role('game3d', 'claude', 'guided')).instructions).toContain('[GUIDED MODE]');
    // The shared token-saving rules reach every agent.
    for (const role of [claude, codex]) expect(role.instructions).toContain('docs/bible.md');
  });

  it('ships the skills the instructions refer to', async () => {
    const ids = (await env.studio.library.skills()).map((s) => s.id);
    for (const id of ['high-detail-modeling', 'web-game-2d', 'sprite-art', 'long-games', '3d-modeling', 'unreal-development']) {
      expect(ids).toContain(id);
    }
  });
});

describe('scope and prompts', () => {
  const base = { assets: [], spec: null };
  it('turns length and quality into plans an agent can follow', () => {
    const short = scopeBrief({ kind: 'game3d', length: 'short', quality: 'standard' });
    const epic = scopeBrief({ kind: 'game2d', length: 'epic', quality: 'high' });
    expect(short).toContain('at most 12 tasks');
    expect(epic).toContain('data-driven');
    expect(epic).not.toContain('Model quality');
    expect(scopeBrief({ kind: 'model3d', length: 'long', quality: 'ultra' })).toContain('1.2M');
    expect(scopeBrief({ kind: 'model3d', length: 'long', quality: 'ultra' })).not.toContain('Length:');
  });

  it('sends the right first prompt, a digest to fresh conversations and a shorter one when resuming', () => {
    const fresh = buildPrompt({ ...base, tasks: [], kind: 'game3d', length: 'long', quality: 'high' }, '', false);
    expect(fresh).toContain('project_next');
    expect(fresh).toContain('Length: long');
    const task = (id: string, status: 'done' | 'pending') => ({
      id, title: `Task ${id}`, area: 'modeling' as const, description: '', dependsOn: [], status, notes: [], artifacts: [], createdAt: '', updatedAt: '',
    });
    const project = { ...base, tasks: [task('a', 'done'), task('b', 'pending')], kind: 'model3d' as const, length: 'standard' as const, quality: 'high' as const };
    const takeover = buildPrompt(project, 'Make it taller', false);
    expect(takeover).toContain('1 of 2 tasks done');
    expect(takeover).toContain('Task b');
    expect(takeover).toContain('Make it taller');
    const resumed = buildPrompt(project, '', true);
    expect(resumed.length).toBeLessThan(takeover.length);
    expect(resumed).not.toContain('Triangle targets');
    expect(buildPrompt(project, '', true, true)).toContain('call project_next, do exactly the step');
    expect(digest({ ...base, tasks: [] })).toBe('');
  });

  it('starts a fresh conversation after a few passes and names projects from their description', () => {
    expect(PASSES_PER_CONVERSATION).toBeGreaterThanOrEqual(2);
    expect(nameFromPrompt('A cozy third-person island game: collect three lanterns!')).toBe('A cozy third-person island game collect');
    expect(nameFromPrompt('   ')).toBe('Untitled');
  });
});

describe('compact tools and the next step', () => {
  let env: Env;
  let projectId = '';
  beforeAll(async () => {
    env = await temporaryStudio();
    projectId = (await env.studio.projects.create({ name: 'Long one', prompt: 'A long game in many chapters.', attachments: [], kind: 'game3d', length: 'long' })).id;
  });
  afterAll(() => env.close());

  it('walks an agent from specification to plan to work to review', async () => {
    const client = await connectKind(env, projectId, 'game3d');
    let next = parsed(await call(client, 'project_next'));
    expect(next.state).toBe('needs_specification');
    expect(next.example.title).toBeTruthy();
    await call(client, 'project_set_specification', {
      title: 'Long', summary: 's', genre: 'g', perspective: 'p', coreLoop: 'c', objective: 'o', characters: [], environments: [], props: [], mechanics: [], audio: [], interface: [], story: '', outOfScope: [],
    });
    next = parsed(await call(client, 'project_next'));
    expect(next.state).toBe('needs_plan');
    expect(next.instruction).toContain('6 chapters');
    await call(client, 'project_create_tasks', {
      tasks: [
        { key: 'a', title: 'Player', area: 'gameplay', milestone: 'Chapter 1', description: 'Walk and jump, tested.', dependsOn: [] },
        { key: 'b', title: 'Lantern', area: 'modeling', milestone: 'Chapter 1', description: 'A dense lantern.', dependsOn: ['a'] },
      ],
    });
    next = parsed(await call(client, 'project_next'));
    expect(next.state).toBe('work');
    expect(next.task.title).toBe('Player');
    expect(next.task.milestone).toBe('Chapter 1');
    expect(next.skills).toContain('unreal-development');
    const first = next.task.id;
    await call(client, 'project_update_task', { taskId: first, status: 'in_progress' });
    await call(client, 'project_update_task', { taskId: first, status: 'done', note: 'Played it.' });
    next = parsed(await call(client, 'project_next'));
    expect(next.task.title).toBe('Lantern');
    expect(next.skills).toEqual(expect.arrayContaining(['high-detail-modeling', '3d-modeling']));
    expect(next.tools).toContain('blender_enhance');
    const second = next.task.id;
    await call(client, 'project_update_task', { taskId: second, status: 'in_progress' });
    await call(client, 'project_update_task', { taskId: second, status: 'done', note: 'Looks right.' });
    next = parsed(await call(client, 'project_next'));
    expect(next.state).toBe('review');
    await client.close();
  });

  it('keeps project_get small for long plans and still reaches the detail', async () => {
    const client = await connectKind(env, projectId, 'game3d');
    const many = Array.from({ length: 80 }, (_, i) => ({
      key: `t${i}`, title: `Chapter task ${i}`, area: 'gameplay', milestone: `Chapter ${1 + (i % 8)}`,
      description: 'A fairly long description of what to build and how it will be checked. '.repeat(6), dependsOn: [],
    }));
    parsed(await call(client, 'project_create_tasks', { tasks: many }));
    const compact = await call(client, 'project_get');
    const full = await call(client, 'project_get', { view: 'full' });
    const compactSize = compact.content[0]!.text!.length;
    const fullSize = full.content[0]!.text!.length;
    expect(compactSize).toBeLessThan(fullSize * 0.5);
    const summary = parsed(compact);
    expect(summary.tasks).toHaveLength(82);
    expect(summary.tasks[0]).not.toHaveProperty('description');
    expect(summary.length).toBe('long');
    const one = parsed(await call(client, 'project_get', { task: summary.tasks[5].id }));
    expect(one.task.description).toContain('fairly long');
    expect((await call(client, 'project_get', { task: 'nope' })).isError).toBe(true);
    await client.close();
  });
});

describe('2D games and art', () => {
  let env: Env;
  let gameId = '';
  let artId = '';
  beforeAll(async () => {
    env = await temporaryStudio();
    gameId = (await env.studio.projects.create({ name: 'Fox', prompt: 'A 2D platformer about a fox.', attachments: [], kind: 'game2d' })).id;
    artId = (await env.studio.projects.create({ name: 'Icons', prompt: 'Potion icons for a game.', attachments: [], kind: 'model2d' })).id;
  });
  afterAll(() => env.close());

  const GOOD = `<!doctype html><html><body><canvas id="game" width="320" height="180"></canvas><script src="game.js"></script></body></html>`;

  it('writes, checks and refuses unsafe game files', async () => {
    const client = await connectKind(env, gameId, 'game2d');
    expect((await call(client, 'web_check')).isError).toBe(true);
    await call(client, 'web_write_file', { path: 'index.html', content: GOOD });
    const missing = parsed(await call(client, 'web_check'));
    expect(missing.problems[0].message).toContain('game.js');
    await call(client, 'web_write_file', { path: 'game.js', content: 'const x = ;' });
    expect(parsed(await call(client, 'web_check')).problems[0].message).toContain('Syntax error');
    await call(client, 'web_write_file', { path: 'game.js', content: 'import a from "b";' });
    expect(parsed(await call(client, 'web_check')).problems[0].message).toContain('classic scripts');
    await call(client, 'web_write_file', { path: 'game.js', content: 'const c = document.getElementById("game").getContext("2d"); c.fillRect(0, 0, 10, 10);' });
    const ok = parsed(await call(client, 'web_check'));
    expect(ok.ok).toBe(true);
    expect(parsed(await call(client, 'web_list_files')).files.map((f: { path: string }) => f.path).sort()).toEqual(['game.js', 'index.html']);
    expect((await call(client, 'web_write_file', { path: '../escape.js', content: 'x' })).isError).toBe(true);
    expect((await call(client, 'web_write_file', { path: 'run.exe', content: 'x' })).isError).toBe(true);
    // Loading from the internet is refused because the game must run offline.
    await call(client, 'web_write_file', { path: 'index.html', content: GOOD.replace('game.js', 'https://cdn.example.com/lib.js') });
    expect(JSON.stringify(parsed(await call(client, 'web_check')).problems)).toContain('internet');
    // No browser is attached in tests, and the tool says so instead of pretending.
    const shot = await call(client, 'web_screenshot');
    expect(shot.isError).toBe(true);
    expect(shot.content[0]!.text).toContain('not available');
    await client.close();
  });

  it('saves SVG art as an asset, copies it into a 2D game, and refuses scripts', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="20" fill="#c33"/></svg>';
    const artist = await connectKind(env, artId, 'model2d');
    const saved = parsed(await call(artist, 'sprite_save', { name: 'Potion red', svg }));
    expect(saved.saved).toBe(true);
    const asset = (await env.studio.projects.get(artId)).assets[0]!;
    expect(asset.category).toBe('sprite');
    expect(asset.files.map((f) => f.path)).toContain('exports/Potion_red/Potion_red.svg');
    const evil = await call(artist, 'sprite_save', { name: 'Bad', svg: svg.replace('<circle', '<script>alert(1)</script><circle') });
    expect(evil.isError).toBe(true);
    await artist.close();

    const game = await connectKind(env, gameId, 'game2d');
    await call(game, 'sprite_save', { name: 'Fox', svg });
    const directory = await env.studio.projects.directory(gameId);
    expect(await fs.readFile(path.join(directory, 'web', 'assets', 'Fox.svg'), 'utf8')).toContain('<circle');
    await game.close();
  });

  it('copies an image the person attached into the game, and refuses other file types', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const picture = path.join(env.root, 'hero sprite.png');
    const notes = path.join(env.root, 'notes.txt');
    await fs.writeFile(picture, png);
    await fs.writeFile(notes, 'x');
    await env.studio.projects.addReferences(gameId, [picture, notes]);
    const client = await connectKind(env, gameId, 'game2d');
    const copied = parsed(await call(client, 'web_import_reference', { path: 'references/hero sprite.png', as: 'hero' }));
    expect(copied.use).toBe('assets/hero.png');
    const directory = await env.studio.projects.directory(gameId);
    expect((await fs.readFile(path.join(directory, 'web', 'assets', 'hero.png'))).length).toBe(png.length);
    expect((await call(client, 'web_import_reference', { path: 'references/notes.txt' })).isError).toBe(true);
    expect((await call(client, 'web_import_reference', { path: '../x.png' })).isError).toBe(true);
    await client.close();
  });

  it('checks SVG and game folders directly', async () => {
    expect(checkSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>').ok).toBe(true);
    expect(checkSvg('<svg viewBox="0 0 1 1"></svg>').problems.join()).toContain('xmlns');
    expect(checkSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><image href="https://x.test/a.png"/></svg>').ok).toBe(false);
    expect(checkSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" onload="x()"></svg>').ok).toBe(false);
    const empty = await fs.mkdtemp(path.join(env.root, 'empty-'));
    expect((await checkWebGame(empty)).problems[0]!.message).toContain('index.html');
  });

  it('does not offer Unreal or Blender to 2D agents', async () => {
    const client = await connectKind(env, gameId, 'game2d');
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['web_write_file', 'sprite_save', 'project_next']));
    expect(names.some((n) => n.startsWith('unreal_') || n.startsWith('blender_'))).toBe(false);
    await client.close();
  });
});

describe.skipIf(!blender.found)(`model lab and high-detail tools (Blender ${blender.version || 'not installed'})`, () => {
  let env: Env;
  let projectId = '';
  beforeAll(async () => {
    env = await temporaryStudio();
    const settings = await env.studio.settings.get();
    settings.blender.executable = blender.path;
    await env.studio.saveSettings(settings);
    projectId = (await env.studio.projects.create({ name: 'Lab', prompt: 'Models from recipes.', attachments: [], kind: 'model3d', quality: 'standard' })).id;
  });
  afterAll(() => env.close());

  it('lists the recipes with their settings', async () => {
    const templates = await env.studio.modelLab.templates(projectId);
    expect(templates.map((t) => t.id).sort()).toEqual(['barrel', 'chest', 'column', 'crate', 'lantern', 'mushroom', 'rock', 'sword', 'vase']);
    const barrel = templates.find((t) => t.id === 'barrel')!;
    expect(barrel.params.find((p) => p.key === 'height')).toMatchObject({ type: 'number', min: 0.4 });
    expect(barrel.params.find((p) => p.key === 'wood')!.options).toContain('oak');
  }, 120_000);

  it('builds, checks, exports and records a dense model without an agent, and keeps the old version', async () => {
    const asset = await env.studio.modelLab.generate(projectId, { template: 'vase', params: { style: 'urn', height: 0.5 }, seed: 3, quality: 'standard', name: 'Test urn' });
    expect(asset.category).toBe('prop');
    expect(asset.technical?.passed).toBe(true);
    expect(asset.technical?.stats.triangles as number).toBeGreaterThan(5000);
    expect(asset.recipe).toMatchObject({ template: 'vase', seed: 3, quality: 'standard' });
    const paths = asset.files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(['exports/Test_urn/Test_urn.fbx', 'exports/Test_urn/Test_urn.glb']));
    expect(paths.some((p) => p.includes('T_Test_urn_BaseColor'))).toBe(true);
    const directory = await env.studio.projects.directory(projectId);
    // A second build under the same name replaces the asset and archives what it replaced.
    const again = await env.studio.modelLab.generate(projectId, { template: 'vase', params: { style: 'bottle' }, seed: 4, quality: 'standard', name: 'Test urn' });
    expect(again.id).toBe(asset.id);
    const history = await fs.readdir(path.join(directory, 'exports', 'Test_urn', 'history'));
    expect(history.length).toBe(1);
    expect((await env.studio.projects.get(projectId)).assets).toHaveLength(1);
  }, 240_000);

  it('lets the person attach their own 3D model for the agent to import and use', async () => {
    const directory = await env.studio.projects.directory(projectId);
    // The vase built above stands in for a model made elsewhere.
    await env.studio.projects.addReferences(projectId, [path.join(directory, 'exports', 'Test_urn', 'Test_urn.glb')]);
    const client = await connectKind(env, projectId, 'model3d');
    const listed = parsed(await call(client, 'project_get'));
    const reference = listed.references.find((r: { name: string }) => r.name === 'Test_urn.glb');
    expect(reference).toMatchObject({ type: 'model', use: 'blender_import_model' });
    const first = parsed(await call(client, 'project_next'));
    expect(first.instruction).toContain('blender_import_model');
    const imported = parsed(await call(client, 'blender_import_model', { path: 'references/Test_urn.glb', name: 'Hero' }));
    expect(imported.collection).toBe('Hero');
    expect(imported.meshes).toBeGreaterThanOrEqual(1);
    expect(imported.triangles).toBeGreaterThan(1000);
    expect(imported.dimensions_m[2]).toBeGreaterThan(0.1);
    const scene = parsed(await call(client, 'blender_scene'));
    expect(JSON.stringify(scene)).toContain('Hero');
    expect((await call(client, 'blender_import_model', { path: '../../outside.glb' })).isError).toBe(true);
    expect((await call(client, 'blender_import_model', { path: 'references/missing.glb' })).isError).toBe(true);
    const prompt = buildPrompt({ ...(await env.studio.projects.get(projectId)), tasks: [] }, '', false);
    expect(prompt).toContain('references/Test_urn.glb');
    await client.close();
  }, 240_000);

  it('reads a description into a recipe and its settings, and refuses what it cannot', async () => {
    const templates = await env.studio.modelLab.templates(projectId);
    const read = (text: string) => {
      const result = interpretPrompt(text, templates);
      if (!result.ok) throw new Error(result.reason);
      return result.value;
    };
    const barrel = read('a tall weathered oak barrel with four iron hoops, very detailed');
    expect(barrel.template).toBe('barrel');
    expect(barrel.params).toMatchObject({ wood: 'oak', hoops: 4 });
    expect(Number(barrel.params.height)).toBeGreaterThan(1.1);
    expect(barrel.quality).toBe('high');
    const rock = read('a 2 m wide mossy boulder');
    expect(rock).toMatchObject({ template: 'rock', params: { size: 2, stone: 'mossy', style: 'boulder' } });
    expect(read('a slim cobalt blue bottle').params).toMatchObject({ style: 'bottle', glaze: 'cobalt' });
    expect(read('a golden dagger').params).toMatchObject({ style: 'dagger', fittings: 'gold' });
    const chest = read('a 30 cm treasure chest without a lock');
    expect(chest.template).toBe('chest');
    expect(chest.params).toMatchObject({ width: 0.4, lock: 0 });
    expect(read('an ultra detailed column, 6 feet tall').quality).toBe('ultra');
    expect(read('three mushrooms').params.clusters).toBe(3);
    const none = interpretPrompt('a fire breathing dragon', templates);
    expect(none.ok).toBe(false);
    expect(!none.ok && none.reason).toContain('From image');
    expect(interpretPrompt('', templates).ok).toBe(false);
  }, 120_000);

  it('builds models from a picture with no agent: revolve, inflate and relief', async () => {
    const directory = await env.studio.projects.directory(projectId);
    const bottle = makePng(120, 180, (x, y) => {
      const half = y < 20 ? -1 : y < 45 ? 12 : y < 65 ? 12 + (y - 45) * 1.6 : y < 165 ? 44 : y < 172 ? 44 - (y - 165) * 4 : -1;
      return Math.abs(x - 60) < half ? [40 + y, 90, 200 - y, 255] : [255, 255, 255, 255];
    });
    // A five-lobed shape on a transparent background.
    const lobes = makePng(160, 160, (x, y) => {
      const dx = x - 80, dy = y - 80, r = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
      return r < 38 + 30 * Math.abs(Math.cos(2.5 * a)) ? [240, 150 + (y % 60), 40, 255] : [0, 0, 0, 0];
    });
    await fs.writeFile(path.join(directory, 'references', 'bottle.png'), bottle);
    await fs.writeFile(path.join(directory, 'references', 'lobes.png'), lobes);
    await fs.writeFile(path.join(directory, 'references', 'blank.png'), makePng(40, 40, () => [255, 255, 255, 255]));
    const base = { depth: 0.2, roundness: 0.7, quality: 'standard' as const };

    const turned = await env.studio.modelLab.fromImage(projectId, { ...base, image: 'references/bottle.png', method: 'revolve', height: 0.4, name: 'Pic bottle' });
    expect(turned.technical?.passed).toBe(true);
    expect(turned.origin).toContain('revolve');
    expect(turned.technical?.stats.triangles as number).toBeGreaterThan(2000);
    expect(String(turned.technical?.stats.dimensions_m).split(' x ').map(Number)[2]).toBeCloseTo(0.4, 1);
    expect(turned.files.some((f) => f.path.includes('T_Pic_bottle_BaseColor'))).toBe(true);

    const puffy = await env.studio.modelLab.fromImage(projectId, { ...base, image: 'references/lobes.png', method: 'inflate', height: 0.5, depth: 0.12, name: 'Pic lobes' });
    expect(puffy.technical?.passed).toBe(true);
    const size = String(puffy.technical?.stats.dimensions_m).split(' x ').map(Number);
    expect(size[2]).toBeCloseTo(0.5, 1);
    expect(size[1]).toBeLessThan(0.14);
    expect(size[1]).toBeGreaterThan(0.03);

    const slab = await env.studio.modelLab.fromImage(projectId, { ...base, image: 'references/bottle.png', method: 'relief', height: 0.3, depth: 0.05, name: 'Pic relief' });
    expect(slab.technical?.passed).toBe(true);

    await expect(env.studio.modelLab.fromImage(projectId, { ...base, image: 'references/blank.png', method: 'inflate', height: 1, name: 'Nothing' })).rejects.toThrow(/No subject/);
    await expect(env.studio.modelLab.fromImage(projectId, { ...base, image: 'references/../../x.png', method: 'inflate', height: 1, name: 'Escape' })).rejects.toThrow();
  }, 360_000);

  it('gives agents the same picture tool', async () => {
    const client = await connectKind(env, projectId, 'model3d');
    const built = parsed(await call(client, 'blender_model_from_image', { image: 'references/lobes.png', method: 'inflate', name: 'Agent lobes', height: 0.4, quality: 'standard' }));
    expect(built.triangles).toBeGreaterThan(2000);
    expect(built.method).toBe('inflate');
    expect((await call(client, 'blender_model_from_image', { image: 'references/nope.png', method: 'inflate', name: 'x' })).isError).toBe(true);
    await client.close();
  }, 240_000);

  it('gives agents the same tools: build a template, make a mesh denser, and render it', async () => {
    const client = await connectKind(env, projectId, 'model3d');
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['blender_enhance', 'blender_build_template', 'blender_templates']));
    expect(names.some((n) => n.startsWith('unreal_'))).toBe(false);
    const built = parsed(await call(client, 'blender_build_template', { template: 'crate', name: 'Agent crate', quality: 'standard' }));
    expect(built.triangles).toBeGreaterThan(5000);
    expect(built.params.planks).toBe(4);

    await call(client, 'blender_execute', {
      label: 'A plain slab',
      code: "import bmesh\nm = bpy.data.meshes.new('Slab'); bm = bmesh.new()\nbmesh.ops.create_cube(bm, size=1.0); bm.to_mesh(m); bm.free()\nobj = bpy.data.objects.new('Slab', m); bpy.context.scene.collection.objects.link(obj)\nresult = br.triangles(obj)",
    });
    const enhanced = parsed(await call(client, 'blender_enhance', { object_name: 'Slab', subdivisions: 3, bevel_width: 0.03, displace_strength: 0.004 }));
    expect(enhanced.triangles_before).toBe(12);
    expect(enhanced.triangles_after).toBeGreaterThan(5000);
    const tooMuch = await call(client, 'blender_enhance', { object_name: 'Slab', subdivisions: 5, bevel_width: 0.03 });
    expect(tooMuch.isError).toBe(true);
    expect(tooMuch.content[0]!.text).toContain('roughly');
    const render = await call(client, 'blender_render_views', { targets: ['Slab'], views: ['three_quarter'], size: 256 });
    expect(render.content.some((c) => c.type === 'image')).toBe(true);
    await client.close();
  }, 240_000);
});

