/**
 * gg-app:  serves the built interface.
 * gg-file: serves previewable files from inside project folders, and nothing else.
 */
import { protocol } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../../backend/files';

export const APP_ORIGIN = 'gg-app://studio';

const APP_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

const FILE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' gg-file: data: blob:",
  'media-src gg-file: blob:',
  "connect-src 'self' gg-file: blob: data:",
  'frame-src gg-game:',
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Games made by agents run offline in a sandboxed frame: scripts and styles of their own, nothing else. */
const GAME_CSP = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

const GAME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export function declareSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'gg-app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: 'gg-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
    { scheme: 'gg-game', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  ]);
}

const denied = (status: number) => new Response('', { status });

export function handleSchemes(rendererDir: string, projectDirectory: (id: string) => Promise<string>): void {
  protocol.handle('gg-app', async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'studio') return denied(404);
    try {
      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
      const file = resolveInside(rendererDir, relative);
      const type = APP_TYPES[path.extname(file).toLowerCase()];
      if (!type) return denied(404);
      return new Response(new Uint8Array(await fs.readFile(file)), {
        headers: { 'content-type': type, 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' },
      });
    } catch {
      return denied(404);
    }
  });

  protocol.handle('gg-file', async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'project') return denied(404);
    try {
      const [projectId = '', ...rest] = url.pathname.replace(/^\/+/, '').split('/').map(decodeURIComponent);
      const root = await projectDirectory(projectId);
      const file = await fs.realpath(resolveInside(root, rest.join('/')));
      resolveInside(await fs.realpath(root), file);
      const type = FILE_TYPES[path.extname(file).toLowerCase()];
      if (!type) return denied(403);
      return new Response(new Uint8Array(await fs.readFile(file)), {
        headers: {
          'content-type': type,
          'access-control-allow-origin': APP_ORIGIN,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        },
      });
    } catch {
      return denied(404);
    }
  });

  // gg-game://game/<projectId>/<file> serves a 2D game's web/ folder.
  protocol.handle('gg-game', async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'game') return denied(404);
    try {
      const [projectId = '', ...rest] = url.pathname.replace(/^\/+/, '').split('/').map(decodeURIComponent);
      const root = path.join(await projectDirectory(projectId), 'web');
      const file = await fs.realpath(resolveInside(root, rest.join('/') || 'index.html'));
      resolveInside(await fs.realpath(root), file);
      const type = GAME_TYPES[path.extname(file).toLowerCase()];
      if (!type) return denied(403);
      return new Response(new Uint8Array(await fs.readFile(file)), {
        headers: { 'content-type': type, 'content-security-policy': GAME_CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' },
      });
    } catch {
      return denied(404);
    }
  });
}
