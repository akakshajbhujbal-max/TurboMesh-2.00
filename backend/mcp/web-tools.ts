/** Tools for 2D games (web files in web/) and 2D art (SVG assets). */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { resolveInside, toPosix } from '../files';
import type { ProjectStore } from '../projects';
import { checkSvg, checkWebGame, MAX_WEB_FILE, WEB_EXTENSIONS, webPath, type WebInput, type WebRunner } from '../web';
import { defineTool, json, type StudioTool, type ToolContent } from './tool';

const NO_RUNNER =
  'The preview browser is not available in this session, so the picture could not be made. The files were still checked and saved.';

export function webTools(projects: ProjectStore, runner: () => WebRunner | null, libraryRoot: () => string): StudioTool[] {
  const png = (data: Buffer): ToolContent => ({ type: 'image', mimeType: 'image/png', data: data.toString('base64') });

  return [
    defineTool({
      name: 'web_write_file',
      group: 'web',
      description:
        'Write one file of the 2D game into its web/ folder (index.html, game.js, style.css, levels.json, sprites as .svg). ' +
        'Use classic scripts only (<script src="game.js"></script>, no import/export, no modules), draw with a <canvas>, and load nothing from the internet. ' +
        'Write whole files; split large games across several .js files loaded in order.',
      input: { path: z.string().min(1).max(200), content: z.string().max(MAX_WEB_FILE) },
      async handler(args, context) {
        const directory = await projects.directory(context.projectId);
        const file = webPath(directory, args.path);
        const extension = path.extname(file).toLowerCase();
        if (!WEB_EXTENSIONS.has(extension)) {
          throw new Error(`Files of type ${extension || '(none)'} cannot be written. Allowed: ${[...WEB_EXTENSIONS].join(' ')}.`);
        }
        if (extension === '.svg') {
          const verdict = checkSvg(args.content);
          if (!verdict.ok) throw new Error(`Not a safe SVG: ${verdict.problems.join(' ')}`);
        }
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, args.content, 'utf8');
        const relative = toPosix(path.relative(path.join(directory, 'web'), file));
        await projects.log(context.projectId, context.actor, `Wrote web/${relative}.`);
        return json({ written: `web/${relative}`, bytes: Buffer.byteLength(args.content) });
      },
    }),
    defineTool({
      name: 'web_read_file',
      group: 'web',
      readOnly: true,
      description: 'Read one file of the 2D game from web/.',
      input: { path: z.string().min(1).max(200) },
      async handler(args, context) {
        const file = webPath(await projects.directory(context.projectId), args.path);
        return { content: [{ type: 'text', text: await fs.readFile(file, 'utf8') }] };
      },
    }),
    defineTool({
      name: 'web_list_files',
      group: 'web',
      readOnly: true,
      description: 'List the files of the 2D game with their sizes.',
      input: {},
      async handler(_args, context) {
        const root = path.join(await projects.directory(context.projectId), 'web');
        const found: { path: string; bytes: number }[] = [];
        const walk = async (folder: string): Promise<void> => {
          for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
            const full = path.join(folder, entry.name);
            if (entry.isDirectory()) await walk(full);
            else found.push({ path: toPosix(path.relative(root, full)), bytes: (await fs.stat(full)).size });
          }
        };
        await walk(root);
        return json({ files: found });
      },
    }),
    defineTool({
      name: 'web_check',
      group: 'web',
      readOnly: true,
      description:
        'Check the 2D game without running it: index.html exists, every file it names exists, nothing is loaded from the internet, every script parses. Run it after writing files and fix every problem.',
      input: {},
      async handler(_args, context) {
        const result = await checkWebGame(await projects.directory(context.projectId));
        return { ...json({ ...result, ok: !result.problems.length }), isError: result.problems.length > 0 };
      },
    }),
    defineTool({
      name: 'web_screenshot',
      group: 'web',
      readOnly: true,
      description:
        'Run the 2D game in a hidden browser, optionally press keys or click, wait, and return a picture plus everything the game wrote to the console and any errors. ' +
        'Use it to see and play-test the game. Example inputs: [{"type":"key","key":"ArrowRight","ms":600},{"type":"click","x":200,"y":150}].',
      input: {
        wait_ms: z.number().int().min(0).max(15000).optional().describe('How long to let the game run before the picture. Default 800.'),
        width: z.number().int().min(320).max(1920).optional(),
        height: z.number().int().min(240).max(1080).optional(),
        inputs: z
          .array(
            z.discriminatedUnion('type', [
              z.object({ type: z.literal('key'), key: z.string().min(1).max(20), ms: z.number().int().min(0).max(5000) }),
              z.object({ type: z.literal('click'), x: z.number().int().min(0).max(4000), y: z.number().int().min(0).max(4000) }),
              z.object({ type: z.literal('wait'), ms: z.number().int().min(0).max(5000) }),
            ]),
          )
          .max(40)
          .optional(),
      },
      async handler(args, context) {
        const active = runner();
        if (!active) throw new Error(NO_RUNNER);
        const directory = await projects.directory(context.projectId);
        const check = await checkWebGame(directory);
        if (check.problems.length) {
          return { ...json({ ran: false, problems: check.problems }), isError: true };
        }
        const capture = await active.run({
          projectId: context.projectId,
          entry: 'index.html',
          waitMs: args.wait_ms ?? 800,
          inputs: (args.inputs ?? []) as WebInput[],
          width: args.width ?? 960,
          height: args.height ?? 540,
        });
        return {
          content: [
            { type: 'text', text: JSON.stringify({ ran: true, errors: capture.errors, console: capture.console.slice(-40) }, null, 1) },
            png(capture.png),
          ],
          isError: capture.errors.length > 0,
        };
      },
    }),
    defineTool({
      name: 'web_add_library',
      group: 'web',
      description:
        'Add a bundled library to the game, offline. "three" is three.js (3D graphics): it writes web/vendor/three.min.js; add <script src="vendor/three.min.js"></script> before your own scripts and use the global THREE. ' +
        'Use it for any 3D game. Do not write it again if web/vendor/three.min.js already exists.',
      input: { name: z.enum(['three']) },
      async handler(args, context) {
        const directory = await projects.directory(context.projectId);
        const source = path.join(libraryRoot(), 'integrations', 'web', 'three.min.js');
        const target = path.join(directory, 'web', 'vendor', 'three.min.js');
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(source, target);
        return json({ added: 'web/vendor/three.min.js', use: '<script src="vendor/three.min.js"></script>', global: 'THREE', name: args.name });
      },
    }),
    defineTool({
      name: 'web_import_reference',
      group: 'web',
      description:
        'Copy an image or sound the person attached (from references/) into the game as web/assets/<name>, so the game can load it (img.src = "assets/<name>"). Allowed: png, jpg, webp, gif, svg, mp3, wav, ogg. These are the person’s own files: use them as they ask.',
      input: { path: z.string().min(1).max(300), as: z.string().min(1).max(80).optional() },
      async handler(args, context) {
        const directory = await projects.directory(context.projectId);
        const source = await fs.realpath(resolveInside(directory, args.path)).catch(() => {
          throw new Error(`There is no file ${args.path}. Call project_get to see the attached references.`);
        });
        resolveInside(await fs.realpath(directory), source);
        const extension = path.extname(source).toLowerCase();
        if (!['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.mp3', '.wav', '.ogg'].includes(extension)) {
          throw new Error(`Files of type ${extension || '(none)'} cannot be used in a 2D game.`);
        }
        const info = await fs.stat(source);
        if (info.size > 20 * 1024 * 1024) throw new Error('The file is larger than 20 MB.');
        if (extension === '.svg') {
          const verdict = checkSvg(await fs.readFile(source, 'utf8'));
          if (!verdict.ok) throw new Error(`Not a safe SVG: ${verdict.problems.join(' ')}`);
        }
        const wanted = (args.as ?? path.basename(source)).replace(/[^A-Za-z0-9._-]+/g, '_');
        const target = path.join(directory, 'web', 'assets', wanted.toLowerCase().endsWith(extension) ? wanted : `${wanted}${extension}`);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(source, target);
        return json({ copied: `web/assets/${path.basename(target)}`, use: `assets/${path.basename(target)}` });
      },
    }),
    defineTool({
      name: 'sprite_save',
      group: 'web',
      description:
        'Save a finished piece of 2D art as an SVG asset. Provide the whole SVG (with xmlns and a viewBox, everything drawn inline, no scripts or external links). ' +
        'The studio draws it and returns the picture so you can judge it. Saving under the same name replaces the earlier version. Use this for sprites, icons, backgrounds, tiles, characters and illustrations.',
      input: {
        name: z.string().min(1).max(60),
        svg: z.string().min(20).max(800_000),
        size: z.number().int().min(128).max(2048).optional().describe('Pixel size of the picture and PNG. Default 512.'),
      },
      async handler(args, context) {
        const verdict = checkSvg(args.svg);
        if (!verdict.ok) throw new Error(`Not saved. ${verdict.problems.join(' ')}`);
        const stem = args.name.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
        if (!stem) throw new Error('The name needs at least one letter or digit.');
        const directory = await projects.directory(context.projectId);
        const folder = path.join(directory, 'exports', stem);
        await fs.mkdir(folder, { recursive: true });
        const svgFile = path.join(folder, `${stem}.svg`);
        await fs.writeFile(svgFile, args.svg, 'utf8');
        const files: { path: string; kind: 'image' | 'other' }[] = [{ path: `exports/${stem}/${stem}.svg`, kind: 'image' }];
        const content: ToolContent[] = [];
        const active = runner();
        let preview = '';
        if (active) {
          const image = await active.rasterize(args.svg, args.size ?? 512);
          await fs.writeFile(path.join(folder, `${stem}.png`), image);
          files.push({ path: `exports/${stem}/${stem}.png`, kind: 'image' });
          content.push(png(image));
          preview = 'The picture is attached: look at it and fix anything wrong.';
        } else {
          preview = NO_RUNNER;
        }
        // A 2D game loads its art from web/assets/, so a copy goes there too.
        if ((await projects.meta(context.projectId)).kind === 'game2d') {
          const assets = path.join(directory, 'web', 'assets');
          await fs.mkdir(assets, { recursive: true });
          await fs.copyFile(svgFile, path.join(assets, `${stem}.svg`));
          preview += ` A copy is in web/assets/${stem}.svg: load it with new Image().src = 'assets/${stem}.svg'.`;
        }
        const asset = await projects.saveAsset(
          context.projectId,
          { name: stem, category: 'sprite', files, technical: null, roundTrip: null },
          context.actor,
        );
        content.unshift({ type: 'text', text: JSON.stringify({ saved: true, assetId: asset.id, files: files.map((f) => f.path), note: preview }) });
        return { content };
      },
    }),
  ];
}



