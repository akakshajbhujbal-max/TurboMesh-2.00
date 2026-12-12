/**
 * The only part of the studio meant to be reached from the internet (through the user's Cloudflare
 * Tunnel). It is a separate listener: the tokens of the studio's own agents and of local clients do
 * not work here. A client signs in with OAuth 2.1 (PKCE), and every new sign-in has to be approved
 * on this computer by comparing a code shown in the browser with the one shown in the application.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import path from 'node:path';
import { KeyedQueue, readJson, writeJson } from '../files';
import type { McpHub } from '../mcp/hub';
import type { ToolContext } from '../mcp/tool';

interface Client {
  id: string;
  name: string;
  redirectUris: string[];
  secretHash: string;
  createdAt: string;
}

interface Grant {
  id: string;
  clientId: string;
  accessHash: string;
  accessExpires: number;
  refreshHash: string;
  /** The refresh token before this one. Seeing it again means it was copied. */
  previousRefreshHash: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface Stored {
  clients: Client[];
  grants: Grant[];
}

export interface ApprovalRequest {
  id: string;
  clientName: string;
  /** Where the sign-in result will be sent, e.g. claude.ai. */
  destination: string;
  code: string;
}

interface Pending extends ApprovalRequest {
  clientId: string;
  redirectUri: string;
  state: string | null;
  challenge: string;
  expires: number;
  decision: 'waiting' | 'allowed' | 'denied';
}

interface IssuedCode {
  clientId: string;
  redirectUri: string;
  challenge: string;
  expires: number;
}

const ACCESS_SECONDS = 3600;
const PENDING_MS = 5 * 60_000;
const CODE_MS = 2 * 60_000;
const MAX_CLIENTS = 100;
const REGISTRATIONS_PER_WINDOW = 20;

const sha256 = (value: string) => createHash('sha256').update(value).digest('base64url');
const secret = () => randomBytes(32).toString('base64url');
const equal = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function isAllowedRedirect(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 500) return false;
  try {
    const url = new URL(value);
    if (url.hash || url.username || url.password) return false;
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  } catch {
    return false;
  }
}

export class RemoteGateway extends EventEmitter {
  private server: http.Server | null = null;
  private publicUrl = '';
  private port = 0;
  private readonly file: string;
  private readonly queue = new KeyedQueue();
  private pending: Pending | null = null;
  private readonly codes = new Map<string, IssuedCode>();
  private registrations: number[] = [];
  private blockedUntil = 0;

  constructor(
    dataDir: string,
    private readonly hub: McpHub,
    private readonly context: ToolContext,
  ) {
    super();
    this.file = path.join(dataDir, 'remote-auth.json');
  }

  get running(): boolean {
    return this.server !== null;
  }

  get localPort(): number {
    return this.port;
  }

  /** The address clients use, without a trailing slash. */
  get address(): string {
    return this.publicUrl;
  }

  async start(port: number, publicUrl: string): Promise<void> {
    await this.stop();
    const server = http.createServer((request, response) => {
      this.handle(request, response).catch((error: Error) => {
        console.error('Remote request failed:', error.message);
        if (!response.headersSent) send(response, 500, { error: 'server_error' });
        else response.end();
      });
    });
    server.requestTimeout = 0;
    server.timeout = 0;
    // Loopback only: the tunnel program connects from this computer.
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    this.port = (server.address() as { port: number }).port;
    this.publicUrl = publicUrl.replace(/\/+$/, '') || `http://127.0.0.1:${this.port}`;
    this.server = server;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    this.pending = null;
    this.codes.clear();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** The user's answer to an approval request. */
  decide(id: string, allow: boolean): void {
    if (this.pending?.id !== id || this.pending.decision !== 'waiting') return;
    this.pending.decision = allow ? 'allowed' : 'denied';
    if (!allow) this.blockedUntil = Date.now() + 30_000;
  }

  async clients(): Promise<{ name: string; connectedAt: string; lastUsedAt: string | null }[]> {
    const stored = await this.load();
    return stored.grants.map((grant) => ({
      name: stored.clients.find((c) => c.id === grant.clientId)?.name ?? 'Unknown client',
      connectedAt: grant.createdAt,
      lastUsedAt: grant.lastUsedAt,
    }));
  }

  async revokeAll(): Promise<void> {
    this.codes.clear();
    this.pending = null;
    await this.change((stored) => {
      stored.grants = [];
      stored.clients = [];
    });
  }

  private load(): Promise<Stored> {
    return readJson<Stored>(this.file, { clients: [], grants: [] });
  }

  private change<T>(edit: (stored: Stored) => T): Promise<T> {
    return this.queue.run('auth', async () => {
      const stored = await this.load();
      const result = edit(stored);
      await writeJson(this.file, stored);
      return result;
    });
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const host = (request.headers.host ?? '').toLowerCase();
    const allowed = [new URL(this.publicUrl).host.toLowerCase(), `127.0.0.1:${this.port}`, `localhost:${this.port}`];
    if (!allowed.includes(host)) return send(response, 403, { error: 'forbidden_host' });
    const url = new URL(request.url ?? '/', this.publicUrl);
    const route = `${request.method} ${url.pathname.replace(/\/+$/, '') || '/'}`;

    if (/^GET \/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(route)) {
      return send(response, 200, {
        resource: `${this.publicUrl}/mcp`,
        authorization_servers: [this.publicUrl],
        bearer_methods_supported: ['header'],
        resource_name: 'TurboMesh',
      });
    }
    if (/^GET \/\.well-known\/(oauth-authorization-server|openid-configuration)(\/mcp)?$/.test(route)) {
      return send(response, 200, {
        issuer: this.publicUrl,
        authorization_endpoint: `${this.publicUrl}/authorize`,
        token_endpoint: `${this.publicUrl}/token`,
        registration_endpoint: `${this.publicUrl}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      });
    }
    if (route === 'POST /register') return this.register(request, response);
    if (route === 'GET /authorize') return this.authorize(url, response);
    if (route === 'GET /authorize/wait') return this.wait(url, response);
    if (route === 'POST /token') return this.token(request, response);
    if (url.pathname.replace(/\/+$/, '') === '/mcp') return this.mcp(request, response);
    return send(response, 404, { error: 'not_found' });
  }

  private async register(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const now = Date.now();
    this.registrations = this.registrations.filter((t) => now - t < 10 * 60_000);
    if (this.registrations.length >= REGISTRATIONS_PER_WINDOW) return send(response, 429, { error: 'too_many_requests' });
    this.registrations.push(now);
    let body: { redirect_uris?: unknown; client_name?: unknown; token_endpoint_auth_method?: unknown };
    try {
      body = JSON.parse(await read(request, 64 * 1024)) as typeof body;
    } catch {
      return send(response, 400, { error: 'invalid_client_metadata' });
    }
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(isAllowedRedirect)) {
      return send(response, 400, { error: 'invalid_redirect_uri' });
    }
    const method = body.token_endpoint_auth_method === 'client_secret_post' ? 'client_secret_post' : 'none';
    const clientSecret = method === 'none' ? '' : secret();
    const client: Client = {
      id: secret(),
      name: String(body.client_name ?? 'Unnamed client').replace(/[^\x20-\x7e]/g, '').slice(0, 80) || 'Unnamed client',
      redirectUris: uris,
      secretHash: clientSecret ? sha256(clientSecret) : '',
      createdAt: new Date().toISOString(),
    };
    const stored = await this.change((data) => {
      data.clients.push(client);
      // Registrations that never signed in are discarded first.
      while (data.clients.length > MAX_CLIENTS) {
        const idle = data.clients.findIndex((c) => !data.grants.some((g) => g.clientId === c.id));
        data.clients.splice(Math.max(0, idle), 1);
      }
      return true;
    });
    if (!stored) return send(response, 500, { error: 'server_error' });
    return send(response, 201, {
      client_id: client.id,
      client_id_issued_at: Math.floor(now / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: method,
      ...(clientSecret && { client_secret: clientSecret, client_secret_expires_at: 0 }),
    });
  }

  private async authorize(url: URL, response: http.ServerResponse): Promise<void> {
    const query = url.searchParams;
    const client = (await this.load()).clients.find((c) => c.id === query.get('client_id'));
    const redirectUri = query.get('redirect_uri') ?? '';
    // Errors are shown here, never redirected, until the redirect address is proven to be registered.
    if (!client || !client.redirectUris.includes(redirectUri)) {
      return page(response, 400, 'Sign-in refused', '<p>This client is not registered. Remove the connection and add it again.</p>');
    }
    const challenge = query.get('code_challenge') ?? '';
    if (query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
      return page(response, 400, 'Sign-in refused', '<p>The client did not use the required secure sign-in method.</p>');
    }
    const now = Date.now();
    if (now < this.blockedUntil) {
      return page(response, 429, 'Please wait', '<p>A sign-in was just refused. Wait half a minute and try again.</p>');
    }
    let pending = this.pending && this.pending.expires > now ? this.pending : null;
    if (pending && (pending.clientId !== client.id || pending.challenge !== challenge)) {
      return page(response, 429, 'Another sign-in is waiting', '<p>Answer it in TurboMesh first, then try again.</p>');
    }
    if (!pending) {
      pending = {
        id: secret(),
        clientId: client.id,
        clientName: client.name,
        destination: new URL(redirectUri).host,
        code: String(randomInt(0, 1_000_000)).padStart(6, '0'),
        redirectUri,
        state: query.get('state'),
        challenge,
        expires: now + PENDING_MS,
        decision: 'waiting',
      };
      this.pending = pending;
      const request: ApprovalRequest = {
        id: pending.id,
        clientName: pending.clientName,
        destination: pending.destination,
        code: pending.code,
      };
      this.emit('approval', request);
    }
    return this.waitingPage(response, pending);
  }

  private waitingPage(response: http.ServerResponse, pending: Pending): void {
    page(
      response,
      200,
      'Approve in TurboMesh',
      `<p>Open TurboMesh on your computer and check that it shows this code:</p><p class="code">${pending.code}</p>
       <p>Press <b>Allow</b> there only if the codes match and you started this sign-in.</p>`,
      `/authorize/wait?id=${pending.id}`,
    );
  }

  private wait(url: URL, response: http.ServerResponse): void {
    const pending = this.pending;
    if (!pending || pending.id !== url.searchParams.get('id') || pending.expires < Date.now()) {
      return page(response, 400, 'Sign-in expired', '<p>Start the connection again.</p>');
    }
    if (pending.decision === 'waiting') return this.waitingPage(response, pending);
    this.pending = null;
    const target = new URL(pending.redirectUri);
    if (pending.state !== null) target.searchParams.set('state', pending.state);
    if (pending.decision === 'allowed') {
      const code = secret();
      this.codes.set(sha256(code), {
        clientId: pending.clientId,
        redirectUri: pending.redirectUri,
        challenge: pending.challenge,
        expires: Date.now() + CODE_MS,
      });
      target.searchParams.set('code', code);
    } else {
      target.searchParams.set('error', 'access_denied');
    }
    response.writeHead(302, { location: target.toString(), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    response.end();
  }

  private async token(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    let form: URLSearchParams;
    try {
      form = new URLSearchParams(await read(request, 64 * 1024));
    } catch {
      return send(response, 400, { error: 'invalid_request' });
    }
    const client = (await this.load()).clients.find((c) => c.id === form.get('client_id'));
    if (!client) return send(response, 401, { error: 'invalid_client' });
    if (client.secretHash && !equal(sha256(form.get('client_secret') ?? ''), client.secretHash)) {
      return send(response, 401, { error: 'invalid_client' });
    }
    const access = secret();
    const refresh = secret();
    const expires = Date.now() + ACCESS_SECONDS * 1000;
    const issued = () =>
      send(response, 200, { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh });

    if (form.get('grant_type') === 'authorization_code') {
      const key = sha256(form.get('code') ?? '');
      const code = this.codes.get(key);
      // A code works once, whether or not the rest of the request is correct.
      this.codes.delete(key);
      const verifier = form.get('code_verifier') ?? '';
      if (
        !code ||
        code.expires < Date.now() ||
        code.clientId !== client.id ||
        code.redirectUri !== form.get('redirect_uri') ||
        !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
        !equal(sha256(verifier), code.challenge)
      ) {
        return send(response, 400, { error: 'invalid_grant' });
      }
      await this.change((data) => {
        // One live sign-in per client.
        data.grants = data.grants.filter((g) => g.clientId !== client.id);
        data.grants.push({
          id: secret(),
          clientId: client.id,
          accessHash: sha256(access),
          accessExpires: expires,
          refreshHash: sha256(refresh),
          previousRefreshHash: '',
          createdAt: new Date().toISOString(),
          lastUsedAt: null,
        });
      });
      return issued();
    }
    if (form.get('grant_type') === 'refresh_token') {
      const offered = sha256(form.get('refresh_token') ?? '');
      const renewed = await this.change((data) => {
        const reused = data.grants.find((g) => g.clientId === client.id && g.previousRefreshHash === offered);
        if (reused) {
          data.grants = data.grants.filter((g) => g !== reused);
          return false;
        }
        const grant = data.grants.find((g) => g.clientId === client.id && g.refreshHash === offered);
        if (!grant) return false;
        Object.assign(grant, {
          previousRefreshHash: grant.refreshHash,
          refreshHash: sha256(refresh),
          accessHash: sha256(access),
          accessExpires: expires,
        });
        return true;
      });
      return renewed ? issued() : send(response, 400, { error: 'invalid_grant' });
    }
    return send(response, 400, { error: 'unsupported_grant_type' });
  }

  private async mcp(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const offered = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(request.headers.authorization ?? '')?.[1];
    const stored = offered ? await this.load() : null;
    const hash = offered ? sha256(offered) : '';
    const grant = stored?.grants.find((g) => equal(g.accessHash, hash) && g.accessExpires > Date.now());
    if (!grant) {
      response.setHeader(
        'www-authenticate',
        `Bearer resource_metadata="${this.publicUrl}/.well-known/oauth-protected-resource/mcp"${offered ? ', error="invalid_token"' : ''}`,
      );
      return send(response, 401, { error: 'invalid_token' });
    }
    if (request.method !== 'POST') return send(response, 405, { error: 'method_not_allowed' });
    let body: unknown;
    try {
      body = JSON.parse(await read(request, 8 * 1024 * 1024));
    } catch {
      return send(response, 400, { error: 'invalid_json' });
    }
    // Noting the time at most once a minute avoids a disk write per request.
    if (!grant.lastUsedAt || Date.now() - Date.parse(grant.lastUsedAt) > 60_000) {
      await this.change((data) => {
        const current = data.grants.find((g) => g.id === grant.id);
        if (current) current.lastUsedAt = new Date().toISOString();
      });
    }
    await this.hub.serveMcp(request, response, this.context, body);
  }
}

async function read(request: http.IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error('Request too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function send(response: http.ServerResponse, status: number, body: object): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

function page(response: http.ServerResponse, status: number, title: string, body: string, refresh?: string): void {
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  });
  response.end(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
      `${refresh ? `<meta http-equiv="refresh" content="2;url=${escapeHtml(refresh)}">` : ''}<title>${escapeHtml(title)}</title>` +
      '<style>body{font:16px/1.5 system-ui,sans-serif;background:#121315;color:#e6e4df;max-width:34rem;margin:12vh auto;padding:0 20px}' +
      '.code{font:700 2.6rem/1 ui-monospace,monospace;letter-spacing:.2em;color:#3ecf9b}</style></head>' +
      `<body><h1>${escapeHtml(title)}</h1>${body}</body></html>`,
  );
}
