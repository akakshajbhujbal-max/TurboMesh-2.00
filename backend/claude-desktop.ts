/** Adds the studio to Claude Desktop's local MCP servers, keeping everything else in the file. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ClaudeDesktopStatus } from '../shared/types';
import { MCP_SERVER_NAME } from './agents/types';
import { expand } from './detect';
import { writeJson } from './files';

type Config = Record<string, unknown> & { mcpServers?: Record<string, unknown> };

/** The settings file Claude Desktop is using: the most recently written of the known locations. */
export async function findDesktopConfig(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const file = 'claude_desktop_config.json';
  const appData = env.APPDATA ?? '';
  const local = env.LOCALAPPDATA ?? '';
  const candidates = [
    ...(local ? await expand([local, 'Claude-Data', '*', file]) : []),
    ...(local ? await expand([local, 'Packages', '*', 'LocalCache', 'Roaming', 'Claude', file]) : []),
    ...(appData ? await expand([appData, 'Claude', file]) : []),
  ];
  let newest = '';
  let time = 0;
  for (const candidate of candidates) {
    const info = await fs.stat(candidate).catch(() => null);
    if (info && info.mtimeMs > time) [newest, time] = [candidate, info.mtimeMs];
  }
  if (newest) return newest;
  if (!appData) throw new Error('Claude Desktop’s settings folder could not be determined.');
  return path.join(appData, 'Claude', file);
}

async function read(file: string): Promise<{ text: string; config: Config }> {
  let text = '';
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (!text.trim()) return { text, config: {} };
  let config: unknown;
  try {
    config = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new Error(`${file} is not valid JSON, so it was not changed. Fix or remove it first.`);
  }
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new Error(`${file} has an unexpected format, so it was not changed.`);
  }
  return { text, config: config as Config };
}

export async function desktopStatus(file: string, entry: object | null): Promise<ClaudeDesktopStatus> {
  try {
    const saved = (await read(file)).config.mcpServers?.[MCP_SERVER_NAME];
    return {
      configFile: file,
      installed: saved !== undefined,
      current: saved !== undefined && entry !== null && JSON.stringify(saved) === JSON.stringify(entry),
      error: '',
    };
  } catch (error) {
    return { configFile: file, installed: false, current: false, error: (error as Error).message };
  }
}

/** Writes or, with a null entry, removes the studio. The previous file is copied beside it first. */
export async function writeDesktopEntry(file: string, entry: object | null): Promise<void> {
  const { text, config } = await read(file);
  if (text) await fs.writeFile(`${file}.before-game-gem`, text, 'utf8');
  const servers = { ...config.mcpServers };
  if (entry) servers[MCP_SERVER_NAME] = entry;
  else delete servers[MCP_SERVER_NAME];
  await writeJson(file, { ...config, mcpServers: servers });
}
