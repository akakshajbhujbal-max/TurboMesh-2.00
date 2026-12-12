/**
 * Internet access: the MCP library's own OAuth client signs in the way a service such as Claude
 * does, and everything that should be refused is refused. Runs on this computer without TLS; the
 * real HTTPS address comes from the user's Cloudflare Tunnel.
 */
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAllowedRedirect, type ApprovalRequest } from '../backend/remote/gateway';
import { call, connect, parsed, temporaryStudio } from './helpers';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

function request(url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const outgoing = http.request(url, { method: options.method ?? 'GET', headers: options.headers }, (response) => {
      let body = '';
      response.on('data', (d) => (body += d));
      response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body }));
    });
    outgoing.on('error', reject);
    outgoing.end(options.body);
  });
}

describe('internet sign-in', () => {
  let env: Awaited<ReturnType<typeof temporaryStudio>>;
  let base = '';
  const approvals: ApprovalRequest[] = [];
  let answer: boolean | null = true;

  beforeAll(async () => {
    env = await temporaryStudio();
    const { gateway } = env.studio.remote;
    gateway.on('approval', (asked: ApprovalRequest) => {
      approvals.push(asked);
      if (answer !== null) gateway.decide(asked.id, answer);
    });
    await gateway.start(0, '');
    base = gateway.address;
  });
  afterAll(() => env?.close());

  /** What the user's browser does: open the page, then follow it until it redirects back. */
  async function browse(authorizeUrl: string) {
    const first = await request(authorizeUrl);
    const next = /url=([^"]+)"/.exec(first.body)?.[1]?.replaceAll('&amp;', '&');
    const done = next ? await request(new URL(next, base).toString()) : null;
    return { first, done, redirect: done?.headers.location ? new URL(done.headers.location) : null };
  }

  class Provider implements OAuthClientProvider {
    redirectUrl = CALLBACK;
    clientMetadata = { client_name: 'Claude', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' };
    info: any;
    saved: any;
    verifier = '';
    authorizeUrl = '';
    clientInformation = () => this.info;
    saveClientInformation = (info: any) => void (this.info = info);
    tokens = () => this.saved;
    saveTokens = (tokens: any) => void (this.saved = tokens);
    redirectToAuthorization = (url: URL) => void (this.authorizeUrl = url.toString());
    saveCodeVerifier = (value: string) => void (this.verifier = value);
    codeVerifier = () => this.verifier;
  }

  const provider = new Provider();

  async function connectRemote() {
    const client = new Client({ name: 'remote-client', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: provider }));
    return client;
  }

  it('tells an unsigned client where to sign in', async () => {
    const reply = await request(`${base}/mcp`, { method: 'POST', body: '{}' });
    expect(reply.status).toBe(401);
    expect(reply.headers['www-authenticate']).toContain(`${base}/.well-known/oauth-protected-resource/mcp`);
  });

  it('signs in with the standard client after approval, then works with the studio', async () => {
    expect(await auth(provider, { serverUrl: `${base}/mcp` })).toBe('REDIRECT');
    const { first, redirect } = await browse(provider.authorizeUrl);
    expect(approvals.at(-1)).toMatchObject({ clientName: 'Claude', destination: 'claude.ai' });
    expect(first.body).toContain(approvals.at(-1)!.code);
    expect(redirect!.origin + redirect!.pathname).toBe(CALLBACK);
    expect(await auth(provider, { serverUrl: `${base}/mcp`, authorizationCode: redirect!.searchParams.get('code')! })).toBe('AUTHORIZED');

    const client = await connectRemote();
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['studio_list_projects', 'unreal_start', 'blender_render_views']));
    // Code execution was not granted to internet clients.
    expect(names).not.toContain('blender_execute');
    const made = parsed(await call(client, 'studio_create_project', { name: 'From the internet', brief: 'Made through the gateway.' }));
    expect(parsed(await call(client, 'project_get')).name).toBe('From the internet');
    expect(made.open_project).toBeTruthy();
    expect(await env.studio.remote.gateway.clients()).toMatchObject([{ name: 'Claude' }]);
    await client.close();
  });

  it('stores only fingerprints of the tokens', async () => {
    const file = await fs.readFile(path.join(env.root, 'data', 'remote-auth.json'), 'utf8');
    expect(file).not.toContain(provider.saved.access_token);
    expect(file).not.toContain(provider.saved.refresh_token);
  });

  it('keeps local and internet keys apart', async () => {
    const role = await env.studio.library.builder();
    const [project] = await env.studio.projects.list();
    const internal = env.studio.hub.grant({ projectId: project!.id, role, runId: 'r', actor: 'D' });
    const withInternal = await request(`${base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${internal.token}` }, body: '{}' });
    expect(withInternal.status).toBe(401);
    await expect(connect(env.studio.hub.url, provider.saved.access_token)).rejects.toThrow();
  });

  it('accepts only the configured host name', async () => {
    const reply = await request(`${base}/.well-known/oauth-authorization-server`, { headers: { host: 'attacker.example' } });
    expect(reply.status).toBe(403);
  });

  it('rotates refresh tokens and ends the sign-in if an old one is replayed', async () => {
    const refresh = (token: string) =>
      request(`${base}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token, client_id: provider.info.client_id }).toString(),
      });
    const old = provider.saved.refresh_token;
    const renewed = await refresh(old);
    expect(renewed.status).toBe(200);
    expect((await refresh(old)).status).toBe(400);
    expect((await refresh(JSON.parse(renewed.body).refresh_token)).status).toBe(400);
    expect(await env.studio.remote.gateway.clients()).toEqual([]);
  });

  const register = async (redirect = CALLBACK) =>
    request(`${base}/register`, { method: 'POST', body: JSON.stringify({ client_name: '<b>Sneaky</b>', redirect_uris: [redirect] }) });
  const authorizeUrl = (clientId: string, challenge: string, redirect = CALLBACK) =>
    `${base}/authorize?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 's1' })}`;
  const pkce = () => {
    const verifier = randomBytes(32).toString('base64url');
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
  };
  const exchange = (clientId: string, code: string, verifier: string) =>
    request(`${base}/token`, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: CALLBACK, code_verifier: verifier }).toString(),
    });

  it('never redirects to an address the client did not register', async () => {
    expect((await register('http://evil.example/cb')).status).toBe(400);
    const { client_id: id } = JSON.parse((await register()).body);
    const reply = await request(authorizeUrl(id, pkce().challenge, 'https://evil.example/cb'));
    expect(reply.status).toBe(400);
    expect(reply.headers.location).toBeUndefined();
    expect(isAllowedRedirect('javascript:alert(1)')).toBe(false);
  });

  it('rejects a wrong verifier and lets a code be used only once', async () => {
    const { client_id: id } = JSON.parse((await register()).body);
    const keys = pkce();
    const { first, redirect } = await browse(authorizeUrl(id, keys.challenge));
    expect(first.body).not.toContain('<b>Sneaky');
    const code = redirect!.searchParams.get('code')!;
    expect(redirect!.searchParams.get('state')).toBe('s1');
    expect((await exchange(id, code, pkce().verifier)).status).toBe(400);
    expect((await exchange(id, code, keys.verifier)).status).toBe(400);
  });

  it('allows one waiting request at a time and honours a refusal', async () => {
    const one = JSON.parse((await register()).body).client_id;
    const two = JSON.parse((await register()).body).client_id;
    answer = null;
    const waiting = await request(authorizeUrl(one, pkce().challenge));
    expect(waiting.status).toBe(200);
    expect((await request(authorizeUrl(two, pkce().challenge))).status).toBe(429);
    const asked = approvals.at(-1)!;
    env.studio.remote.gateway.decide(asked.id, false);
    const result = await request(`${base}/authorize/wait?id=${asked.id}`);
    expect(new URL(result.headers.location!).searchParams.get('error')).toBe('access_denied');
    // A short pause follows a refusal, so a stranger cannot keep raising the dialog.
    expect((await request(authorizeUrl(two, pkce().challenge))).status).toBe(429);
    answer = true;
  });

  it('limits how fast new clients can register', async () => {
    let last = 201;
    for (let i = 0; i < 25 && last === 201; i += 1) last = (await register()).status;
    expect(last).toBe(429);
  });

  it('signs everyone out on request', async () => {
    await env.studio.remote.gateway.revokeAll();
    await expect(connectRemote()).rejects.toThrow();
  });
});
