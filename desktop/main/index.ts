import { app, BrowserWindow, dialog, Menu, safeStorage, session } from 'electron';
import path from 'node:path';
import { createStudio, type Studio } from '../../backend/studio';
import type { StudioEvent } from '../../shared/types';
import { registerIpc } from './ipc';
import { createWebRunner } from './web-runner';
import { APP_ORIGIN, declareSchemes, handleSchemes } from './protocols';

declareSchemes();

// The app used to be called "The Game Gem". Its settings, saved keys and sign-ins live in the folder
// named after it, so that folder is kept when the name changes. A test passes its own profile and
// must keep it.
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', path.join(app.getPath('appData'), 'The Game Gem'));

let window: BrowserWindow | null = null;
let studio: Studio | null = null;
let quitting = false;

function send(event: StudioEvent): void {
  if (window && !window.isDestroyed()) window.webContents.send('studio:event', event);
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#121315',
    title: 'TurboMesh',
    show: false,
    webPreferences: {
      preload: path.join(import.meta.dirname, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: true,
    },
  });
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => (window = null));
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  void window.loadURL(`${APP_ORIGIN}/index.html`);
}

async function main(): Promise<void> {
  await app.whenReady();
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const root = app.getAppPath();
  studio = createStudio({
    dataDir: app.getPath('userData'),
    resourceRoot: root,
    // Not Documents: Windows often redirects it to OneDrive, which would upload large game
    // projects and lock files while they are being written.
    defaultProjectsDir: path.join(app.getPath('home'), 'The Game Gem Projects'),
    // Keys are encrypted with the Windows account's own protection.
    cipher: (await safeStorage.isAsyncEncryptionAvailable())
      ? {
          encrypt: async (text) => (await safeStorage.encryptStringAsync(text)).toString('base64'),
          decrypt: async (data) => (await safeStorage.decryptStringAsync(Buffer.from(data, 'base64'))).result,
        }
      : undefined,
    // Lets outside AI clients run the stdio bridge without a separate Node installation.
    runtime: { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } },
  });
  studio.setWebRunner(createWebRunner());
  await studio.start();
  studio.projects.on('changed', (projectId: string) => send({ type: 'project-changed', projectId }));
  studio.agents.on('event', (payload) => send({ type: 'run-event', ...payload }));
  studio.agents.on('runs', (projectId: string) => send({ type: 'runs-changed', projectId }));
  studio.unreal.on('changed', (projectId: string) => send({ type: 'unreal-changed', projectId }));
  studio.packager.on('changed', (projectId: string) => send({ type: 'unreal-changed', projectId }));
  studio.player.on('changed', (projectId: string) => send({ type: 'player-changed', projectId }));
  studio.questions.on('changed', (projectId: string) => send({ type: 'questions-changed', projectId }));
  handleSchemes(path.join(root, 'dist', 'renderer'), (id) => studio!.projects.directory(id));
  registerIpc(studio, () => window);
  createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (quitting || !studio) return;
    // Agent and Blender processes must not outlive the studio.
    event.preventDefault();
    quitting = true;
    void studio
      .stop()
      .catch((error) => console.error('Shutdown failed:', error))
      .finally(() => app.quit());
  });
  main().catch((error: Error) => {
    console.error(error);
    dialog.showErrorBox('TurboMesh could not start', error.stack ?? error.message);
    app.exit(1);
  });
}

