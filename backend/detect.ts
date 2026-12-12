/** Finds the programs the studio depends on. Reports only what it actually observed. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGENT_NAMES, type AgentId, type AgentStatus, type Environment, type Settings, type ToolStatus } from '../shared/types';
import { exists, now, readJson } from './files';
import { capture } from './process';

export const AGENT_INFO: Record<AgentId, { name: string; commands: string[]; support: string }> = {
  custom: {
    name: AGENT_NAMES.custom,
    commands: [],
    support: 'Built into the studio. Tested with stand-in model servers. The model must support tool calling.',
  },
  claude: {
    name: AGENT_NAMES.claude,
    commands: ['claude'],
    support: 'The real program has connected to the studio tools. A complete working session has not been verified.',
  },
  codex: {
    name: AGENT_NAMES.codex,
    commands: ['codex'],
    support: 'Written from the Codex source code. Not tested with a real Codex install.',
  },
  hermes: {
    name: AGENT_NAMES.hermes,
    commands: ['hermes'],
    support: 'Written for the Agent Client Protocol. Not tested with a real Hermes install.',
  },
};

const missing = (detail: string): ToolStatus => ({ found: false, path: '', version: '', detail });

export async function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  const found: string[] = [];
  for (const folder of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (!folder) continue;
    for (const extension of extensions) {
      const candidate = path.join(folder, name + extension);
      if (await exists(candidate)) found.push(candidate);
    }
  }
  return found;
}

/** Expands a path in which "*" stands for any single folder name. Newest version first. */
export async function expand(segments: string[]): Promise<string[]> {
  let current = [segments[0]!];
  for (const segment of segments.slice(1)) {
    const next: string[] = [];
    for (const base of current) {
      if (segment === '*') {
        try {
          const entries = await fs.readdir(base, { withFileTypes: true });
          const names = entries.filter((e) => e.isDirectory()).map((e) => e.name);
          names.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
          next.push(...names.map((name) => path.join(base, name)));
        } catch {
          // The folder is absent on this machine.
        }
      } else {
        const candidate = path.join(base, segment);
        if (await exists(candidate)) next.push(candidate);
      }
    }
    current = next;
  }
  return segments.length > 1 ? current : [];
}

async function agentCandidates(id: AgentId, env: NodeJS.ProcessEnv): Promise<string[]> {
  const home = env.USERPROFILE ?? os.homedir();
  const appData = env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
  const localAppData = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
  const results: string[] = [];
  for (const command of AGENT_INFO[id].commands) {
    results.push(...(await findOnPath(command, env)));
    results.push(
      ...(await expand([home, '.local', 'bin', `${command}.exe`])),
      ...(await expand([appData, 'npm', `${command}.cmd`])),
    );
  }
  if (id === 'claude') {
    // The Claude desktop app ships its own copy of Claude Code.
    results.push(
      ...(await expand([localAppData, 'Claude-Data', '*', 'claude-code', '*', '*', 'claude.exe'])),
      ...(await expand([appData, 'Claude', 'claude-code', '*', 'claude.exe'])),
    );
  }
  if (id === 'hermes') {
    results.push(
      ...(await expand([localAppData, 'hermes', 'hermes-agent', 'venv', 'Scripts', 'hermes.exe'])),
      ...(await expand([home, '.hermes', 'hermes-agent', 'venv', 'Scripts', 'hermes.exe'])),
    );
  }
  return [...new Set(results)];
}

/** Reads the reply of `claude auth status`. Only the signed-in flag is looked at. */
export function parseClaudeAuth(output: string): boolean | null {
  try {
    const { loggedIn } = JSON.parse(output) as { loggedIn?: unknown };
    return typeof loggedIn === 'boolean' ? loggedIn : null;
  } catch {
    return null;
  }
}

async function claudeSignIn(executable: string): Promise<{ signedIn: boolean | null; signInHelp: string }> {
  // The command exits with an error when signed out, so the output is read either way.
  const signedIn = parseClaudeAuth((await capture(executable, ['auth', 'status'])).stdout);
  const signInHelp =
    signedIn === false
      ? `Claude Code is installed but not signed in. Add your own API key for it in Settings, or run this in PowerShell and check again: & "${executable}" auth login`
      : '';
  return { signedIn, signInHelp };
}

export async function detectAgent(id: AgentId, configured: string, env = process.env): Promise<AgentStatus> {
  const base = { id, name: AGENT_INFO[id].name, support: AGENT_INFO[id].support, signedIn: null, signInHelp: '' };
  const candidates = configured ? [configured] : await agentCandidates(id, env);
  if (configured && !(await exists(configured))) {
    return { ...base, ...missing(`The configured program does not exist: ${configured}`) };
  }
  let failure = 'Not installed, or not found. You can set its location in Settings.';
  for (const candidate of candidates) {
    const result = await capture(candidate, ['--version']);
    if (result.ok) {
      const version = (result.stdout.trim() || result.stderr.trim()).split('\n')[0]!.trim();
      const auth = id === 'claude' ? await claudeSignIn(candidate) : {};
      return { ...base, ...auth, found: true, path: candidate, version, detail: '' };
    }
    failure = `Found ${candidate} but it did not start: ${result.error}`;
  }
  return { ...base, ...missing(failure) };
}

export async function detectBlender(configured: string, env = process.env): Promise<ToolStatus> {
  const candidates = configured ? [configured] : await findOnPath('blender', env);
  if (!configured) {
    for (const root of [env.ProgramFiles ?? 'C:\\Program Files', 'D:\\Program Files']) {
      candidates.push(...(await expand([root, 'Blender Foundation', '*', 'blender.exe'])));
    }
    candidates.push(
      ...(await expand([env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Steam', 'steamapps', 'common', 'Blender', 'blender.exe'])),
    );
    // Portable builds are often unpacked straight onto a drive.
    for (const drive of ['C:\\', 'D:\\', 'E:\\']) candidates.push(...(await expand([drive, 'blender.exe'])));
  }
  let failure = 'Blender was not found. Install Blender 4.5 or newer, or set its location in Settings.';
  for (const candidate of candidates) {
    if (!(await exists(candidate))) {
      failure = `The configured program does not exist: ${candidate}`;
      continue;
    }
    const result = await capture(candidate, ['--version'], 60000);
    const match = /Blender (\d+)\.(\d+)\.(\d+)/.exec(result.stdout);
    if (!match) {
      failure = `${candidate} did not report a Blender version.`;
      continue;
    }
    const [major, minor] = [Number(match[1]), Number(match[2])];
    const version = `${match[1]}.${match[2]}.${match[3]}`;
    if (major < 4 || (major === 4 && minor < 5)) {
      failure = `Blender ${version} is too old. Version 4.5 or newer is required.`;
      continue;
    }
    return { found: true, path: candidate, version, detail: '' };
  }
  return missing(failure);
}

async function readEngine(directory: string): Promise<ToolStatus | null> {
  const build = await readJson<{ MajorVersion?: number; MinorVersion?: number; PatchVersion?: number }>(
    path.join(directory, 'Engine', 'Build', 'Build.version'),
    {},
  ).catch(() => ({}) as Record<string, number>);
  if (!build.MajorVersion || !(await exists(path.join(directory, 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe')))) {
    return null;
  }
  return {
    found: true,
    path: directory,
    version: `${build.MajorVersion}.${build.MinorVersion}.${build.PatchVersion}`,
    detail: build.MajorVersion === 5 && (build.MinorVersion ?? 0) >= 8 ? '' : 'The studio’s Unreal tools need Unreal Engine 5.8 or newer.',
  };
}

export async function detectUnreal(configured: string, env = process.env): Promise<ToolStatus> {
  const candidates: string[] = configured ? [configured] : [];
  if (!configured && process.platform === 'win32') {
    for (const key of ['HKCU\\SOFTWARE\\Epic Games\\Unreal Engine\\Builds', 'HKLM\\SOFTWARE\\EpicGames\\Unreal Engine']) {
      const result = await capture('reg.exe', ['query', key, '/s']);
      for (const match of result.stdout.matchAll(/REG_SZ\s+([A-Za-z]:[^\r\n]+)/g)) candidates.push(path.normalize(match[1]!.trim()));
    }
    const installed = await readJson<{ InstallationList?: { InstallLocation: string }[] }>(
      path.join(env.ProgramData ?? 'C:\\ProgramData', 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat'),
      {},
    ).catch(() => ({ InstallationList: [] }));
    candidates.push(...(installed.InstallationList ?? []).map((i) => i.InstallLocation));
    candidates.push(...(await expand([env.ProgramFiles ?? 'C:\\Program Files', 'Epic Games', '*'])));
  }
  const engines: ToolStatus[] = [];
  for (const candidate of candidates) {
    const engine = await readEngine(candidate);
    if (engine) engines.push(engine);
  }
  engines.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  return engines[0] ?? missing(configured ? `No Unreal Engine found in ${configured}.` : 'Unreal Engine 5 was not found.');
}

export async function detectCppToolchain(env = process.env): Promise<ToolStatus> {
  const absent = missing('Visual Studio C++ tools were not found. Unreal projects are limited to Blueprints.');
  const vswhere = path.join(
    env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
    'Microsoft Visual Studio',
    'Installer',
    'vswhere.exe',
  );
  if (!(await exists(vswhere))) return absent;
  const result = await capture(vswhere, [
    '-latest',
    '-products',
    '*',
    '-requires',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-format',
    'json',
  ]);
  try {
    const [install] = JSON.parse(result.stdout) as { installationPath: string; installationVersion: string }[];
    if (install) return { found: true, path: install.installationPath, version: install.installationVersion, detail: '' };
  } catch {
    return absent;
  }
  return absent;
}

async function detectHardware(): Promise<Environment['hardware']> {
  const nvidia = await capture('nvidia-smi.exe', ['--query-gpu=name,memory.total', '--format=csv,noheader'], 10000);
  return {
    os: `${os.version()} (${os.release()})`,
    cpu: os.cpus()[0]?.model.trim() ?? 'Unknown',
    threads: os.cpus().length,
    memoryGb: Math.round(os.totalmem() / 1024 ** 3),
    gpu: nvidia.ok ? nvidia.stdout.trim().split('\n').join('; ') : 'No NVIDIA GPU reported',
  };
}

/** The built-in client needs no program: it is ready once an address and a model are set. */
export function customStatus(settings: Settings): AgentStatus {
  const { baseUrl, model } = settings.agents.custom;
  const ready = Boolean(baseUrl && model);
  return {
    id: 'custom',
    name: AGENT_INFO.custom.name,
    support: AGENT_INFO.custom.support,
    found: ready,
    path: baseUrl,
    version: model,
    detail: ready ? '' : 'Set a base URL and a model under “Custom model” in Settings.',
    signedIn: null,
    signInHelp: '',
  };
}

export async function detectEnvironment(settings: Settings): Promise<Environment> {
  const [claude, codex, hermes, blender, unreal, cppToolchain, hardware] = await Promise.all([
    detectAgent('claude', settings.agents.claude.executable),
    detectAgent('codex', settings.agents.codex.executable),
    detectAgent('hermes', settings.agents.hermes.executable),
    detectBlender(settings.blender.executable),
    detectUnreal(settings.unreal.engineDir),
    detectCppToolchain(),
    detectHardware(),
  ]);
  return { agents: [claude, codex, hermes, customStatus(settings)], blender, unreal, cppToolchain, hardware, checkedAt: now() };
}
