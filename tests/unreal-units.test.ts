/** Parts of the Unreal integration that can be checked without starting the engine. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ipcSchemas } from '../shared/ipc';
import { defaultSettings } from '../backend/settings';
import { editorArgs, UnrealManager, withoutBlocked } from '../integrations/unreal/editor';
import { failureSummary, uatCommandLine } from '../integrations/unreal/packaging';
import { ensureUnrealProject, unrealName } from '../integrations/unreal/project';
import { planImport, sizeMismatch, unpackImages } from '../integrations/unreal/tools';
import type { Asset } from '../shared/types';

describe('Unreal project', () => {
  it('uses short, valid names', () => {
    expect(unrealName('lantern isle: part 2')).toBe('LanternIslePart2');
    expect(unrealName('3 little pigs')).toBe('Game3LittlePigs');
    expect(unrealName('???')).toBe('Game');
    expect(unrealName('a'.repeat(60)).length).toBe(20);
  });

  it('is created once, without plugins or code, and never overwritten', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gamegem-ue-'));
    const file = await ensureUnrealProject(root, 'Lantern Isle', '5.8.4');
    const project = JSON.parse(await fs.readFile(file, 'utf8'));
    expect(project.EngineAssociation).toBe('5.8');
    // Listing plugins here would make packaging ask for a C++ compiler.
    expect(project.Plugins).toBeUndefined();
    expect(project.Modules).toBeUndefined();
    await fs.writeFile(file, '{"edited":true}');
    expect(await ensureUnrealProject(root, 'Another name', '5.8.4')).toBe(file);
    expect(await fs.readFile(file, 'utf8')).toBe('{"edited":true}');
    await fs.rm(root, { recursive: true, force: true });
  });
});

describe('Unreal editor', () => {
  it('enables the MCP server on the command line and keeps the marketplace plugin off', () => {
    const args = editorArgs('C:\\p\\G.uproject', 1234, 'C:\\p\\e.log', false);
    expect(args).toContain('-ModelContextProtocolStartServer');
    expect(args).toContain('-ModelContextProtocolPort=1234');
    expect(args).toContain('-DisablePlugins=Fab');
    expect(args).not.toContain('-RenderOffscreen');
    expect(editorArgs('a', 1, 'b', true)).toContain('-RenderOffscreen');
  });

  it('does not start until the user has seen Epic’s notice', async () => {
    const manager = new UnrealManager({
      pythonDir: '',
      engine: async () => ({ path: '', version: '5.8.4' }),
      options: async () => defaultSettings('C:\\x').unreal,
      project: async () => ({ directory: '', name: '' }),
    });
    await expect(manager.start('prj-1')).rejects.toThrow(/notice/);
    expect(manager.status('prj-1').state).toBe('stopped');
    await expect(manager.listToolsets('prj-1')).rejects.toThrow(/unreal_start/);
  });

  it('hides blocked toolsets and their descriptions from the list', () => {
    const listing = '- A.One: first\n- FabToolset.FabToolset: buys\nmore about buying\n- B.Two: second';
    expect(withoutBlocked(listing)).toBe('- A.One: first\n- B.Two: second');
  });

  it('only attaches to an editor on this computer', () => {
    const settings = defaultSettings('C:\\x');
    const accepts = (attachUrl: string) =>
      ipcSchemas['settings:save'].safeParse([{ ...settings, unreal: { ...settings.unreal, attachUrl } }]).success;
    expect(accepts('http://127.0.0.1:8000/mcp')).toBe(true);
    expect(accepts('http://192.168.1.5:8000/mcp')).toBe(false);
    expect(accepts('http://127.0.0.1.evil.example:80/mcp')).toBe(false);
  });
});

describe('packaging', () => {
  it('quotes paths and refuses ones the command interpreter would rewrite', () => {
    const line = uatCommandLine('D:\\Epic Games\\RunUAT.bat', 'C:\\My Games\\a & b\\G.uproject', 'C:\\out', 'Development');
    expect(line).toContain('"-project=C:\\My Games\\a & b\\G.uproject"');
    expect(() => uatCommandLine('u', 'C:\\%TEMP%\\G.uproject', 'o', 'Development')).toThrow();
    expect(() => uatCommandLine('u', 'C:\\a"b', 'o', 'Development')).toThrow();
  });

  it('pulls the errors out of a long log', () => {
    expect(failureSummary('a\nLogX: Error: missing map\nb\nBUILD FAILED')).toBe('LogX: Error: missing map\nBUILD FAILED');
  });
});

describe('asset import', () => {
  const asset = (materials: number, armatures: number): Asset => ({
    id: 'asset-1', name: 'Iron lantern', category: 'prop', createdAt: '', updatedAt: '', roundTrip: null,
    visual: { status: 'not_reviewed', by: '', note: '' },
    technical: { passed: true, category: 'prop', issues: [], checkedAt: '', stats: { materials, armatures } },
    files: [
      { path: 'exports/L/L.fbx', kind: 'model' },
      { path: 'exports/L/textures/T_L_BaseColor.png', kind: 'texture' },
      { path: 'exports/L/textures/T_L_Normal.png', kind: 'texture' },
    ],
  });

  it('uses baked textures only when one material can describe the asset', () => {
    const single = planImport(asset(1, 0), 'C:\\p');
    expect(single).toMatchObject({ folder: '/Game/Studio/IronLantern', name: 'IronLantern', skeletal: false });
    expect(Object.keys(single.textures)).toEqual(['BaseColor', 'Normal']);
    expect(planImport(asset(3, 1), 'C:\\p')).toMatchObject({ skeletal: true, textures: {} });
  });

  it('catches a size that changed on import', () => {
    expect(sizeMismatch('0.8 x 0.6 x 1.2', [80, 60, 120], false)).toBe('');
    expect(sizeMismatch('0.8 x 0.6 x 1.2', [120, 80, 60], false)).toBe('');
    expect(sizeMismatch('1 x 1 x 1', [1, 1, 1], false)).toContain('Size changed');
    expect(sizeMismatch('0.3 x 0.3 x 2', [20000, 30, 30], true)).toContain('Size changed');
  });

  it('turns screenshots inside replies into images', () => {
    const result = unpackImages({
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ returnValue: { image: { mimeType: 'image/png', data: 'AAAA' } } }) }],
    });
    expect(result.content.map((c) => c.type)).toEqual(['text', 'image']);
    expect((result.content[0] as { text: string }).text).not.toContain('AAAA');
  });
});
