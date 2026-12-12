import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createStudio } from '../backend/studio';

export const resourceRoot = path.resolve(import.meta.dirname, '..');

export async function temporaryStudio() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gamegem-test-'));
  const studio = createStudio({
    dataDir: path.join(root, 'data'),
    resourceRoot,
    defaultProjectsDir: path.join(root, 'projects'),
  });
  await studio.start();
  return {
    root,
    studio,
    async close() {
      await studio.stop();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

export async function connect(url: string, token: string): Promise<Client> {
  const client = new Client({ name: 'studio-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  return client;
}

/** Connects the way an agent run does: as the studio's builder, bound to one project. */
export async function connectAs(studio: ReturnType<typeof createStudio>, projectId: string) {
  const role = await studio.library.builder();
  const grant = studio.hub.grant({ projectId, role, runId: 'run-test', actor: role.title });
  return { client: await connect(grant.url, grant.token), grant };
}

export type CallResult = { content: { type: string; text?: string; data?: string }[]; isError?: boolean };

export async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<CallResult> {
  return (await client.callTool({ name, arguments: args }, undefined, { timeout: 600_000 })) as CallResult;
}

export function parsed<T = any>(result: CallResult): T {
  const text = result.content.find((c) => c.type === 'text')?.text ?? '';
  if (result.isError && !text.startsWith('{')) throw new Error(text);
  return JSON.parse(text) as T;
}

/** A small PNG made in memory, so tests need no picture files. pixel returns [r, g, b, a] from 0 to 255. */
export function makePng(width: number, height: number, pixel: (x: number, y: number) => number[]): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) raw.set(pixel(x, y), y * (width * 4 + 1) + 1 + x * 4);
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])));
    return Buffer.concat([head, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
