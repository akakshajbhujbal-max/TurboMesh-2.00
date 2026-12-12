/** The only bridge between the sandboxed interface and the main process. */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { StudioBridge } from '../../shared/ipc';
import type { StudioEvent } from '../../shared/types';

// The list is repeated here so the preload stays dependency free; main validates again.
// Every channel in shared/ipc.ts must match; tests/ipc-channels.test.ts checks that it does.
const CHANNEL = /^(overview|environment|mcp|settings|dialog|projects|assets|agents|questions|runs|builds|unreal|player|external|secrets|models|remote|claudeDesktop):[A-Za-z]+$/;

const bridge: StudioBridge = {
  invoke: (channel, ...args) => {
    if (!CHANNEL.test(channel)) return Promise.reject(new Error('Unknown channel'));
    return ipcRenderer.invoke(channel, ...args);
  },
  onEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, payload: StudioEvent) => listener(payload);
    ipcRenderer.on('studio:event', handler);
    return () => ipcRenderer.removeListener('studio:event', handler);
  },
};

contextBridge.exposeInMainWorld('studio', bridge);
