/**
 * Project state. This class is the only writer of project files, so agents working through the
 * MCP hub and the interface never overwrite one another.
 */
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  TASK_AREAS,
  type ActivityEntry,
  type Asset,
  type GameSpec,
  type ProjectDetail,
  type GameLength,
  type ModelQuality,
  type ProjectFile,
  type ProjectKind,
  type ProjectMeta,
  type ProjectStage,
  type ProjectSummary,
  type ReferenceFile,
  type TaskArea,
  type Task,
  type TaskStatus,
} from '../shared/types';
import { exists, KeyedQueue, newId, now, readJson, resolveInside, toPosix, writeJson } from './files';

const PROJECT_FOLDERS = ['state', 'references', 'blender', 'renders', 'exports', 'audio', 'unreal', 'builds', 'web', 'docs'];

export interface NewProject {
  /** Empty: named from the first words of the description. */
  name: string;
  prompt: string;
  attachments: string[];
  kind?: ProjectKind;
  length?: GameLength;
  quality?: ModelQuality;
}

/** A readable name from a description, for projects the user did not name. */
export function nameFromPrompt(prompt: string): string {
  const words = prompt
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 6)
    .join(' ')
    .replace(/[^\p{L}\p{N} '-]+/gu, '')
    .trim();
  const title = words.length > 48 ? words.slice(0, 48).trim() : words;
  return title ? title.charAt(0).toUpperCase() + title.slice(1) : 'Untitled';
}

export interface NewTask {
  /** Temporary name other tasks in the same request may depend on. */
  key: string;
  title: string;
  area: TaskArea;
  milestone?: string;
  description: string;
  dependsOn: string[];
}

export interface TaskChange {
  status?: TaskStatus;
  note?: string;
  artifacts?: string[];
}

export function slugify(name: string): string {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  // Windows reserves these device names even with an extension.
  if (!slug || /^(con|prn|aux|nul|com\d|lpt\d)$/.test(slug)) return `game-${slug || 'project'}`;
  return slug;
}

export function dependenciesMet(task: Task, all: Task[]): boolean {
  return task.dependsOn.every((dependency) => all.find((t) => t.id === dependency)?.status === 'done');
}

export class ProjectStore extends EventEmitter {
  private readonly queue = new KeyedQueue();
  /** id -> directory, rebuilt by list(). */
  private readonly directories = new Map<string, string>();

  constructor(private readonly projectsDir: () => Promise<string>) {
    super();
  }

  private changed(projectId: string): void {
    this.emit('changed', projectId);
  }

  async create(input: NewProject): Promise<ProjectDetail> {
    const root = await this.projectsDir();
    await fs.mkdir(root, { recursive: true });
    const displayName = input.name.trim() || nameFromPrompt(input.prompt);
    const base = slugify(displayName);
    let slug = base;
    for (let n = 2; await exists(path.join(root, slug)); n += 1) slug = `${base}-${n}`;
    const directory = path.join(root, slug);
    await fs.mkdir(directory);
    for (const folder of PROJECT_FOLDERS) await fs.mkdir(path.join(directory, folder));
    const meta: ProjectMeta = {
      id: newId('prj'),
      name: displayName,
      slug,
      prompt: input.prompt.trim(),
      directory,
      createdAt: now(),
      updatedAt: now(),
      sessions: {},
      kind: input.kind ?? 'game3d',
      length: input.length ?? 'standard',
      quality: input.quality ?? 'high',
    };
    await writeJson(path.join(directory, 'project.json'), meta);
    this.directories.set(meta.id, directory);
    await this.addReferences(meta.id, input.attachments);
    await this.log(meta.id, 'You', `Created the project "${meta.name}".`);
    this.changed(meta.id);
    return this.get(meta.id);
  }

  async list(): Promise<ProjectSummary[]> {
    const root = await this.projectsDir();
    let entries;
    try {
      entries = await fs.readdir(root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const result: ProjectSummary[] = [];
    this.directories.clear();
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const directory = path.join(root, entry.name);
      let meta: ProjectMeta | null;
      try {
        meta = await readJson<ProjectMeta | null>(path.join(directory, 'project.json'), null);
      } catch (error) {
        console.error(`Skipping unreadable project in ${directory}:`, error);
        continue;
      }
      if (!meta?.id) continue;
      meta = withDefaults(meta);
      meta.directory = directory;
      this.directories.set(meta.id, directory);
      result.push(this.summarise(meta, await this.readTasks(directory), await this.readAssets(directory)));
    }
    return result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async directory(projectId: string): Promise<string> {
    let found = this.directories.get(projectId);
    if (!found || !(await exists(path.join(found, 'project.json')))) {
      await this.list();
      found = this.directories.get(projectId);
    }
    if (!found) throw new Error('That project no longer exists.');
    return found;
  }

  async meta(projectId: string): Promise<ProjectMeta> {
    const directory = await this.directory(projectId);
    const meta = await readJson<ProjectMeta | null>(path.join(directory, 'project.json'), null);
    if (!meta) throw new Error('That project no longer exists.');
    return { ...withDefaults(meta), directory };
  }

  /** Changes how long a game should be, or how dense models should be, for later passes. */
  async setScope(projectId: string, scope: { length: GameLength; quality: ModelQuality }): Promise<void> {
    await this.queue.run(projectId, async () => {
      const meta = await this.meta(projectId);
      await writeJson(path.join(meta.directory, 'project.json'), { ...meta, ...scope, updatedAt: now() });
    });
    this.changed(projectId);
  }

  async get(projectId: string): Promise<ProjectDetail> {
    const meta = await this.meta(projectId);
    const tasks = await this.readTasks(meta.directory);
    const assets = await this.readAssets(meta.directory);
    return {
      ...this.summarise(meta, tasks, assets),
      spec: await readJson<GameSpec | null>(this.state(meta.directory, 'spec.json'), null),
      tasks,
      assets,
      references: await this.references(meta.directory),
    };
  }

  async setSession(projectId: string, key: string, sessionId: string): Promise<void> {
    await this.queue.run(projectId, async () => {
      const meta = await this.meta(projectId);
      meta.sessions[key] = sessionId;
      meta.updatedAt = now();
      await writeJson(path.join(meta.directory, 'project.json'), meta);
    });
  }

  /** Copies files into references/. Returns their project paths, which may differ from the file names if those were taken. */
  async addReferences(projectId: string, sources: string[]): Promise<string[]> {
    if (!sources.length) return [];
    const stored: string[] = [];
    const directory = await this.directory(projectId);
    await this.queue.run(projectId, async () => {
      for (const source of sources) {
        const info = await fs.stat(source);
        if (!info.isFile()) throw new Error(`Not a file: ${source}`);
        // 3D models are routinely large; everything else stays small.
        const limit = ['.glb', '.gltf', '.fbx', '.obj', '.blend', '.bin', '.stl', '.ply'].includes(path.extname(source).toLowerCase()) ? 500 : 50;
        if (info.size > limit * 1024 * 1024) throw new Error(`Attachment is larger than ${limit} MB: ${path.basename(source)}`);
        const parsed = path.parse(source);
        let name = parsed.base;
        for (let n = 2; await exists(path.join(directory, 'references', name)); n += 1) {
          name = `${parsed.name}-${n}${parsed.ext}`;
        }
        await fs.copyFile(source, path.join(directory, 'references', name));
        stored.push(`references/${name}`);
      }
    });
    this.changed(projectId);
    return stored;
  }

  async setSpec(projectId: string, spec: Omit<GameSpec, 'updatedAt'>, actor: string): Promise<GameSpec> {
    const directory = await this.directory(projectId);
    const saved: GameSpec = { ...spec, updatedAt: now() };
    await this.queue.run(projectId, () => writeJson(this.state(directory, 'spec.json'), saved));
    await this.log(projectId, actor, `Saved the game specification "${saved.title}".`);
    this.changed(projectId);
    return saved;
  }

  /** Adds tasks atomically. Dependencies may name a new task's key or an existing task id. */
  async createTasks(projectId: string, incoming: NewTask[], actor: string): Promise<Task[]> {
    const directory = await this.directory(projectId);
    const created = await this.queue.run(projectId, async () => {
      const tasks = await this.readTasks(directory);
      const keys = new Map<string, string>();
      for (const item of incoming) {
        if (!TASK_AREAS.includes(item.area)) throw new Error(`Unknown task area: ${item.area}`);
        if (keys.has(item.key)) throw new Error(`Two tasks use the key "${item.key}".`);
        const clash = tasks.find((t) => t.title.toLowerCase() === item.title.trim().toLowerCase() && t.area === item.area);
        if (clash) throw new Error(`Task "${item.title}" already exists as ${clash.id}; reuse it.`);
        keys.set(item.key, newId('task'));
      }
      const fresh: Task[] = incoming.map((item) => ({
        id: keys.get(item.key)!,
        title: item.title.trim(),
        area: item.area,
        ...(item.milestone?.trim() && { milestone: item.milestone.trim() }),
        description: item.description.trim(),
        dependsOn: item.dependsOn.map((dependency) => {
          const resolved = keys.get(dependency) ?? tasks.find((t) => t.id === dependency)?.id;
          if (!resolved) throw new Error(`Task "${item.title}" depends on unknown task "${dependency}".`);
          return resolved;
        }),
        status: 'pending',
        notes: [],
        artifacts: [],
        createdAt: now(),
        updatedAt: now(),
      }));
      assertAcyclic([...tasks, ...fresh]);
      await writeJson(this.state(directory, 'tasks.json'), [...tasks, ...fresh]);
      return fresh;
    });
    await this.log(projectId, actor, `Added ${created.length} task(s) to the production plan.`);
    this.changed(projectId);
    return created;
  }

  async updateTask(projectId: string, taskId: string, change: TaskChange, actor: string): Promise<Task> {
    const directory = await this.directory(projectId);
    const updated = await this.queue.run(projectId, async () => {
      const tasks = await this.readTasks(directory);
      const task = tasks.find((t) => t.id === taskId);
      if (!task) throw new Error(`Unknown task: ${taskId}`);
      if (change.status && (change.status === 'in_progress' || change.status === 'done')) {
        const waiting = task.dependsOn.filter((d) => tasks.find((t) => t.id === d)?.status !== 'done');
        if (waiting.length) throw new Error(`Task ${taskId} is waiting for: ${waiting.join(', ')}.`);
      }
      if (change.status === 'done' && !change.note?.trim()) {
        throw new Error('Completing a task requires a note saying what was produced and how it was checked.');
      }
      const artifacts: string[] = [];
      for (const artifact of change.artifacts ?? []) {
        const full = resolveInside(directory, artifact);
        if (!(await exists(full))) throw new Error(`Artifact does not exist in the project: ${artifact}`);
        artifacts.push(toPosix(path.relative(directory, full)));
      }
      if (change.status) task.status = change.status;
      if (change.note?.trim()) task.notes.push({ at: now(), by: actor, text: change.note.trim() });
      task.artifacts = [...new Set([...task.artifacts, ...artifacts])];
      task.updatedAt = now();
      await writeJson(this.state(directory, 'tasks.json'), tasks);
      return task;
    });
    if (change.status) await this.log(projectId, actor, `Task "${updated.title}" is now ${change.status.replace('_', ' ')}.`);
    this.changed(projectId);
    return updated;
  }

  /** Creates or replaces the asset with the same name and category. */
  async saveAsset(
    projectId: string,
    asset: Pick<Asset, 'name' | 'category' | 'files' | 'technical' | 'roundTrip'> & Partial<Pick<Asset, 'recipe' | 'origin'>>,
    actor: string,
  ): Promise<Asset> {
    const directory = await this.directory(projectId);
    const saved = await this.queue.run(projectId, async () => {
      for (const file of asset.files) {
        if (!(await exists(resolveInside(directory, file.path)))) throw new Error(`Asset file is missing: ${file.path}`);
      }
      const assets = await this.readAssets(directory);
      const index = assets.findIndex((a) => a.name === asset.name && a.category === asset.category);
      const previous = assets[index];
      const record: Asset = {
        ...asset,
        id: previous?.id ?? newId('asset'),
        // A new version has not been looked at yet.
        visual: { status: 'not_reviewed', by: '', note: '' },
        createdAt: previous?.createdAt ?? now(),
        updatedAt: now(),
      };
      if (previous) assets[index] = record;
      else assets.push(record);
      await writeJson(this.state(directory, 'assets.json'), assets);
      return record;
    });
    await this.log(projectId, actor, `Saved the asset "${saved.name}".`);
    this.changed(projectId);
    return saved;
  }

  async reviewAsset(
    projectId: string,
    assetId: string,
    status: 'approved' | 'changes_requested',
    note: string,
    actor: string,
  ): Promise<void> {
    const directory = await this.directory(projectId);
    const name = await this.queue.run(projectId, async () => {
      const assets = await this.readAssets(directory);
      const asset = assets.find((a) => a.id === assetId);
      if (!asset) throw new Error(`Unknown asset: ${assetId}`);
      asset.visual = { status, by: actor, note };
      asset.updatedAt = now();
      await writeJson(this.state(directory, 'assets.json'), assets);
      return asset.name;
    });
    await this.log(projectId, actor, `Visual review of "${name}": ${status.replace('_', ' ')}.`);
    this.changed(projectId);
  }

  async log(projectId: string, actor: string, message: string, level: ActivityEntry['level'] = 'info'): Promise<void> {
    const directory = await this.directory(projectId);
    const entry: ActivityEntry = { at: now(), projectId, actor, message, level };
    await this.queue.run(`${projectId}:log`, () =>
      fs.appendFile(this.state(directory, 'activity.jsonl'), `${JSON.stringify(entry)}\n`, 'utf8'),
    );
  }

  async activity(projectId: string, limit = 50): Promise<ActivityEntry[]> {
    const directory = await this.directory(projectId);
    let text = '';
    try {
      text = await fs.readFile(this.state(directory, 'activity.jsonl'), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const entries: ActivityEntry[] = [];
    for (const line of text.split('\n').slice(-limit - 1)) {
      if (!line.trim()) continue;
      try {
        entries.push(JSON.parse(line) as ActivityEntry);
      } catch {
        // A line cut short by a crash is not worth failing the whole log for.
      }
    }
    return entries.slice(-limit).reverse();
  }

  async files(projectId: string): Promise<ProjectFile[]> {
    const directory = await this.directory(projectId);
    const result: ProjectFile[] = [];
    const skip = new Set(['node_modules', 'Intermediate', 'DerivedDataCache', 'Saved', 'checkpoints']);
    const walk = async (current: string, depth: number): Promise<void> => {
      if (depth > 8 || result.length >= 3000) return;
      for (const entry of await fs.readdir(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          if (!skip.has(entry.name)) await walk(full, depth + 1);
        } else if (entry.isFile() && !entry.name.endsWith('.tmp') && !entry.name.endsWith('.blend1')) {
          const relative = toPosix(path.relative(directory, full));
          const info = await fs.stat(full);
          result.push({ path: relative, bytes: info.size, group: groupFor(relative) });
        }
      }
    };
    await walk(directory, 0);
    return result.sort((a, b) => a.path.localeCompare(b.path));
  }

  private state(directory: string, file: string): string {
    return path.join(directory, 'state', file);
  }

  private readTasks(directory: string): Promise<Task[]> {
    return readJson<Task[]>(this.state(directory, 'tasks.json'), []);
  }

  private readAssets(directory: string): Promise<Asset[]> {
    return readJson<Asset[]>(this.state(directory, 'assets.json'), []);
  }

  private async references(directory: string): Promise<ReferenceFile[]> {
    const folder = path.join(directory, 'references');
    if (!(await exists(folder))) return [];
    const result: ReferenceFile[] = [];
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const info = await fs.stat(path.join(folder, entry.name));
      result.push({ name: entry.name, path: `references/${entry.name}`, bytes: info.size });
    }
    return result;
  }

  private summarise(meta: ProjectMeta, tasks: Task[], assets: Asset[]): ProjectSummary {
    const taskCounts: Record<TaskStatus, number> = { pending: 0, in_progress: 0, blocked: 0, done: 0, failed: 0 };
    for (const task of tasks) taskCounts[task.status] += 1;
    let stage: ProjectStage = 'new';
    if (tasks.length) {
      stage = taskCounts.done === tasks.length ? 'tasks_complete' : taskCounts.pending === tasks.length ? 'planned' : 'in_production';
    }
    const latest = [meta.updatedAt, ...tasks.map((t) => t.updatedAt), ...assets.map((a) => a.updatedAt)].sort().at(-1)!;
    return { ...meta, updatedAt: latest, stage, taskCounts, assetCount: assets.length };
  }
}

/** Projects made before kinds existed are 3D games with the middle settings. */
function withDefaults(meta: ProjectMeta): ProjectMeta {
  return { ...meta, kind: meta.kind ?? 'game3d', length: meta.length ?? 'standard', quality: meta.quality ?? 'high' };
}

function assertAcyclic(tasks: Task[]): void {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string, trail: string[]): void => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') {
      throw new Error(`Task dependencies form a loop: ${[...trail, id].map((t) => byId.get(t)?.title ?? t).join(' -> ')}`);
    }
    state.set(id, 'visiting');
    for (const dependency of byId.get(id)?.dependsOn ?? []) visit(dependency, [...trail, id]);
    state.set(id, 'done');
  };
  for (const task of tasks) visit(task.id, []);
}

function groupFor(relative: string): ProjectFile['group'] {
  const extension = path.extname(relative).toLowerCase();
  if (relative.startsWith('renders/')) return 'renders';
  if (['.blend', '.fbx', '.glb', '.gltf', '.obj'].includes(extension)) return 'models';
  if (['.wav', '.ogg', '.mp3', '.flac'].includes(extension)) return 'audio';
  if (['.png', '.jpg', '.jpeg', '.tga', '.exr', '.webp'].includes(extension)) return 'textures';
  if (extension === '.umap') return 'levels';
  if (extension === '.uasset') return 'blueprints';
  if (['.cpp', '.h', '.cs', '.py', '.uproject', '.ini'].includes(extension)) return 'source';
  if (['.md', '.txt', '.pdf', '.json', '.jsonl'].includes(extension)) return 'documents';
  return 'other';
}

