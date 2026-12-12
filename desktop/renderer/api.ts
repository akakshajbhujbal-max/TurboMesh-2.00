import { useCallback, useEffect, useRef, useState } from 'react';
import type { IpcArgs, IpcChannel, IpcResults, StudioBridge } from '../../shared/ipc';
import type { StudioEvent } from '../../shared/types';

declare global {
  interface Window {
    studio: StudioBridge;
  }
}

export async function call<C extends IpcChannel>(channel: C, ...args: IpcArgs<C>): Promise<IpcResults[C]> {
  const reply = await window.studio.invoke(channel, ...args);
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

export function useStudioEvents(listener: (event: StudioEvent) => void): void {
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => window.studio.onEvent((event) => latest.current(event)), []);
}

/** Loads data, reloads when `key` changes, and ignores replies that arrive out of order. */
export function useLoad<T>(load: () => Promise<T>, key: string): { data: T | null; error: string; reload(): void } {
  const [state, setState] = useState<{ key: string; data: T | null; error: string }>({ key, data: null, error: '' });
  const loader = useRef(load);
  loader.current = load;
  const sequence = useRef(0);
  const reload = useCallback(() => {
    const ticket = ++sequence.current;
    loader.current().then(
      (data) => ticket === sequence.current && setState({ key, data, error: '' }),
      (error: Error) => ticket === sequence.current && setState({ key, data: null, error: error.message }),
    );
  }, [key]);
  useEffect(() => reload(), [reload]);
  const current = state.key === key;
  return { data: current ? state.data : null, error: current ? state.error : '', reload };
}

/** Set only by the development mock, so previews can show files outside a real project folder. */
export const devFiles: { url: ((projectId: string, path: string) => string | null) | null } = { url: null };

export function fileUrl(projectId: string, path: string, version = ''): string {
  const override = devFiles.url?.(projectId, path);
  if (override) return override;
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return `gg-file://project/${projectId}/${encoded}${version ? `?v=${encodeURIComponent(version)}` : ''}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export const label = (value: string) => value.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

