/**
 * 2D games and art are plain web files. This module holds the checks that need no browser, and the
 * interface of the browser that the desktop application provides to look at the results.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { resolveInside, toPosix } from './files';

export type WebInput =
  | { type: 'key'; key: string; ms: number }
  | { type: 'click'; x: number; y: number }
  | { type: 'wait'; ms: number };

export interface WebCapture {
  png: Buffer;
  console: string[];
  errors: string[];
}

/** Implemented by the Electron main process: a hidden browser window that is thrown away after each use. */
export interface WebRunner {
  /** Draws a standalone SVG on a transparent background. */
  rasterize(svg: string, size: number): Promise<Buffer>;
  /** Opens web/<entry> of a project, sends the inputs, waits, and returns a picture and console output. */
  run(options: { projectId: string; entry: string; waitMs: number; inputs: WebInput[]; width: number; height: number }): Promise<WebCapture>;
}

export const WEB_EXTENSIONS = new Set(['.html', '.js', '.css', '.json', '.svg', '.txt', '.md']);
export const MAX_WEB_FILE = 600_000;

/** Resolves a path inside the project's web/ folder, refusing anything outside it. */
export function webPath(projectDir: string, relative: string): string {
  const root = path.join(projectDir, 'web');
  return resolveInside(root, relative.replace(/^web[\\/]/, ''));
}

export interface SvgCheck {
  ok: boolean;
  problems: string[];
}

/** An SVG is shown in the studio and downloaded by the user, so it must not run code or load anything. */
export function checkSvg(svg: string): SvgCheck {
  const problems: string[] = [];
  const text = svg.replace(/^﻿/, '').trim();
  if (Buffer.byteLength(text) > 800_000) problems.push('The SVG is larger than 800 KB.');
  if (!/^(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) problems.push('The file must start with an <svg> element.');
  if (!/<svg[^>]*\sxmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/i.test(text)) problems.push('The <svg> element needs xmlns="http://www.w3.org/2000/svg".');
  if (!/<\/svg>\s*$/i.test(text)) problems.push('The file must end with </svg>.');
  if (!/viewBox\s*=/.test(text) && !/<svg[^>]*\swidth\s*=/.test(text)) problems.push('Give the <svg> a viewBox, for example viewBox="0 0 512 512".');
  if (/<script[\s>]/i.test(text)) problems.push('Scripts are not allowed in SVG.');
  if (/<foreignObject[\s>]/i.test(text)) problems.push('foreignObject is not allowed.');
  if (/\son[a-z]+\s*=/i.test(text)) problems.push('Event attributes such as onclick are not allowed.');
  if (/(href|src)\s*=\s*["']\s*(https?:|\/\/|file:|javascript:)/i.test(text)) problems.push('External links and images are not allowed. Draw everything inline.');
  if (/url\(\s*["']?\s*(https?:|\/\/|file:)/i.test(text)) problems.push('External url() references are not allowed.');
  if (/@import/i.test(text)) problems.push('@import is not allowed.');
  return { ok: !problems.length, problems };
}

export interface WebProblem {
  file: string;
  message: string;
}

/**
 * Static checks of a 2D game folder: an index.html exists, every local file it names exists, nothing
 * is fetched from the internet, and every script parses. Scripts must be classic scripts: modules
 * are rejected because they cannot be checked here and need a web server to load.
 */
export async function checkWebGame(projectDir: string): Promise<{ files: number; problems: WebProblem[] }> {
  const root = path.join(projectDir, 'web');
  const problems: WebProblem[] = [];
  const files: string[] = [];
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) await walk(full);
      else files.push(toPosix(path.relative(root, full)));
    }
  };
  await walk(root);
  if (!files.includes('index.html')) {
    problems.push({ file: 'index.html', message: 'web/index.html does not exist. It is the game’s entry point.' });
    return { files: files.length, problems };
  }
  const exists = (relative: string) => files.includes(relative.replace(/^\.?\//, '').split(/[?#]/)[0]!);
  for (const file of files.filter((f) => f.endsWith('.html') || f.endsWith('.js') || f.endsWith('.css'))) {
    const text = await fs.readFile(path.join(root, file), 'utf8');
    // Tags, fetches and imports that point at the internet. The game runs offline.
    if (/\s(src|href)\s*=\s*["'](https?:)?\/\//i.test(text) || /(fetch|import|XMLHttpRequest|open)\s*\([^)]*["']https?:\/\//i.test(text)) {
      problems.push({ file, message: 'Loads something from the internet. The game must run offline: put everything in web/.' });
    }
    if (file.endsWith('.js')) {
      if (/^\s*(import|export)\s/m.test(text)) {
        problems.push({ file, message: 'Uses import/export. Use classic scripts: <script src="…"></script> in order, sharing globals.' });
      } else {
        try {
          new vm.Script(text, { filename: file });
        } catch (error) {
          problems.push({ file, message: `Syntax error: ${(error as Error).message}` });
        }
      }
    }
    if (file.endsWith('.html')) {
      for (const match of text.matchAll(/<(?:script|link|img|audio|source)\b[^>]*?\s(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
        const target = match[1]!;
        if (/^(https?:|\/\/|data:|#|mailto:)/i.test(target)) continue;
        if (!exists(path.posix.join(path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file), target))) {
          problems.push({ file, message: `References ${target}, which does not exist in web/.` });
        }
      }
      if (/<script[^>]*type\s*=\s*["']module["']/i.test(text)) {
        problems.push({ file, message: 'Uses <script type="module">. Use classic scripts so the game loads from files.' });
      }
    }
  }
  return { files: files.length, problems };
}
