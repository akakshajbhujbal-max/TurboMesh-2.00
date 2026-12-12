/**
 * Runs Cloudflare's `cloudflared`, which gives the remote gateway an HTTPS address on the user's
 * own domain without opening any port on their network.
 */
import { type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RemoteStatus, ToolStatus } from '../../shared/types';
import { findOnPath } from '../detect';
import { exists, writeJson } from '../files';
import { capture, killTree, launch, onLines, resolveCommand } from '../process';

export const INSTALL_COMMAND = 'winget install --id Cloudflare.cloudflared';

export async function findCloudflared(env: NodeJS.ProcessEnv = process.env): Promise<ToolStatus> {
  const candidates = await findOnPath('cloudflared', env);
  for (const root of [env['ProgramFiles(x86)'], env.ProgramFiles]) {
    if (root) candidates.push(path.join(root, 'cloudflared', 'cloudflared.exe'));
  }
  if (env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'));
  for (const candidate of candidates) {
    if (!(await exists(candidate))) continue;
    const result = await capture(candidate, ['--version']);
    if (result.ok) {
      const version = /version (\S+)/.exec(result.stdout)?.[1] ?? result.stdout.trim();
      return { found: true, path: candidate, version, detail: '' };
    }
  }
  return { found: false, path: '', version: '', detail: `Cloudflare’s tunnel program is not installed. Run this in PowerShell: ${INSTALL_COMMAND}` };
}

export interface TunnelOptions {
  dataDir: string;
  /** Folder where cloudflared keeps the sign-in certificate and tunnel credentials. */
  cloudflareDir?: string;
}

type State = RemoteStatus['tunnel'];

function yaml(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function tunnelName(machine = os.hostname()): string {
  return `the-game-gem-${machine.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'pc'}`;
}

export class Tunnel extends EventEmitter {
  private current: State = { state: 'off', detail: '' };
  private child: ChildProcess | null = null;
  /** Increased by every stop, so an interrupted setup cannot continue. */
  private generation = 0;
  private readonly home: string;
  private readonly configFile: string;

  constructor(options: TunnelOptions) {
    super();
    this.home = options.cloudflareDir ?? path.join(os.homedir(), '.cloudflared');
    this.configFile = path.join(options.dataDir, 'cloudflared.yml');
  }

  status(): State {
    return { ...this.current };
  }

  /**
   * Creates (once) and runs a tunnel owned by this computer: sign in to Cloudflare in the browser,
   * create the tunnel, point the hostname at it, then connect.
   */
  async startManaged(executable: string, hostname: string, port: number): Promise<void> {
    await this.stop();
    const generation = this.generation;
    const stillWanted = () => {
      if (generation !== this.generation) throw new Error('Stopped.');
    };
    try {
      if (!(await exists(path.join(this.home, 'cert.pem')))) {
        this.set('working', 'Sign in to Cloudflare in the browser window that opens, and choose your domain. Waiting…');
        await this.step(executable, ['tunnel', 'login'], 'Cloudflare sign-in', 5 * 60_000);
        stillWanted();
      }
      this.set('working', 'Preparing the tunnel…');
      const name = tunnelName();
      let id = await this.findTunnel(executable, name);
      stillWanted();
      if (!id) {
        await this.step(executable, ['tunnel', 'create', name], 'Creating the tunnel');
        id = await this.findTunnel(executable, name);
        if (!id) throw new Error('Cloudflare did not report the new tunnel.');
      }
      const credentials = path.join(this.home, `${id}.json`);
      if (!(await exists(credentials))) {
        throw new Error(`The tunnel "${name}" exists but this computer has no key for it. Delete it in the Cloudflare dashboard and try again.`);
      }
      stillWanted();
      this.set('working', `Pointing ${hostname} at this computer…`);
      // Existing DNS records are never overwritten.
      await this.step(executable, ['tunnel', 'route', 'dns', id, hostname], `Creating the DNS record for ${hostname}`);
      stillWanted();
      await fs.mkdir(path.dirname(this.configFile), { recursive: true });
      await fs.writeFile(
        this.configFile,
        [
          `tunnel: ${id}`,
          `credentials-file: ${yaml(credentials)}`,
          'ingress:',
          `  - hostname: ${hostname}`,
          `    service: http://127.0.0.1:${port}`,
          '  - service: http_status:404',
          '',
        ].join('\n'),
        'utf8',
      );
      await writeJson(`${this.configFile}.json`, { hostname, port });
      this.run(executable, ['tunnel', '--config', this.configFile, '--no-autoupdate', 'run'], {});
    } catch (error) {
      if (generation === this.generation) this.set('failed', (error as Error).message);
      throw error;
    }
  }

  /** Reconnects a tunnel set up earlier, without signing in or changing DNS. */
  async resumeManaged(executable: string, hostname: string, port: number): Promise<void> {
    const saved = await fs.readFile(`${this.configFile}.json`, 'utf8').catch(() => '');
    if (!saved || JSON.stringify(JSON.parse(saved)) !== JSON.stringify({ hostname, port })) {
      this.set('off', 'Press “Set up and connect” to finish the setup.');
      return;
    }
    await this.stop();
    this.run(executable, ['tunnel', '--config', this.configFile, '--no-autoupdate', 'run'], {});
  }

  /** Runs a tunnel the user created in Cloudflare's dashboard. The token is passed by environment. */
  async startWithToken(executable: string, token: string): Promise<void> {
    await this.stop();
    this.run(executable, ['tunnel', '--no-autoupdate', 'run'], { TUNNEL_TOKEN: token }, token);
  }

  async stop(): Promise<void> {
    this.generation += 1;
    const child = this.child;
    this.child = null;
    await killTree(child?.pid);
    this.set('off', '');
  }

  private run(executable: string, args: string[], env: Record<string, string>, hide = ''): void {
    const command = resolveCommand(executable, args, { ...process.env, ...env });
    const child = launch(command, path.dirname(this.configFile));
    this.child = child;
    child.stdin.end();
    this.set('working', 'Connecting to Cloudflare…');
    const recent: string[] = [];
    const read = (line: string) => {
      if (this.child !== child) return;
      recent.push(hide ? line.replaceAll(hide, '[token]') : line);
      if (recent.length > 8) recent.shift();
      if (/Registered tunnel connection|Connection [0-9a-f-]+ registered/i.test(line)) this.set('connected', 'The tunnel is connected.');
    };
    onLines(child.stdout, read);
    onLines(child.stderr, read);
    const ended = (reason: string) => {
      if (this.child !== child) return;
      this.child = null;
      this.set('failed', `${reason}\n${recent.slice(-5).join('\n')}`);
    };
    child.on('error', (error) => ended(`The tunnel program could not start: ${error.message}`));
    child.on('close', (code) => ended(`The tunnel stopped (code ${code}).`));
  }

  private step(executable: string, args: string[], what: string, timeoutMs = 60_000): Promise<string> {
    const command = resolveCommand(executable, args, process.env);
    const child = launch(command, os.homedir());
    this.child = child;
    child.stdin.end();
    let stdout = '';
    let log = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (log = (log + d).slice(-3000)));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        void killTree(child.pid);
        reject(new Error(`${what} took too long.`));
      }, timeoutMs);
      child.on('error', (error) => (clearTimeout(timer), reject(new Error(`${what} failed: ${error.message}`))));
      child.on('close', (code) => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        if (code === 0) resolve(stdout);
        else reject(new Error(`${what} failed. ${(log || stdout).trim().slice(-1200)}`));
      });
    });
  }

  private async findTunnel(executable: string, name: string): Promise<string> {
    const output = await this.step(executable, ['tunnel', 'list', '--output', 'json'], 'Reading your tunnels');
    const list = (JSON.parse(output.trim() || 'null') ?? []) as { id: string; name: string }[];
    const id = list.find((t) => t.name === name)?.id ?? '';
    return /^[0-9a-f-]{36}$/i.test(id) ? id : '';
  }

  private set(state: State['state'], detail: string): void {
    this.current = { state, detail };
    this.emit('changed');
  }
}

/** Asks the public address whether it reaches this studio. */
export async function checkPublicAddress(publicUrl: string): Promise<{ ok: boolean; detail: string }> {
  const target = `${publicUrl}/.well-known/oauth-protected-resource/mcp`;
  try {
    const response = await fetch(target, { signal: AbortSignal.timeout(20_000), redirect: 'manual' });
    if (!response.ok) {
      return { ok: false, detail: `${publicUrl} answered ${response.status}. If the tunnel is connected, check Cloudflare’s security rules for this hostname.` };
    }
    const body = (await response.json()) as { resource?: string };
    return body.resource === `${publicUrl}/mcp`
      ? { ok: true, detail: `${publicUrl}/mcp reaches this computer over HTTPS.` }
      : { ok: false, detail: `${publicUrl} answers, but not with this studio. Check which service the hostname points to.` };
  } catch (error) {
    const cause = (error as Error & { cause?: Error }).cause?.message ?? (error as Error).message;
    return { ok: false, detail: `Could not reach ${publicUrl}: ${cause}. A new DNS record can take a few minutes.` };
  }
}
