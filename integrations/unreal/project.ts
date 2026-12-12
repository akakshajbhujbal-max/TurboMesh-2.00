/** Creates the Unreal project that belongs to a studio project. Blueprint only: no C++ source. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { exists } from '../../backend/files';

export const MAIN_LEVEL = '/Game/Maps/Main';

/** Short names keep Unreal's long content paths within Windows limits. */
export function unrealName(name: string): string {
  const words = name.normalize('NFKD').match(/[A-Za-z0-9]+/g) ?? [];
  const joined = words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join('').slice(0, 20);
  return /^[A-Za-z]/.test(joined) ? joined : `Game${joined}`.slice(0, 20);
}

export function engineAssociation(version: string): string {
  return version.split('.').slice(0, 2).join('.');
}

const ENGINE_INI = `[/Script/EngineSettings.GameMapsSettings]
GameDefaultMap=${MAIN_LEVEL}.Main
EditorStartupMap=${MAIN_LEVEL}.Main
`;

/** Returns the .uproject path, creating the project on first use. Existing files are never replaced. */
export async function ensureUnrealProject(studioProjectDir: string, name: string, engineVersion: string): Promise<string> {
  const folder = path.join(studioProjectDir, 'unreal');
  await fs.mkdir(path.join(folder, 'Config'), { recursive: true });
  const existing = (await fs.readdir(folder)).find((f) => f.toLowerCase().endsWith('.uproject'));
  if (existing) return path.join(folder, existing);
  const file = path.join(folder, `${unrealName(name)}.uproject`);
  const ini = path.join(folder, 'Config', 'DefaultEngine.ini');
  if (!(await exists(ini))) await fs.writeFile(ini, ENGINE_INI, 'utf8');
  await fs.writeFile(
    file,
    JSON.stringify(
      { FileVersion: 3, EngineAssociation: engineAssociation(engineVersion), Category: '', Description: 'Created by TurboMesh' },
      null,
      2,
    ),
    'utf8',
  );
  return file;
}
