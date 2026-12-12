import path from 'node:path';
import { settingsSchema } from '../shared/ipc';
import type { Settings } from '../shared/types';
import { readJson, writeJson } from './files';

export function defaultSettings(projectsDir: string): Settings {
  return {
    projectsDir,
    activeAgent: 'claude',
    guidance: 'auto',
    agents: {
      claude: { executable: '', model: '', baseUrl: '' },
      codex: { executable: '', model: '', baseUrl: '' },
      hermes: { executable: '', model: '', baseUrl: '' },
      custom: { executable: '', model: '', baseUrl: '' },
    },
    custom: { apiFormat: 'openai', vision: true },
    remote: { enabled: false, hostname: '', port: 47616, mode: 'managed', allowBlenderPython: false },
    permissions: { allowBlenderPython: true, allowShell: false, codexSandbox: 'workspace-write' },
    blender: { executable: '' },
    unreal: { engineDir: '', hidden: false, attachUrl: '', noticeAccepted: false },
    external: { enabled: false, port: 47615 },
  };
}

function merge<T>(base: T, saved: unknown): T {
  if (typeof base !== 'object' || base === null || Array.isArray(base)) {
    return typeof saved === typeof base ? (saved as T) : base;
  }
  const source = (typeof saved === 'object' && saved !== null ? saved : {}) as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base)) result[key] = merge(value, source[key]);
  return result as T;
}

export class SettingsStore {
  private readonly file: string;
  private current: Settings | null = null;

  constructor(
    dataDir: string,
    private readonly defaultProjectsDir: string,
  ) {
    this.file = path.join(dataDir, 'settings.json');
  }

  async get(): Promise<Settings> {
    if (!this.current) {
      const defaults = defaultSettings(this.defaultProjectsDir);
      const merged = merge(defaults, await readJson<unknown>(this.file, {}));
      const parsed = settingsSchema.safeParse(merged);
      this.current = parsed.success ? (parsed.data as Settings) : defaults;
    }
    return structuredClone(this.current);
  }

  async save(next: Settings): Promise<Settings> {
    const parsed = settingsSchema.parse(next) as Settings;
    if (!path.isAbsolute(parsed.projectsDir)) throw new Error('The projects folder must be a full path.');
    await writeJson(this.file, parsed);
    this.current = parsed;
    return structuredClone(parsed);
  }
}
