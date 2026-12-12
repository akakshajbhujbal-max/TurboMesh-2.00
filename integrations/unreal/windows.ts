/**
 * The few Windows functions needed to dock a running game inside the studio window. The game stays
 * its own process and window (full speed, native keyboard and mouse). It is made a borderless
 * window *owned* by the studio, so it stays above it, minimises with it and has no taskbar entry.
 */
import { createRequire } from 'node:module';

export type Handle = bigint;

/** Screen coordinates in physical pixels. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowSystem {
  /** The process and everything it started: packaged games run behind a small launcher. */
  processTree(rootPid: number): Set<number>;
  /** The largest visible Unreal window of those processes, or null. */
  findGameWindow(pids: Set<number>): Handle | null;
  isResponding(window: Handle): boolean;
  exists(window: Handle): boolean;
  dock(window: Handle, host: Handle): void;
  /** Shows the window at the rectangle. `raise` also brings it to the front. */
  place(window: Handle, rect: Rect, raise: boolean): void;
  hide(window: Handle): void;
  focus(window: Handle): void;
  describe(window: Handle): { owner: Handle; rect: Rect; visible: boolean };
}

const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
const GWLP_HWNDPARENT = -8;
const GW_OWNER = 4;
// Title bar, resize border, system menu and the minimise and maximise buttons.
const FRAME_STYLES = 0x00c00000n | 0x00040000n | 0x00080000n | 0x00020000n | 0x00010000n;
const WS_POPUP = 0x80000000n;
// Taskbar button and raised or sunken edges.
const FRAME_EX_STYLES = 0x00040000n | 0x00000100n | 0x00000200n | 0x00000001n;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const SWP_FRAMECHANGED = 0x0020;
const SWP_SHOWWINDOW = 0x0040;
/** Never wait for the game's thread: a loading game must not freeze the studio. */
const SWP_ASYNCWINDOWPOS = 0x4000;
const SW_HIDE = 0;
const TH32CS_SNAPPROCESS = 0x00000002;

let cached: WindowSystem | null = null;

export function windowSystem(): WindowSystem {
  if (cached) return cached;
  if (process.platform !== 'win32') throw new Error('Playing inside the studio works on Windows only.');
  // Loaded on demand, so everything else works even if the native module cannot load.
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');

  koffi.struct('GG_RECT', { left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' });
  const processEntry = koffi.struct('GG_PROCESSENTRY32W', {
    dwSize: 'uint32_t',
    cntUsage: 'uint32_t',
    th32ProcessID: 'uint32_t',
    th32DefaultHeapID: 'uintptr_t',
    th32ModuleID: 'uint32_t',
    cntThreads: 'uint32_t',
    th32ParentProcessID: 'uint32_t',
    pcPriClassBase: 'int32_t',
    dwFlags: 'uint32_t',
    szExeFile: koffi.array('char16_t', 260),
  });
  koffi.proto('bool __stdcall GG_EnumWindowsProc(intptr_t window, intptr_t parameter)');

  const EnumWindows = user32.func('bool __stdcall EnumWindows(GG_EnumWindowsProc *callback, intptr_t parameter)');
  const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t window, _Out_ uint32_t *processId)');
  const GetClassNameW = user32.func('int __stdcall GetClassNameW(intptr_t window, _Out_ uint8_t *name, int length)');
  const IsWindow = user32.func('bool __stdcall IsWindow(intptr_t window)');
  const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr_t window)');
  const IsHungAppWindow = user32.func('bool __stdcall IsHungAppWindow(intptr_t window)');
  const GetWindow = user32.func('intptr_t __stdcall GetWindow(intptr_t window, uint32_t relation)');
  const GetWindowRect = user32.func('bool __stdcall GetWindowRect(intptr_t window, _Out_ GG_RECT *rect)');
  const GetWindowLongPtrW = user32.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t window, int index)');
  const SetWindowLongPtrW = user32.func('intptr_t __stdcall SetWindowLongPtrW(intptr_t window, int index, intptr_t value)');
  const SetWindowPos = user32.func(
    'bool __stdcall SetWindowPos(intptr_t window, intptr_t after, int x, int y, int width, int height, uint32_t flags)',
  );
  const ShowWindowAsync = user32.func('bool __stdcall ShowWindowAsync(intptr_t window, int command)');
  const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(intptr_t window)');
  const CreateToolhelp32Snapshot = kernel32.func('intptr_t __stdcall CreateToolhelp32Snapshot(uint32_t flags, uint32_t processId)');
  const Process32FirstW = kernel32.func('bool __stdcall Process32FirstW(intptr_t snapshot, _Inout_ GG_PROCESSENTRY32W *entry)');
  const Process32NextW = kernel32.func('bool __stdcall Process32NextW(intptr_t snapshot, _Inout_ GG_PROCESSENTRY32W *entry)');
  const CloseHandle = kernel32.func('bool __stdcall CloseHandle(intptr_t handle)');

  const rectOf = (window: Handle): Rect => {
    const raw = {} as { left: number; top: number; right: number; bottom: number };
    if (!GetWindowRect(window, raw)) return { x: 0, y: 0, width: 0, height: 0 };
    return { x: raw.left, y: raw.top, width: raw.right - raw.left, height: raw.bottom - raw.top };
  };
  const restyle = (window: Handle, index: number, remove: bigint, add: bigint) => {
    const current = BigInt(GetWindowLongPtrW(window, index) as number | bigint);
    SetWindowLongPtrW(window, index, (current & ~remove) | add);
  };

  cached = {
    processTree(rootPid) {
      const parents = new Map<number, number>();
      const snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
      try {
        const entry = { dwSize: koffi.sizeof(processEntry) } as Record<string, number>;
        for (let more = Process32FirstW(snapshot, entry); more; more = Process32NextW(snapshot, entry)) {
          parents.set(entry.th32ProcessID!, entry.th32ParentProcessID!);
        }
      } finally {
        CloseHandle(snapshot);
      }
      const tree = new Set([rootPid]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const [pid, parent] of parents) {
          if (tree.has(parent) && !tree.has(pid)) {
            tree.add(pid);
            grew = true;
          }
        }
      }
      return tree;
    },
    findGameWindow(pids) {
      let best: Handle | null = null;
      let bestArea = 0;
      const name = Buffer.alloc(512);
      EnumWindows((window: number | bigint) => {
        const handle = BigInt(window);
        const owner = [0];
        GetWindowThreadProcessId(handle, owner);
        if (!pids.has(owner[0]!) || !IsWindowVisible(handle)) return true;
        const length = GetClassNameW(handle, name, 256) as number;
        if (name.toString('utf16le', 0, length * 2) !== 'UnrealWindow') return true;
        const { width, height } = rectOf(handle);
        // Notifications and progress pop-ups are Unreal windows too, but small.
        if (width >= 320 && height >= 200 && width * height > bestArea) {
          best = handle;
          bestArea = width * height;
        }
        return true;
      }, 0);
      return best;
    },
    isResponding: (window) => !IsHungAppWindow(window),
    exists: (window) => Boolean(IsWindow(window)),
    dock(window, host) {
      restyle(window, GWL_STYLE, FRAME_STYLES, WS_POPUP);
      restyle(window, GWL_EXSTYLE, FRAME_EX_STYLES, 0n);
      SetWindowLongPtrW(window, GWLP_HWNDPARENT, host);
      SetWindowPos(window, 0, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_ASYNCWINDOWPOS);
    },
    place(window, rect, raise) {
      const flags = SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS | (raise ? 0 : SWP_NOZORDER);
      SetWindowPos(window, 0, rect.x, rect.y, rect.width, rect.height, flags);
    },
    hide: (window) => void ShowWindowAsync(window, SW_HIDE),
    focus: (window) => void SetForegroundWindow(window),
    describe: (window) => ({
      owner: BigInt(GetWindow(window, GW_OWNER) as number | bigint),
      rect: rectOf(window),
      visible: Boolean(IsWindowVisible(window)),
    }),
  };
  return cached;
}
