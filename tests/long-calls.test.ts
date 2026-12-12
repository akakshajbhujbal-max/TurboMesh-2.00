/**
 * Slow tools must not be cut off. Clients give up on a silent request after about five minutes, so
 * the server has to send something well before that, starting with the response headers.
 */
import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { McpHub } from '../backend/mcp/hub';
import { defineTool, json } from '../backend/mcp/tool';
import type { Role } from '../shared/types';
import { call, connect, parsed } from './helpers';

const role: Role = { id: 'builder', title: 'B', toolGroups: ['project'], instructions: '' };

const slow = defineTool({
  name: 'slow',
  group: 'project',
  description: 'Waits, then answers.',
  input: {},
  async handler() {
    await new Promise((resolve) => setTimeout(resolve, 900));
    return json({ finished: true });
  },
});

describe('long tool calls', () => {
  it('sends headers and keep-alive lines while the tool is still running', async () => {
    const hub = new McpHub([slow], undefined, 100);
    await hub.start();
    const grant = hub.grant({ projectId: 'prj-1', role, runId: 'r', actor: 'D' });
    const started = Date.now();
    const result = await new Promise<{ headersAfter: number; firstByteAfter: number; body: string }>((resolve, reject) => {
      const request = http.request(
        grant.url,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${grant.token}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
        },
        (response) => {
          const headersAfter = Date.now() - started;
          let firstByteAfter = 0;
          let body = '';
          response.on('data', (chunk) => {
            firstByteAfter ||= Date.now() - started;
            body += chunk;
          });
          response.on('end', () => resolve({ headersAfter, firstByteAfter, body }));
        },
      );
      request.on('error', reject);
      request.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'slow', arguments: {} } }));
    });
    expect(result.headersAfter).toBeLessThan(600);
    expect(result.firstByteAfter).toBeLessThan(600);
    expect(result.body).toContain(': working');
    expect(result.body).toContain('finished');
    // The standard client still reads the reply with the comment lines in it.
    const client = await connect(grant.url, grant.token);
    expect(parsed(await call(client, 'slow'))).toEqual({ finished: true });
    await client.close();
    await hub.stop();
  });
});
