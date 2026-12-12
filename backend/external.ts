/** The permanent token and copy-ready settings for connecting an outside AI client. */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ClientKind, Role } from '../shared/types';
import { MCP_SERVER_NAME } from './agents/types';

export const EXTERNAL_ROLE: Role = {
  id: 'external',
  title: 'External AI',
  toolGroups: ['studio', 'project', 'blender', 'unreal', 'web'],
  instructions: '',
};

export class ExternalToken {
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'external-token');
  }

  async get(): Promise<string> {
    try {
      const saved = (await fs.readFile(this.file, 'utf8')).trim();
      if (/^[a-f0-9]{64}$/.test(saved)) return saved;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return this.renew();
  }

  async renew(): Promise<string> {
    const token = randomBytes(32).toString('hex');
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, token, { encoding: 'utf8', mode: 0o600 });
    return token;
  }
}

export interface SnippetInput {
  url: string;
  token: string;
  /** A program that can run the stdio bridge, and the bridge script. */
  runtime: { command: string; env: Record<string, string> };
  bridge: string;
}

export function clientSetup(kind: ClientKind, input: SnippetInput): string {
  const authorization = `Bearer ${input.token}`;
  const name = MCP_SERVER_NAME;
  switch (kind) {
    case 'claude-code':
      return `claude mcp add --scope user --transport http ${name} ${input.url} --header "Authorization: ${authorization}"`;
    case 'codex':
      return [
        `[mcp_servers.${name}]`,
        `url = ${JSON.stringify(input.url)}`,
        `http_headers = { Authorization = ${JSON.stringify(authorization)} }`,
        'tool_timeout_sec = 900',
        '',
      ].join('\n');
    case 'hermes':
      return [
        'mcp_servers:',
        `  ${name}:`,
        `    url: ${JSON.stringify(input.url)}`,
        '    headers:',
        `      Authorization: ${JSON.stringify(authorization)}`,
        '    timeout: 900',
        '',
      ].join('\n');
    case 'claude-desktop':
      // Claude Desktop's config file starts local programs, so it goes through the stdio bridge.
      return JSON.stringify(
        {
          mcpServers: {
            [name]: {
              command: input.runtime.command,
              args: [input.bridge],
              env: { ...input.runtime.env, GAMEGEM_MCP_URL: input.url, GAMEGEM_MCP_TOKEN: input.token },
            },
          },
        },
        null,
        2,
      );
    case 'json':
      return JSON.stringify(
        { mcpServers: { [name]: { type: 'http', url: input.url, headers: { Authorization: authorization } } } },
        null,
        2,
      );
  }
}

