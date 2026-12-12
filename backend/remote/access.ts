/** Switches internet access on and off: the sign-in gateway together with the Cloudflare tunnel. */
import { EventEmitter } from 'node:events';
import type { RemoteStatus, Settings, ToolStatus } from '../../shared/types';
import type { McpHub } from '../mcp/hub';
import type { ToolContext } from '../mcp/tool';
import type { SecretStore } from '../secrets';
import { RemoteGateway } from './gateway';
import { checkPublicAddress, findCloudflared, Tunnel, type TunnelOptions } from './tunnel';

export interface RemoteDependencies extends TunnelOptions {
  hub: McpHub;
  context: ToolContext;
  secrets: SecretStore;
  settings(): Promise<Settings>;
  /** Replaced in tests. */
  cloudflared?(): Promise<ToolStatus>;
}

export class RemoteAccess extends EventEmitter {
  readonly gateway: RemoteGateway;
  readonly tunnel: Tunnel;
  private error = '';
  private found: ToolStatus | null = null;

  constructor(private readonly deps: RemoteDependencies) {
    super();
    this.gateway = new RemoteGateway(deps.dataDir, deps.hub, deps.context);
    this.tunnel = new Tunnel(deps);
    this.tunnel.on('changed', () => this.emit('changed'));
    this.gateway.on('approval', (request) => this.emit('approval', request));
  }

  async status(): Promise<RemoteStatus> {
    const { remote } = await this.deps.settings();
    this.found = this.found?.found ? this.found : await this.locate();
    return {
      enabled: remote.enabled,
      allowBlenderPython: remote.allowBlenderPython,
      url: remote.hostname ? `https://${remote.hostname}/mcp` : '',
      tunnel: this.tunnel.status(),
      cloudflared: this.found,
      clients: await this.gateway.clients(),
      error: this.error,
    };
  }

  /**
   * Starts the gateway and tunnel according to the saved settings. `interactive` allows steps that
   * need the user, such as signing in to Cloudflare and creating the DNS record.
   */
  async start(interactive: boolean): Promise<void> {
    const { remote } = await this.deps.settings();
    this.error = '';
    try {
      if (!remote.hostname) throw new Error('Enter your hostname, such as gem.yourdomain.com, and save.');
      this.deps.context.allowCode = remote.allowBlenderPython;
      await this.gateway.start(remote.port, `https://${remote.hostname}`);
      this.found = await this.locate();
      if (!this.found.found) throw new Error(this.found.detail);
      if (remote.mode === 'token') {
        const token = await this.deps.secrets.get('cloudflare', 'cloudflare');
        if (!token) throw new Error('Save your Cloudflare tunnel token first.');
        await this.tunnel.startWithToken(this.found.path, token);
      } else if (interactive) {
        await this.tunnel.startManaged(this.found.path, remote.hostname, this.gateway.localPort);
      } else {
        await this.tunnel.resumeManaged(this.found.path, remote.hostname, this.gateway.localPort);
      }
    } catch (error) {
      this.error = (error as Error).message;
      throw error;
    } finally {
      this.emit('changed');
    }
  }

  async stop(): Promise<void> {
    this.error = '';
    await this.tunnel.stop();
    await this.gateway.stop();
    this.emit('changed');
  }

  async test(): Promise<{ ok: boolean; detail: string }> {
    if (!this.gateway.running) return { ok: false, detail: 'Internet access is off.' };
    return checkPublicAddress(this.gateway.address);
  }

  private locate(): Promise<ToolStatus> {
    return (this.deps.cloudflared ?? findCloudflared)();
  }
}
