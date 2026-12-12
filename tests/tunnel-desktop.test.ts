/** Cloudflare tunnel commands (against a stand-in) and the Claude Desktop settings file. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { desktopStatus, findDesktopConfig, writeDesktopEntry } from '../backend/claude-desktop';
import { Tunnel, tunnelName } from '../backend/remote/tunnel';
import { ipcSchemas } from '../shared/ipc';
import { defaultSettings } from '../backend/settings';
import { resourceRoot } from './helpers';

const standIn = path.join(resourceRoot, 'tests', 'fixtures', 'stand-in-cloudflared.mjs');
const until = async (test: () => boolean) => {
  for (let i = 0; i < 200 && !test(); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
};

describe('Cloudflare tunnel', () => {
  let root = '';
  let cloudflare = '';
  let tunnel: Tunnel;
  const calls = async () =>
    (await fs.readFile(path.join(cloudflare, 'calls.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { args: string[]; token: string | null });

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'gamegem-tunnel-'));
    cloudflare = path.join(root, 'cloudflared');
    await fs.mkdir(cloudflare);
    process.env.CF_DIR = cloudflare;
    tunnel = new Tunnel({ dataDir: path.join(root, 'data'), cloudflareDir: cloudflare });
  });
  afterAll(async () => {
    await tunnel.stop();
    delete process.env.CF_DIR;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('signs in, creates the tunnel and DNS record once, and connects', async () => {
    await tunnel.startManaged(standIn, 'gem.example.com', 47616);
    await until(() => tunnel.status().state === 'connected');
    expect(tunnel.status().state, tunnel.status().detail).toBe('connected');
    const commands = (await calls()).map((c) => c.args.join(' '));
    expect(commands[0]).toBe('tunnel login');
    expect(commands).toContain(`tunnel create ${tunnelName()}`);
    expect(commands).toContain('tunnel route dns 11111111-2222-3333-4444-555555555555 gem.example.com');
    expect(commands.join(' ')).not.toContain('overwrite');
    const config = await fs.readFile(path.join(root, 'data', 'cloudflared.yml'), 'utf8');
    expect(config).toContain('hostname: gem.example.com');
    expect(config).toContain('service: http://127.0.0.1:47616');
    expect(config).toContain('http_status:404');
  });

  it('reconnects later without signing in or touching DNS', async () => {
    await tunnel.stop();
    const before = (await calls()).length;
    await tunnel.resumeManaged(standIn, 'gem.example.com', 47616);
    await until(() => tunnel.status().state === 'connected');
    const added = (await calls()).slice(before);
    expect(added).toHaveLength(1);
    expect(added[0]!.args).toContain('run');
    await tunnel.resumeManaged(standIn, 'other.example.com', 47616);
    expect(tunnel.status().detail).toContain('Set up and connect');
  });

  it('reports a hostname that is already in use', async () => {
    await expect(tunnel.startManaged(standIn, 'taken.example.com', 47616)).rejects.toThrow(/already exists/);
    expect(tunnel.status().state).toBe('failed');
  });

  it('passes a dashboard token through the environment only', async () => {
    await tunnel.startWithToken(standIn, 'secret-tunnel-token');
    await until(() => tunnel.status().state === 'connected');
    const last = (await calls()).at(-1)!;
    expect(last.token).toBe('secret-tunnel-token');
    expect(last.args.join(' ')).not.toContain('secret-tunnel-token');
  });

  it('accepts only real host names', () => {
    const settings = defaultSettings('C:\\p');
    const valid = (hostname: string) =>
      ipcSchemas['settings:save'].safeParse([{ ...settings, remote: { ...settings.remote, hostname } }]).success;
    expect(valid('gem.example.com')).toBe(true);
    expect(valid('')).toBe(true);
    for (const bad of ['localhost', 'https://gem.example.com', 'gem.example.com/mcp', 'a b.com', '127.0.0.1', '-x.com']) {
      expect(valid(bad), bad).toBe(false);
    }
  });
});

describe('Claude Desktop settings', () => {
  let root = '';
  beforeAll(async () => (root = await fs.mkdtemp(path.join(os.tmpdir(), 'gamegem-desktop-'))));
  afterAll(() => fs.rm(root, { recursive: true, force: true }));

  it('uses the settings file written most recently', async () => {
    const old = path.join(root, 'roaming', 'Claude', 'claude_desktop_config.json');
    const current = path.join(root, 'local', 'Claude-Data', 'claude_x', 'claude_desktop_config.json');
    for (const file of [old, current]) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, '{}');
    }
    await fs.utimes(old, new Date(2020, 0, 1), new Date(2020, 0, 1));
    const env = { APPDATA: path.join(root, 'roaming'), LOCALAPPDATA: path.join(root, 'local') };
    expect(await findDesktopConfig(env)).toBe(current);
    expect(await findDesktopConfig({ APPDATA: path.join(root, 'empty') })).toContain(path.join('empty', 'Claude'));
  });

  it('adds and removes the studio while keeping everything else, with a backup', async () => {
    const file = path.join(root, 'config.json');
    const original = JSON.stringify({ preferences: { theme: 'dark' }, mcpServers: { other: { command: 'x' } } });
    await fs.writeFile(file, original);
    const entry = { command: 'electron.exe', args: ['bridge.mjs'] };
    await writeDesktopEntry(file, entry);
    const written = JSON.parse(await fs.readFile(file, 'utf8'));
    expect(written.preferences).toEqual({ theme: 'dark' });
    expect(Object.keys(written.mcpServers)).toEqual(['other', 'gamegem']);
    expect(await fs.readFile(`${file}.before-game-gem`, 'utf8')).toBe(original);
    expect(await desktopStatus(file, entry)).toMatchObject({ installed: true, current: true });
    expect(await desktopStatus(file, { command: 'new' })).toMatchObject({ installed: true, current: false });
    await writeDesktopEntry(file, null);
    expect(Object.keys(JSON.parse(await fs.readFile(file, 'utf8')).mcpServers)).toEqual(['other']);
  });

  it('never rewrites a file it cannot read', async () => {
    const file = path.join(root, 'broken.json');
    await fs.writeFile(file, '{ not json');
    await expect(writeDesktopEntry(file, {})).rejects.toThrow(/not changed/);
    expect(await fs.readFile(file, 'utf8')).toBe('{ not json');
    expect((await desktopStatus(file, null)).error).toContain('not valid JSON');
  });
});
