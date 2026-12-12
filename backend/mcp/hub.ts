/**
 * The studio's MCP server (Streamable HTTP, loopback only). Each agent run receives its own
 * bearer token, which decides the project it may touch and the tools it can see.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { ExternalAccess, McpInfo } from '../../shared/types';
import type { StudioTool, ToolContext, ToolResult } from './tool';

const MAX_BODY = 8 * 1024 * 1024;

export class McpHub {
  private server: http.Server | null = null;
  private port = 0;
  private readonly grants = new Map<string, ToolContext>();
  private external: { token: string; context: ToolContext; client: string; at: string | null } | null = null;
  private externalError = '';

  constructor(
    private readonly tools: StudioTool[],
    private readonly onError: (context: ToolContext, tool: string, message: string) => void = () => undefined,
    private readonly keepAliveMs = 15_000,
  ) {
    const names = new Set<string>();
    for (const tool of tools) {
      if (names.has(tool.name)) throw new Error(`Duplicate tool name: ${tool.name}`);
      names.add(tool.name);
    }
  }

  get url(): string {
    return this.port ? `http://127.0.0.1:${this.port}/mcp` : '';
  }

  info(): McpInfo {
    return {
      running: this.server !== null,
      url: this.url,
      tools: this.tools.map(({ name, group, description }) => ({ name, group, description })),
      external: this.externalAccess(),
    };
  }

  externalAccess(): ExternalAccess {
    return {
      enabled: this.external !== null || this.externalError !== '',
      url: this.external ? this.url : '',
      error: this.externalError,
      lastClient: this.external?.client ?? '',
      lastRequestAt: this.external?.at ?? null,
      projectId: this.external?.context.projectId ?? '',
    };
  }

  /** Accepts a permanent token from an outside client. Its open project survives token changes. */
  allowExternal(token: string, context: ToolContext): void {
    const previous = this.external;
    if (previous) this.grants.delete(previous.token);
    this.external = { token, context: previous?.context ?? context, client: '', at: null };
    this.grants.set(token, this.external.context);
    this.externalError = '';
  }

  denyExternal(error = ''): void {
    if (this.external) this.grants.delete(this.external.token);
    this.external = null;
    this.externalError = error;
  }

  /** Port 0 picks a free port. */
  async start(port = 0): Promise<void> {
    if (this.server) return;
    const server = http.createServer((request, response) => {
      this.handle(request, response).catch((error: Error) => {
        console.error('MCP request failed:', error);
        if (!response.headersSent) reply(response, 500, 'Internal error');
        else response.end();
      });
    });
    // Renders and validation can take many minutes.
    server.requestTimeout = 0;
    server.timeout = 0;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    this.port = 0;
    this.grants.clear();
    this.external = null;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  grant(context: ToolContext): { url: string; token: string } {
    if (!this.server) throw new Error('The studio tool server is not running.');
    const token = randomBytes(32).toString('hex');
    this.grants.set(token, context);
    return { url: this.url, token };
  }

  revoke(token: string): void {
    this.grants.delete(token);
  }

  private authorise(header: string | undefined): ToolContext | null {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(header ?? '')?.[1];
    if (!token) return null;
    const offered = Buffer.from(token);
    for (const [known, context] of this.grants) {
      if (timingSafeEqual(offered, Buffer.from(known))) return context;
    }
    return null;
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    // Host and Origin checks stop web pages (including DNS rebinding) from reaching local tools.
    const host = request.headers.host ?? '';
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return reply(response, 403, 'Forbidden host');
    if (request.headers.origin !== undefined) return reply(response, 403, 'Browser requests are not accepted');
    if (new URL(request.url ?? '/', 'http://127.0.0.1').pathname !== '/mcp') return reply(response, 404, 'Not found');
    const context = this.authorise(request.headers.authorization);
    if (!context) return reply(response, 401, 'Missing or expired token');
    if (request.method !== 'POST') return reply(response, 405, 'Only POST is supported');

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) return reply(response, 413, 'Request too large');
      chunks.push(chunk as Buffer);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return reply(response, 400, 'Invalid JSON');
    }

    const external = this.external;
    if (external && context === external.context) {
      external.at = new Date().toISOString();
      const message = body as { method?: string; params?: { clientInfo?: { name?: unknown; version?: unknown } } };
      const client = message.method === 'initialize' ? message.params?.clientInfo : undefined;
      if (client) external.client = `${String(client.name)} ${String(client.version ?? '')}`.trim().slice(0, 80);
    }

    await this.serveMcp(request, response, context, body);
  }

  /** Answers one MCP message for an already authenticated caller. */
  async serveMcp(request: http.IncomingMessage, response: http.ServerResponse, context: ToolContext, body: unknown): Promise<void> {
    const mcp = await this.serverFor(context);
    // Replies are event streams. Web clients (Node's included) abandon a request that stays silent
    // for five minutes, and builds and editor starts take longer, so comment lines are sent while a
    // tool runs. Event stream readers ignore them.
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const keepAlive = setInterval(() => {
      if (response.headersSent && !response.writableEnded) response.write(': working\n\n');
    }, this.keepAliveMs);
    response.on('close', () => {
      clearInterval(keepAlive);
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(request, response, body);
  }

  private async serverFor(context: ToolContext): Promise<McpServer> {
    const mcp = new McpServer(
      { name: 'the-game-gem', version: '0.1.0' },
      {
        instructions: context.role.toolGroups.includes('studio')
          ? 'Tools of TurboMesh studio. Call studio_list_projects, then studio_open_project (or studio_create_project), then project_get. Read studio_read_guide and the relevant skill before working.'
          : 'Tools of TurboMesh studio. Call project_get first. Read the relevant skill before producing assets.',
      },
    );
    for (const tool of this.tools) {
      if (!context.role.toolGroups.includes(tool.group)) continue;
      if (tool.enabled && !(await tool.enabled(context))) continue;
      mcp.registerTool(
        tool.name,
        {
          description: tool.description,
          inputSchema: tool.input,
          annotations: { readOnlyHint: tool.readOnly === true, openWorldHint: false },
        },
        (async (args: Record<string, unknown>): Promise<ToolResult> => {
          try {
            if (tool.needsProject !== false && !context.projectId) {
              throw new Error('No project is open. Call studio_list_projects, then studio_open_project.');
            }
            return await tool.handler(args, context);
          } catch (error) {
            const message = (error as Error).message;
            this.onError(context, tool.name, message);
            return { content: [{ type: 'text', text: message }], isError: true };
          }
        }) as never,
      );
    }
    return mcp;
  }
}

function reply(response: http.ServerResponse, status: number, message: string): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ error: message }));
}
