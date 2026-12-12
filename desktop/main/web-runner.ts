/**
 * The desktop application's browser for 2D work: a hidden, throw-away window that draws an SVG or
 * runs a project's web game, optionally presses keys, and returns a picture and the console output.
 */
import { BrowserWindow } from 'electron';
import type { WebCapture, WebInput, WebRunner } from '../../backend/web';

const KEYS: Record<string, string> = {
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', ' ': 'Space', Space: 'Space',
  Enter: 'Return', Escape: 'Escape', Shift: 'Shift', Control: 'Control', Tab: 'Tab',
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function hidden(width: number, height: number, transparent: boolean): BrowserWindow {
  return new BrowserWindow({
    show: false,
    width,
    height,
    frame: false,
    transparent,
    backgroundColor: transparent ? '#00000000' : '#000000',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true, backgroundThrottling: false },
  });
}

async function loaded(window: BrowserWindow, url: string, timeoutMs = 20000): Promise<void> {
  await Promise.race([
    window.loadURL(url),
    new Promise((_, reject) => setTimeout(() => reject(new Error('The page did not load in time.')), timeoutMs)),
  ]);
}

export function createWebRunner(): WebRunner {
  return {
    async rasterize(svg: string, size: number): Promise<Buffer> {
      const window = hidden(size, size, true);
      try {
        window.webContents.setFrameRate(30);
        const image = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
        const page = `<!doctype html><body style="margin:0;background:transparent;overflow:hidden"><img src="${image}" style="width:${size}px;height:${size}px;object-fit:contain;display:block"></body>`;
        await loaded(window, `data:text/html;base64,${Buffer.from(page).toString('base64')}`);
        await sleep(250);
        const shot = await window.webContents.capturePage();
        if (shot.isEmpty()) throw new Error('The preview browser returned an empty picture.');
        return shot.toPNG();
      } finally {
        window.destroy();
      }
    },

    async run(options): Promise<WebCapture> {
      const window = hidden(options.width, options.height, false);
      const consoleLines: string[] = [];
      const errors: string[] = [];
      try {
        const contents = window.webContents;
        contents.setFrameRate(30);
        contents.setAudioMuted(true);
        contents.on('console-message', (...args: unknown[]) => {
          // Newer Electron passes one event object; older versions pass positional arguments.
          const first = args[0] as { message?: string; level?: string | number } | undefined;
          const message = String(first?.message ?? args[2] ?? '');
          const level = first?.level ?? args[1];
          const isError = level === 'error' || level === 3;
          consoleLines.push(`${isError ? '[error] ' : ''}${message}`.slice(0, 400));
          if (isError) errors.push(message.slice(0, 400));
        });
        contents.on('did-fail-load', (_event, code, description) => errors.push(`Failed to load (${code}): ${description}`));
        contents.on('render-process-gone', (_event, details) => errors.push(`The page crashed (${details.reason}).`));
        await loaded(window, `gg-game://game/${options.projectId}/${options.entry}`);
        contents.focus();
        await sleep(200);
        for (const input of options.inputs as WebInput[]) {
          if (input.type === 'wait') await sleep(input.ms);
          else if (input.type === 'click') {
            contents.sendInputEvent({ type: 'mouseDown', x: input.x, y: input.y, button: 'left', clickCount: 1 });
            contents.sendInputEvent({ type: 'mouseUp', x: input.x, y: input.y, button: 'left', clickCount: 1 });
          } else {
            const keyCode = KEYS[input.key] ?? (input.key.length === 1 ? input.key.toUpperCase() : input.key);
            contents.sendInputEvent({ type: 'keyDown', keyCode });
            if (input.key.length === 1) contents.sendInputEvent({ type: 'char', keyCode: input.key });
            await sleep(input.ms);
            contents.sendInputEvent({ type: 'keyUp', keyCode });
          }
        }
        await sleep(options.waitMs);
        const shot = await contents.capturePage();
        if (shot.isEmpty()) throw new Error('The preview browser returned an empty picture.');
        return { png: shot.toPNG(), console: consoleLines, errors };
      } finally {
        window.destroy();
      }
    },
  };
}
