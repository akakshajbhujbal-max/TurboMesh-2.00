/** The in-app player's behaviour, with stand-ins for the game process and Windows. */
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gameArgs, GamePlayer, mouseOverrides } from '../integrations/unreal/player';
import type { Rect, WindowSystem } from '../integrations/unreal/windows';
import { ipcSchemas } from '../shared/ipc';

const area: Rect = { x: 10, y: 20, width: 800, height: 450 };

class FakeWindows implements WindowSystem {
  game: bigint | null = null;
  responding = true;
  rect: Rect = { x: 0, y: 0, width: 300, height: 300 };
  visible = true;
  owner = 0n;
  calls: string[] = [];
  processTree = (pid: number) => new Set([pid]);
  findGameWindow = () => this.game;
  isResponding = () => this.responding;
  exists = (window: bigint) => window === this.game;
  dock(_window: bigint, host: bigint) {
    this.owner = host;
    this.calls.push('dock');
  }
  place(_window: bigint, rect: Rect, raise: boolean) {
    this.rect = { ...rect };
    this.visible = true;
    this.calls.push(`place${raise ? ' raise' : ''}`);
  }
  hide() {
    this.visible = false;
    this.calls.push('hide');
  }
  focus() {
    this.calls.push('focus');
  }
  describe = () => ({ owner: this.owner, rect: this.rect, visible: this.visible });
}

describe('game player', () => {
  let root = '';
  let windows: FakeWindows;
  let child: EventEmitter & { pid: number };
  let launched: { file: string; args: string[] }[];
  let stopped: number[];
  let saved: number;
  let player: GamePlayer;

  const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'gamegem-player-'));
    await fs.mkdir(path.join(root, 'unreal', 'Content', 'Maps'), { recursive: true });
    windows = new FakeWindows();
    launched = [];
    stopped = [];
    saved = 0;
    player = new GamePlayer(
      {
        engine: async () => ({ path: path.join(root, 'engine'), version: '5.8.4' }),
        project: async () => ({ directory: root, name: 'Test Game' }),
        saveEditor: async () => void (saved += 1),
        windows: () => windows,
        launch: (file, args) => {
          launched.push({ file, args });
          child = Object.assign(new EventEmitter(), { pid: 100 + launched.length });
          return child as unknown as ChildProcess;
        },
        stopProcess: async (pid) => void (pid && stopped.push(pid)),
      },
      5,
    );
  });
  afterEach(async () => {
    await player.stop();
    await fs.rm(root, { recursive: true, force: true });
  });

  const addLevel = () => fs.writeFile(path.join(root, 'unreal', 'Content', 'Maps', 'Main.umap'), 'x');
  const play = () => player.start({ projectId: 'prj-1', source: 'project', lockMouse: false });

  it('explains that a level is needed before the project can be played', async () => {
    await expect(play()).rejects.toThrow(/Open Unreal once/);
    expect(launched).toEqual([]);
    expect(player.status().state).toBe('stopped');
  });

  it('saves the editor, docks the window into the play area and follows it', async () => {
    await addLevel();
    player.setHost(55n);
    player.setArea(area);
    expect((await play()).state).toBe('starting');
    expect(saved).toBe(1);
    expect(launched[0]!.file).toContain('UnrealEditor.exe');
    expect(launched[0]!.args).toEqual(expect.arrayContaining(['-game', '-WinX=10', '-ResX=800', mouseOverrides()]));

    windows.game = 7n;
    await settle();
    expect(player.status().state).toBe('running');
    expect(windows.owner).toBe(55n);
    expect(windows.rect).toEqual(area);
    expect(windows.calls.slice(0, 2)).toEqual(['dock', 'place raise']);
    // Nothing is touched while the window is already where it belongs.
    const count = windows.calls.length;
    await settle();
    expect(windows.calls.length).toBe(count);

    windows.rect = { x: 500, y: 500, width: 640, height: 480 }; // the game moved itself
    await settle();
    expect(windows.rect).toEqual(area);
    expect(windows.calls.at(-1)).toBe('place');

    player.setArea(null); // the user left the screen
    await settle();
    expect(windows.visible).toBe(false);
    expect(windows.calls.filter((c) => c === 'hide')).toHaveLength(1);
    player.setArea(area);
    expect(windows.visible).toBe(true);

    await player.stop();
    expect(stopped).toEqual([101]);
    expect(player.status().state).toBe('stopped');
  });

  it('waits for the window to respond before docking it', async () => {
    await addLevel();
    player.setHost(55n);
    await play();
    windows.responding = false;
    windows.game = 7n;
    await settle();
    expect(windows.calls).toEqual([]);
    windows.responding = true;
    await settle();
    expect(windows.calls[0]).toBe('dock');
  });

  it('reports a crash with the errors from the log', async () => {
    await addLevel();
    await play();
    await fs.writeFile(path.join(root, 'unreal', 'play.log'), 'ok\nLogX: Error: missing pawn\n');
    child.emit('exit', 3);
    await settle();
    expect(player.status()).toMatchObject({ state: 'failed', detail: expect.stringContaining('missing pawn') });
  });

  it('closes the previous game before starting another, and refuses a missing build', async () => {
    await addLevel();
    await play();
    await play();
    expect(stopped).toEqual([101]);
    await expect(player.start({ projectId: 'prj-1', source: 'build', executable: path.join(root, 'no.exe'), lockMouse: false })).rejects.toThrow(
      /no longer exists/,
    );
  });
});

describe('game launch options', () => {
  it('leaves the mouse alone unless the user asks for locking', () => {
    const base = { uproject: null, logFile: 'l', area };
    expect(gameArgs({ ...base, lockMouse: false }).join(' ')).toContain('DefaultViewportMouseCaptureMode=CaptureDuringMouseDown');
    expect(gameArgs({ ...base, lockMouse: true }).join(' ')).not.toContain('-ini:');
    expect(gameArgs({ ...base, lockMouse: true })).not.toContain('-game');
  });

  it('accepts only sensible play areas from the interface', () => {
    const valid = (value: unknown) => ipcSchemas['player:area'].safeParse([value]).success;
    expect(valid(area)).toBe(true);
    expect(valid(null)).toBe(true);
    expect(valid({ ...area, width: 2 })).toBe(false);
    expect(valid({ ...area, x: -5000 })).toBe(false);
  });
});
