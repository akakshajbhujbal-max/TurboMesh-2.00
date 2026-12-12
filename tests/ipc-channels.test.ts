/**
 * The preload repeats the list of allowed channels as a regular expression, so it stays free of
 * dependencies. That copy can fall behind: a channel added to shared/ipc.ts and to the main process
 * then fails in the real application with "Unknown channel", while the development mock (which
 * replaces the bridge entirely) and the tests both still pass. This checks the two agree.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ipcSchemas } from '../shared/ipc';
import { resourceRoot } from './helpers';

async function preloadPattern(): Promise<RegExp> {
  const source = await fs.readFile(path.join(resourceRoot, 'desktop', 'preload', 'index.ts'), 'utf8');
  const match = /const CHANNEL = (\/\^.*\$\/);/.exec(source);
  if (!match) throw new Error('The preload no longer declares a CHANNEL regular expression.');
  return new RegExp(match[1]!.slice(1, -1));
}

describe('the preload channel list', () => {
  it('lets through every channel the interface can call', async () => {
    const allowed = await preloadPattern();
    const refused = Object.keys(ipcSchemas).filter((channel) => !allowed.test(channel));
    expect(refused, 'channels the preload would reject').toEqual([]);
  });

  it('still refuses anything that is not a known channel', async () => {
    const allowed = await preloadPattern();
    for (const channel of ['', 'settings', 'evil:run', 'settings:save;drop', '../settings:get', 'settings:save\n']) {
      expect(allowed.test(channel), channel).toBe(false);
    }
  });
});
