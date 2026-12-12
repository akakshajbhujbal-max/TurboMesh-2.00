/**
 * Turns the play area's position on the page into screen pixels for the docked game window, and
 * keeps it right while the studio window moves, resizes or is minimised.
 */
import type { BrowserWindow, Screen } from 'electron';
import type { GamePlayer } from '../../integrations/unreal/player';
import type { Rect } from '../../integrations/unreal/windows';

const WINDOW_EVENTS = ['move', 'resize', 'maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen'] as const;

export class PlayAreaTracker {
  private area: Rect | null = null;
  private attached: BrowserWindow | null = null;

  constructor(
    private readonly player: GamePlayer,
    private readonly window: () => BrowserWindow | null,
    private readonly screen: Screen,
  ) {}

  /** Makes the studio window the game's host and starts following it. */
  attach(): void {
    const window = this.window();
    if (!window) return;
    if (this.attached !== window) {
      this.attached = window;
      const update = () => this.apply();
      for (const name of WINDOW_EVENTS) window.on(name as 'move', update);
      window.on('minimize', () => this.player.setArea(null));
      // A closed or reloaded page can no longer say where the game belongs.
      window.webContents.on('did-start-loading', () => this.set(null));
      window.webContents.on('render-process-gone', () => this.set(null));
    }
    this.player.setHost(window.getNativeWindowHandle().readBigUInt64LE());
    this.apply();
  }

  set(area: Rect | null): void {
    this.area = area;
    this.apply();
  }

  private apply(): void {
    const window = this.window();
    if (!window || window.isDestroyed() || window.isMinimized() || !this.area) {
      this.player.setArea(null);
      return;
    }
    const content = window.getContentBounds();
    const zoom = window.webContents.getZoomFactor();
    // Page pixels to screen coordinates, then to physical pixels for this monitor's scaling.
    const physical = this.screen.dipToScreenRect(window, {
      x: Math.round(content.x + this.area.x * zoom),
      y: Math.round(content.y + this.area.y * zoom),
      width: Math.round(this.area.width * zoom),
      height: Math.round(this.area.height * zoom),
    });
    this.player.setArea(physical);
  }
}
