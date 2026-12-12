/**
 * Development only: a sample studio bridge so the interface can be opened in an ordinary browser
 * (`npx vite`) and designed without Electron. Imported only when import.meta.env.DEV is true.
 */
import { devFiles } from './api';
import type { Asset, ModelTemplate, ProjectDetail, ProjectSummary, Run, Settings, StampedAgentEvent, Task } from '../../shared/types';

const now = Date.now();
const iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

const summary = (id: string, name: string, kind: ProjectSummary['kind'], prompt: string, tasks: Task[], assets = 0): ProjectSummary => {
  const counts = { pending: 0, in_progress: 0, blocked: 0, done: 0, failed: 0 };
  for (const t of tasks) counts[t.status] += 1;
  return {
    id, name, slug: id, prompt, directory: `C:\\Projects\\${id}`, createdAt: iso(300), updatedAt: iso(2), sessions: { claude: 's1' }, kind,
    length: 'long', quality: 'high', stage: tasks.length ? 'in_production' : 'new', taskCounts: counts, assetCount: assets,
  };
};

const task = (id: string, title: string, area: Task['area'], status: Task['status'], milestone: string): Task => ({
  id, title, area, status, milestone, description: '', dependsOn: [], notes: [], artifacts: [], createdAt: iso(200), updatedAt: iso(5),
});

const tasks: Task[] = [
  task('t1', 'Set up Unreal and the playable base', 'gameplay', 'done', 'Chapter 1: The Shore'),
  task('t2', 'Model the lantern', 'modeling', 'done', 'Chapter 1: The Shore'),
  task('t3', 'Build the island level', 'environment', 'in_progress', 'Chapter 1: The Shore'),
  task('t4', 'Lantern pickup and beacon logic', 'gameplay', 'pending', 'Chapter 1: The Shore'),
  task('t5', 'Cave system and dialogue', 'story', 'pending', 'Chapter 2: The Caves'),
  task('t6', 'Package for Windows', 'packaging', 'pending', 'Polish'),
];

const asset = (id: string, name: string, category: Asset['category'], recipe?: Asset['recipe']): Asset => ({
  id, name, category, createdAt: iso(60), updatedAt: iso(10),
  files: category === 'sprite'
    ? [{ path: `exports/${name}/${name}.svg`, kind: 'image' }, { path: `exports/${name}/${name}.png`, kind: 'image' }]
    : [{ path: `exports/${name}/${name}.fbx`, kind: 'model' }, { path: `exports/${name}/${name}.glb`, kind: 'preview-model' }, { path: `renders/${name}.png`, kind: 'image' }],
  technical: category === 'sprite' ? null : {
    passed: true, category, issues: [{ severity: 'warning', code: 'ngons', object: null, message: '14 faces have more than four sides.' }],
    stats: { meshes: 1, triangles: 193536, base_triangles: 193536, triangle_budget: 250000, materials: 1, dimensions_m: '0.681 x 0.681 x 0.899' }, checkedAt: iso(10),
  },
  roundTrip: category === 'sprite' ? null : { passed: true },
  recipe,
  visual: { status: 'approved', by: 'Claude', note: 'Staves, hoops and grain read clearly from every angle.' },
});

const assets: Asset[] = [
  asset('a1', 'Barrel', 'prop', { template: 'barrel', params: { height: 0.9 }, seed: 5, quality: 'high' }),
  asset('a2', 'Lantern', 'prop'),
  asset('a3', 'Potion_Red', 'sprite'),
];

const projects: ProjectSummary[] = [
  summary('lantern-isle', 'Lantern isle', 'game3d', 'A cozy third-person island game: collect three lanterns and light the beacon', tasks, 2),
  summary('tavern-props', 'Tavern props', 'model3d', 'A set of five medieval tavern props, very detailed', [], 3),
  summary('fox-run', 'Fox run', 'game2d', 'A pixel-art platformer where a fox collects stars', []),
  summary('potion-icons', 'Potion icons', 'model2d', 'Eight fantasy potion icons in a glossy style', []),
];

const detail = (id: string): ProjectDetail => {
  const base = projects.find((p) => p.id === id) ?? projects[0]!;
  return { ...base, spec: null, tasks: id === 'lantern-isle' ? tasks : [], assets: id === 'lantern-isle' || id === 'tavern-props' ? assets : [], references: [] };
};

const ev = (minutesAgo: number, event: Record<string, unknown>) => ({ at: iso(minutesAgo), ...event }) as StampedAgentEvent;
const tool = (minutesAgo: number, id: string, name: string, input: object, output = 'ok', isError = false, running = false): StampedAgentEvent[] => [
  ev(minutesAgo, { kind: 'tool_start', callId: id, name: `mcp__gamegem__${name}`, input: JSON.stringify(input) }),
  ...(running ? [] : [ev(minutesAgo, { kind: 'tool_end', callId: id, name: `mcp__gamegem__${name}`, output, isError })]),
];

const events: StampedAgentEvent[] = [
  ev(40, { kind: 'user', text: 'A cozy third-person island game: collect three lanterns and light the beacon' }),
  ev(39, { kind: 'message', text: 'I will start with the game design, then a plan with a playable base first.' }),
  ...tool(39, 'a1', 'project_next', {}),
  ...tool(38, 'a2', 'project_set_specification', { title: 'Lantern Isle' }),
  ...tool(37, 'a3', 'project_create_tasks', { tasks: [] }),
  ev(36.5, {
    kind: 'question',
    id: 'q_0000000000000001',
    text: 'How big should the island be?\n\nIt changes how much walking there is between the three lanterns.',
    options: ['Small, about 150 m across', 'Medium, about 400 m across', 'Large, about 1 km across'],
  }),
  ev(36.2, { kind: 'answer', id: 'q_0000000000000001', text: 'Medium, about 400 m across', answered: true }),
  ev(36, { kind: 'message', text: 'Plan is in. Starting Unreal and creating the player.' }),
  ...tool(35, 'b1', 'unreal_start', {}),
  ...tool(30, 'b2', 'unreal_create_player', {}),
  ...tool(28, 'b3', 'unreal_play_test', { steps: [] }, 'Moved 4.2 m forward, jump height 1.1 m'),
  ev(20, { kind: 'message', text: 'The player moves and jumps correctly. Modelling the lantern in Blender.' }),
  ...tool(19, 'c1', 'blender_execute', { label: 'Building the lantern cage', code: 'import bpy' }),
  ...tool(15, 'c2', 'blender_enhance', { object_name: 'Lantern', subdivisions: 2 }, '{"triangles_after": 81504}'),
  ...tool(12, 'c3', 'blender_render_views', { views: ['three_quarter'] }, 'Failed: nothing visible to render', true),
  ...tool(11, 'c4', 'blender_render_views', { views: ['three_quarter'] }),
  ev(6, { kind: 'message', text: 'The lantern looks right: 81k triangles, clean glass panes. Exporting and importing it into Unreal.' }),
  ...tool(5, 'd1', 'blender_export_asset', { name: 'Lantern' }),
  ...tool(1, 'd2', 'blender_execute', { label: 'Placing lanterns across the island', code: 'x' }, '', false, true),
];

const run: Run = { id: 'run-1', projectId: 'lantern-isle', agentId: 'claude', untilDone: true, status: 'running', sessionId: 's1', startedAt: iso(40), endedAt: null, error: null };

const settings: Settings = {
  projectsDir: 'C:\\Users\\you\\The Game Gem Projects', activeAgent: 'claude', guidance: 'auto',
  agents: { claude: { executable: '', model: '', baseUrl: '' }, codex: { executable: '', model: '', baseUrl: '' }, hermes: { executable: '', model: '', baseUrl: '' }, custom: { executable: '', model: '', baseUrl: '' } },
  custom: { apiFormat: 'openai', vision: true },
  remote: { enabled: false, hostname: '', port: 47616, mode: 'managed', allowBlenderPython: false },
  permissions: { allowBlenderPython: true, allowShell: false, codexSandbox: 'workspace-write' },
  blender: { executable: '' }, unreal: { engineDir: '', hidden: false, attachUrl: '', noticeAccepted: true }, external: { enabled: false, port: 47615 },
};

const tool_ = (found: boolean, version = '') => ({ found, path: found ? 'C:\\tool' : '', version, detail: found ? '' : 'Not found' });
const environment = {
  agents: [
    { id: 'claude', name: 'Claude Code', ...tool_(true, '2.1.330'), support: 'Tested with the studio.', signedIn: true, signInHelp: '' },
    { id: 'codex', name: 'Codex CLI', ...tool_(false), support: 'Written from its documentation.', signedIn: null, signInHelp: '' },
    { id: 'hermes', name: 'Hermes Agent', ...tool_(false), support: 'Written from its documentation.', signedIn: null, signInHelp: '' },
    { id: 'custom', name: 'Your own model', ...tool_(false), support: '', signedIn: null, signInHelp: '' },
  ],
  blender: tool_(true, '5.2.0'), unreal: tool_(true, '5.8.4'), cppToolchain: tool_(false),
  hardware: { os: 'Windows 11', cpu: 'x', threads: 16, memoryGb: 31, gpu: 'RTX' }, checkedAt: iso(0),
};

const param = (key: string, label: string, min: number, max: number, def: number) => ({ key, label, type: 'number' as const, min, max, step: (max - min) / 100, default: def });
const choice = (key: string, label: string, options: string[]) => ({ key, label, type: 'choice' as const, options, default: options[0]! });
const templates: ModelTemplate[] = [
  ['vase', 'Vase and urn', 'prop'], ['rock', 'Rock and boulder', 'environment'], ['crate', 'Wooden crate', 'prop'], ['barrel', 'Barrel', 'prop'],
  ['chest', 'Treasure chest', 'prop'], ['column', 'Classical column', 'environment'], ['sword', 'Sword', 'weapon'], ['mushroom', 'Mushroom cluster', 'environment'], ['lantern', 'Lantern', 'prop'],
].map(([id, title, category]) => ({
  id: id!, title: title!, category: category as ModelTemplate['category'], description: 'A dense, textured model built from code. Adjust it below.',
  params: [param('height', 'Height (m)', 0.2, 2, 0.9), param('detail', 'Detail', 0, 10, 5), choice('wood', 'Wood', ['oak', 'pine', 'walnut'])],
}));

type Handler = (...args: any[]) => unknown;
const handlers: Record<string, Handler> = {
  'overview:get': () => ({ projects, activity: [], runs: [run] }),
  'settings:get': () => settings,
  'environment:detect': () => environment,
  'projects:get': (id: string) => detail(id),
  'projects:files': () => [{ path: 'web/index.html', bytes: 1200, group: 'source' }],
  'runs:list': () => [run],
  'runs:events': () => events,
  'models:templates': () => templates,
  'models:list': () => ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  'agents:select': (agentId: string, model: string) => {
    settings.activeAgent = agentId as Settings['activeAgent'];
    settings.agents[agentId as Settings['activeAgent']].model = model;
    return settings;
  },
  'questions:pending': () => [],
  'questions:answer': () => true,
  'secrets:status': () => ({ claude: { saved: false, origin: '' }, codex: { saved: false, origin: '' }, custom: { saved: false, origin: '' }, cloudflare: { saved: false, origin: '' } }),
};

// To preview a real model, put a GLB at desktop/renderer/dev-assets/Barrel.glb (not shipped) and it is served here.
devFiles.url = (_project, path) => (path.endsWith('Barrel.glb') ? '/dev-assets/Barrel.glb' : null);

(window as unknown as { studio: unknown }).studio = {
  invoke: async (channel: string, ...args: unknown[]) => {
    const handler = handlers[channel];
    if (!handler) return { ok: false, error: `The sample bridge has no "${channel}".` };
    return { ok: true, value: handler(...args) };
  },
  onEvent: () => () => undefined,
};


