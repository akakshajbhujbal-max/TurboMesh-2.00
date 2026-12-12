/**
 * The whole path through the real programs, driven only by the studio's MCP tools: model in
 * Blender, open Unreal, import, build a level, play, package and launch the game.
 *
 * Slow (many minutes on first use), so it runs only when asked for:
 *   $env:GAMEGEM_UNREAL = '1'; npx vitest run tests/unreal.test.ts --disableConsoleIntercept
 *
 * GAMEGEM_UNREAL_OUTPUT  folder that receives screenshots and logs
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, connectAs, parsed, temporaryStudio, type CallResult } from './helpers';

const enabled = process.env.GAMEGEM_UNREAL === '1';

/** Running games of this project: its packaged programs, and editor programs in game mode. */
function gameProcesses(directory: string): number {
  const query = `@(Get-CimInstance Win32_Process | Where-Object {
    ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($env:GG_DIR + '\\builds\\', 'OrdinalIgnoreCase')) -or
    ($_.CommandLine -and $_.CommandLine.Contains($env:GG_DIR) -and $_.CommandLine -match ' -game ')
  }).Count`;
  const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', query], {
    encoding: 'utf8',
    env: { ...process.env, GG_DIR: directory },
  });
  return Number(output.trim());
}

const BUILD = `
import bmesh, math
mesh = bpy.data.meshes.new('SM_Pedestal')
bm = bmesh.new()
# A stepped stone pedestal: 80 x 60 x 120 cm, so a wrong unit or swapped axis is obvious.
def block(width, depth, low, high):
    made = bmesh.ops.create_cube(bm, size=1.0)['verts']
    for v in made:
        v.co.x *= width; v.co.y *= depth; v.co.z = low if v.co.z < 0 else high
block(0.8, 0.6, 0.0, 0.2); block(0.5, 0.4, 0.2, 1.0); block(0.7, 0.55, 1.0, 1.2)
bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.025, segments=3, affect='EDGES', profile=0.5)
bm.to_mesh(mesh); bm.free()
obj = bpy.data.objects.new('SM_Pedestal', mesh)
br.collection('Pedestal').objects.link(obj)
br.assign(obj, br.material('M_Stone', (0.35, 0.33, 0.3, 1), 0.0, 0.85))

data = bpy.data.meshes.new('SK_Post')
bm = bmesh.new()
bmesh.ops.create_cone(bm, cap_ends=True, segments=12, radius1=0.15, radius2=0.12, depth=2.0, matrix=mathutils.Matrix.Translation((0, 0, 1)))
vertical = [e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) > 1.0]
bmesh.ops.subdivide_edges(bm, edges=vertical, cuts=5)
bm.to_mesh(data); bm.free()
post = bpy.data.objects.new('SK_Post', data)
posts = br.collection('Post'); posts.objects.link(post)
br.assign(post, br.material('M_Post', (0.1, 0.2, 0.5, 1), 0.4, 0.4))
armature = bpy.data.armatures.new('Armature'); rig = bpy.data.objects.new('Armature', armature); posts.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
lower = armature.edit_bones.new('root'); lower.head = (0, 0, 0); lower.tail = (0, 0, 1)
upper = armature.edit_bones.new('upper'); upper.head = (0, 0, 1); upper.tail = (0, 0, 2); upper.parent = lower; upper.use_connect = True
bpy.ops.object.mode_set(mode='OBJECT')
low = post.vertex_groups.new(name='root'); up = post.vertex_groups.new(name='upper')
for v in data.vertices:
    t = min(1.0, max(0.0, (v.co.z - 0.7) / 0.6))
    low.add([v.index], 1.0 - t, 'REPLACE'); up.add([v.index], t, 'REPLACE')
post.parent = rig
post.modifiers.new('Armature', 'ARMATURE').object = rig
bone = rig.pose.bones['upper']; bone.rotation_mode = 'XYZ'
for frame, angle in ((1, 0.0), (15, 0.9), (30, 0.0)):
    bone.rotation_euler = (angle, 0, 0); bone.keyframe_insert('rotation_euler', frame=frame)
action = rig.animation_data.action; action.name = 'Sway'; action.use_fake_user = True
track = rig.animation_data.nla_tracks.new(); track.name = 'Sway'; track.strips.new('Sway', 1, action)
rig.animation_data.action = None
`;

describe.skipIf(!enabled)('Blender to a packaged Unreal game', () => {
  let env: Awaited<ReturnType<typeof temporaryStudio>>;
  let projectId = '';
  let directory = '';
  let client: Awaited<ReturnType<typeof connectAs>>['client'];
  const output = process.env.GAMEGEM_UNREAL_OUTPUT;

  beforeAll(async () => {
    env = await temporaryStudio();
    const settings = await env.studio.settings.get();
    // The test machine's owner connects Unreal through the interface, which records this.
    await env.studio.saveSettings({ ...settings, unreal: { ...settings.unreal, hidden: true, noticeAccepted: true } });
    const project = await env.studio.projects.create({ name: 'Unreal pipeline', prompt: 'A pedestal and a swaying post.', attachments: [] });
    projectId = project.id;
    directory = project.directory;
    client = (await connectAs(env.studio, projectId)).client;
  });

  afterAll(async () => {
    await env?.studio.unreal.stopAll();
    if (output && directory) {
      for (const file of ['unreal/editor.log', 'builds/package.log', 'builds/launch-check.log']) {
        await fs.copyFile(path.join(directory, file), path.join(output, path.basename(file))).catch(() => undefined);
      }
    }
    // The editor releases its files a moment after exiting.
    await new Promise((resolve) => setTimeout(resolve, 5000));
    await env?.close().catch((error) => console.warn('Temporary files could not all be removed:', error.message));
  }, 120_000);

  const report = (name: string, result: CallResult) => {
    const text = result.content.filter((c) => c.type === 'text').map((c) => c.text).join(' ');
    console.log(`--- ${name} error=${result.isError ?? false}: ${text.slice(0, 900)}`);
    return result;
  };
  const save = async (name: string, result: CallResult) => {
    const image = result.content.find((c) => c.type === 'image');
    if (output && image) await fs.writeFile(path.join(output, `${name}.png`), Buffer.from(image.data!, 'base64'));
    return image;
  };

  it('exports two assets from Blender', async () => {
    const built = parsed(await call(client, 'blender_execute', { code: BUILD, label: 'Build assets' }));
    expect(built.executed, built.error).toBe(true);
    for (const object of ['SM_Pedestal', 'SK_Post']) await call(client, 'blender_uv_unwrap', { object_name: object });
    const bake = await call(client, 'blender_bake_textures', { object_name: 'SM_Pedestal', asset_name: 'Pedestal', size: 256, samples: 4 });
    expect(bake.isError, bake.content[0]?.text).toBeFalsy();
    for (const asset of [
      { name: 'Pedestal', category: 'prop', objects: ['Pedestal'] },
      { name: 'Post', category: 'creature', objects: ['Post'], required_animations: ['Sway'] },
    ]) {
      const result = report(asset.name, await call(client, 'blender_export_asset', { ...asset, format: 'fbx' }));
      expect(result.isError, result.content[0]?.text).toBeFalsy();
    }
  }, 600_000);

  it('opens Unreal Editor and connects through MCP', async () => {
    let status = parsed(report('start', await call(client, 'unreal_start', { wait_seconds: 540 })));
    for (let i = 0; i < 3 && status.state === 'starting'; i += 1) {
      status = parsed(report('wait', await call(client, 'unreal_status', { wait_seconds: 540 })));
    }
    expect(status.state, status.detail).toBe('ready');
    const toolsets = report('toolsets', await call(client, 'unreal_toolsets')).content[0]!.text!;
    expect(toolsets).toContain('editor_toolset.toolsets.blueprint.BlueprintTools');
    expect(toolsets).not.toMatch(/FabToolset/);
    const blocked = await call(client, 'unreal_describe_toolset', { toolset: 'FabToolset.FabToolset' });
    expect(blocked.isError).toBe(true);
  }, 2_400_000);

  it('imports both assets at the right size, with material, skeleton and animation', async () => {
    const { assets } = await env.studio.projects.get(projectId);
    for (const asset of assets) {
      const result = report(`import ${asset.name}`, await call(client, 'unreal_import_asset', { assetId: asset.id }));
      expect(result.isError, result.content[0]?.text).toBeFalsy();
      const imported = parsed(result);
      if (asset.name === 'Pedestal') {
        expect(imported.material).toBeTruthy();
        expect(imported.textures).toHaveLength(4);
        expect(imported.collision_shapes).toBeGreaterThan(0);
        const [x, y, z] = imported.size_cm;
        expect(Math.max(x, y)).toBeCloseTo(80, 0);
        expect(Math.min(x, y)).toBeCloseTo(60, 0);
        expect(z).toBeCloseTo(120, 0);
      } else {
        expect(imported.skeleton).toBeTruthy();
        expect(imported.animations.length).toBeGreaterThanOrEqual(1);
        expect(imported.size_cm[2]).toBeGreaterThan(150);
        expect(imported.size_cm[2]).toBeLessThan(320);
      }
    }
  }, 900_000);

  it('builds a level, creates a Blueprint, takes a screenshot and plays it', async () => {
    const scene = 'editor_toolset.toolsets.scene.SceneTools';
    const at = (x: number, y: number, z: number) => ({ location: { x, y, z }, rotation: { pitch: 0, yaw: 0, roll: 0 }, scale: { x: 1, y: 1, z: 1 } });
    const { assets } = await env.studio.projects.get(projectId);
    expect(assets).toHaveLength(2);
    const placed = report('place', await call(client, 'unreal_call', {
      toolset: scene, tool: 'add_to_scene_from_asset',
      arguments: { asset_path: '/Game/Studio/Pedestal/SM_Pedestal', name: 'Pedestal_1', xform: at(250, 0, 0) },
    }));
    expect(placed.isError, placed.content[0]?.text).toBeFalsy();
    const start = report('player start', await call(client, 'unreal_call', {
      toolset: scene, tool: 'add_to_scene_from_class',
      arguments: { actor_type: { refPath: '/Script/Engine.PlayerStart' }, name: 'Start', xform: at(-150, 0, 120) },
    }));
    expect(start.isError, start.content[0]?.text).toBeFalsy();
    const blueprints = 'editor_toolset.toolsets.blueprint.BlueprintTools';
    report('describe blueprints', await call(client, 'unreal_describe_toolset', { toolset: blueprints }));
    const blueprint = report('create blueprint', await call(client, 'unreal_call', {
      toolset: blueprints, tool: 'create',
      arguments: { folder_path: '/Game/Blueprints', asset_name: 'BP_Beacon', asset_type: { refPath: '/Script/Engine.Actor' } },
    }));
    expect(blueprint.isError, blueprint.content[0]?.text).toBeFalsy();
    const shot = report('screenshot', await call(client, 'unreal_screenshot', {
      location: { x: -80, y: -260, z: 220 }, rotation: { pitch: -20, yaw: 38, roll: 0 },
    }));
    expect(await save('level', shot)).toBeDefined();
    const unaimed = report('screenshot without a position', await call(client, 'unreal_screenshot'));
    expect(unaimed.isError, unaimed.content[0]?.text).toBeFalsy();
    // A ray through the pedestal must be stopped by it, which proves the collision is solid.
    const trace = parsed(report('trace', await call(client, 'unreal_call', {
      toolset: scene, tool: 'trace_world', arguments: { start: { x: 100, y: 0, z: 60 }, end: { x: 400, y: 0, z: 60 } },
    })));
    // The reply is the distance to the hit. The column's face is at x = 225 cm.
    expect(trace.returnValue).toBeGreaterThan(105);
    expect(trace.returnValue).toBeLessThan(145);
    const play = report('play', await call(client, 'unreal_play_test', { seconds: 8 }));
    await save('play', play);
    expect(play.isError, play.content[0]?.text).toBeFalsy();
    const saved = report('save', await call(client, 'unreal_call', { toolset: 'gamegem_toolset.GameGemTools', tool: 'save_all' }));
    expect(saved.isError).toBeFalsy();
  }, 900_000);

  it('creates a player that really walks, looks, jumps and uses things', async () => {
    const player = report('player', await call(client, 'unreal_create_player', { perspective: 'first_person' }));
    expect(player.isError, player.content[0]?.text).toBeFalsy();
    expect(parsed(player).created).toBe(true);
    // Something to use, ahead of where the interaction is tried: an interactable given a shape.
    const scene = 'editor_toolset.toolsets.scene.SceneTools';
    const lever = parsed(report('place interactable', await call(client, 'unreal_call', {
      toolset: scene, tool: 'add_to_scene_from_asset',
      arguments: {
        asset_path: '/Game/Studio/Player/BP_Interactable', name: 'Lever',
        xform: { location: { x: -450, y: 600, z: 80 }, rotation: { pitch: 0, yaw: 0, roll: 0 }, scale: { x: 1, y: 1, z: 1 } },
      },
    }))).returnValue;
    const parts = parsed(report('components', await call(client, 'unreal_call', {
      toolset: 'editor_toolset.toolsets.actor.ActorTools', tool: 'get_components',
      arguments: { actor: lever, component_type: { refPath: '/Script/Engine.StaticMeshComponent' } },
    }))).returnValue;
    const shaped = report('give it a shape', await call(client, 'unreal_call', {
      toolset: 'editor_toolset.toolsets.object.ObjectTools', tool: 'set_properties',
      arguments: { instance: parts[0], values: JSON.stringify({ StaticMesh: { refPath: '/Game/Studio/Pedestal/SM_Pedestal.SM_Pedestal' } }) },
    }));
    expect(shaped.isError, shaped.content[0]?.text).toBeFalsy();
    const result = report('controls', await call(client, 'unreal_play_test', {
      seconds: 4,
      steps: [
        { place: { location: { x: -600, y: -400, z: 100 }, yaw: 0 }, seconds: 1 },
        { input: 'move', y: 1, seconds: 1 },
        { input: 'move', x: 1, seconds: 1 },
        { input: 'look', x: 1, seconds: 0.3 },
        { input: 'jump', seconds: 0.2 },
        { seconds: 1.5 },
        { place: { location: { x: -600, y: 600, z: 100 }, yaw: 0 }, seconds: 1 },
        { input: 'interact', seconds: 0.2 },
        { seconds: 0.5 },
      ],
      watch: ['Lever'],
    }));
    await save('controls', result);
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    const { controls } = parsed(result);
    expect(controls.state, controls.error).toBe('done');
    const [, forward, right, look, jump] = controls.steps;
    expect(forward.after.location[0] - forward.before.location[0]).toBeGreaterThan(150);
    expect(right.after.location[1] - right.before.location[1]).toBeGreaterThan(150);
    expect(look.after.look.yaw).not.toBeCloseTo(look.before.look.yaw, 0);
    expect(jump.after.location[2]).toBeGreaterThan(jump.before.location[2] + 20);
    const used = parsed(report('log', await call(client, 'unreal_call', {
      toolset: 'EditorToolset.LogsToolset', tool: 'GetLogEntries', arguments: { category: '', pattern: 'Interacted', maxEntries: 20 },
    }))).returnValue;
    expect(used.length, 'pressing E reaches the object in front of the player').toBeGreaterThan(0);
  }, 900_000);

  it('packages a Windows build that launches', async () => {
    let status = parsed(report('package', await call(client, 'unreal_package', { wait_seconds: 540 })));
    for (let i = 0; i < 5 && status.state === 'running'; i += 1) {
      status = parsed(report('wait', await call(client, 'unreal_package_status', { wait_seconds: 540 })));
    }
    expect(status.state, status.detail).toBe('succeeded');
    const launch = report('launch', await call(client, 'unreal_check_build'));
    expect(launch.isError, launch.content[0]?.text).toBeFalsy();
    expect(parsed(launch).mapLoaded).toBe(true);
  }, 3_600_000);

  // The in-app player must find the game's window both for the project and for a package, which
  // starts through a small launcher program. Docking into the studio window is covered by the
  // application smoke test; here the game opens in its own window for a few seconds.
  it('starts and stops the game through the in-app player', async () => {
    const executable = env.studio.packager.status(projectId).executable;
    for (const source of ['build', 'project'] as const) {
      await env.studio.player.start({ projectId, source, executable, lockMouse: false });
      const deadline = Date.now() + 480_000;
      while (env.studio.player.status().state === 'starting' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      const status = env.studio.player.status();
      console.log(`--- play ${source}: ${status.state} ${status.detail}`);
      expect(status.state, status.detail).toBe('running');
      await new Promise((resolve) => setTimeout(resolve, 3000));
      expect(env.studio.player.status().state).toBe('running');
      expect(gameProcesses(directory)).toBeGreaterThan(0);
      await env.studio.player.stop();
      await new Promise((resolve) => setTimeout(resolve, 3000));
      expect(gameProcesses(directory), 'the game and anything it started are closed').toBe(0);
    }
  }, 1_200_000);
});
