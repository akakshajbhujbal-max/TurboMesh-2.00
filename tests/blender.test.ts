/**
 * Drives a real Blender through the same MCP tools an agent uses. Skipped when Blender 4.5+ is not
 * installed. Renders are kept in GAMEGEM_TEST_OUTPUT when that variable is set.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { detectBlender } from '../backend/detect';
import { call, connectAs, parsed, temporaryStudio } from './helpers';

const blender = await detectBlender(process.env.GAMEGEM_BLENDER ?? '');

// A small crate with real modelled detail: bevelled body, inset panels and corner posts, one mesh.
const BUILD_CRATE = `
import bmesh, math
from mathutils import Vector
mesh = bpy.data.meshes.new('SM_Crate')
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=1.0, matrix=mathutils.Matrix.Translation((0, 0, 0.5)))
sides = list(bm.faces)
bmesh.ops.inset_individual(bm, faces=sides, thickness=0.12, depth=0.0)
for face in sides:
    moved = bmesh.ops.extrude_discrete_faces(bm, faces=[face])['faces'][0]
    bmesh.ops.translate(bm, verts=list(moved.verts), vec=moved.normal * -0.04)
    bmesh.ops.delete(bm, geom=[face], context='FACES_ONLY') if face.is_valid else None
bm.normal_update()
bmesh.ops.bevel(bm, geom=[e for e in bm.edges if e.calc_face_angle(0) > 1.0], offset=0.012, segments=2, affect='EDGES', profile=0.5)
bm.normal_update()
bm.to_mesh(mesh); bm.free()
obj = bpy.data.objects.new('SM_Crate', mesh)
br.collection('Crate').objects.link(obj)
wood = br.material('M_Wood', (0.32, 0.16, 0.06, 1), 0.0, 0.7)
br.assign(obj, wood)
result = {'vertices': len(mesh.vertices)}
`;

// A two-bone rig on a segmented column with an animation, to prove skinning and animation survive export.
const BUILD_RIG = `
import bmesh, math
mesh = bpy.data.meshes.new('SK_Post')
bm = bmesh.new()
bmesh.ops.create_cone(bm, cap_ends=True, segments=12, radius1=0.15, radius2=0.12, depth=2.0, matrix=mathutils.Matrix.Translation((3, 0, 1)))
vertical = [e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) > 1.0]
bmesh.ops.subdivide_edges(bm, edges=vertical, cuts=5, use_grid_fill=False)
bm.to_mesh(mesh); bm.free()
post = bpy.data.objects.new('SK_Post', mesh)
collection = br.collection('Post'); collection.objects.link(post)
br.assign(post, br.material('M_Post', (0.1, 0.2, 0.5, 1), 0.4, 0.4))
data = bpy.data.armatures.new('Post_Rig'); rig = bpy.data.objects.new('Post_Rig', data); collection.objects.link(rig)
rig.location = (3, 0, 0)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
lower = data.edit_bones.new('lower'); lower.head = (0, 0, 0); lower.tail = (0, 0, 1)
upper = data.edit_bones.new('upper'); upper.head = (0, 0, 1); upper.tail = (0, 0, 2); upper.parent = lower; upper.use_connect = True
bpy.ops.object.mode_set(mode='OBJECT')
# Apply the armature offset so both objects have clean transforms.
rig.select_set(True); bpy.ops.object.transform_apply(location=True, rotation=True, scale=True); rig.select_set(False)
low = post.vertex_groups.new(name='lower'); up = post.vertex_groups.new(name='upper')
for v in mesh.vertices:
    t = min(1.0, max(0.0, (v.co.z - 0.7) / 0.6))
    low.add([v.index], 1.0 - t, 'REPLACE'); up.add([v.index], t, 'REPLACE')
post.parent = rig
post.modifiers.new('Armature', 'ARMATURE').object = rig
bone = rig.pose.bones['upper']; bone.rotation_mode = 'XYZ'
for frame, angle in ((1, 0.0), (15, 0.9), (30, 0.0)):
    bone.rotation_euler = (angle, 0, 0); bone.keyframe_insert('rotation_euler', frame=frame)
action = rig.animation_data.action; action.name = 'Sway'; action.use_fake_user = True
track = rig.animation_data.nla_tracks.new(); track.name = 'Sway'
strip = track.strips.new('Sway', 1, action)
rig.animation_data.action = None
result = {'ok': True}
`;

describe.skipIf(!blender.found)(`Blender pipeline (${blender.version || 'not installed'})`, () => {
  let env: Awaited<ReturnType<typeof temporaryStudio>>;
  let projectId = '';
  let directory = '';
  let client: Awaited<ReturnType<typeof connectAs>>['client'];

  beforeAll(async () => {
    env = await temporaryStudio();
    const settings = await env.studio.settings.get();
    settings.blender.executable = blender.path;
    await env.studio.saveSettings(settings);
    const project = await env.studio.projects.create({ name: 'Pipeline test', prompt: 'A crate and an animated post.', attachments: [] });
    projectId = project.id;
    directory = project.directory;
    client = (await connectAs(env.studio, projectId)).client;
  });

  afterAll(async () => {
    const keep = process.env.GAMEGEM_TEST_OUTPUT;
    if (keep && directory) {
      for (const folder of ['renders', 'exports']) {
        await fs.cp(path.join(directory, folder), path.join(keep, folder), { recursive: true });
      }
    }
    await env?.close();
  });

  it('builds a modelled mesh and reports script errors without dying', async () => {
    const built = parsed(await call(client, 'blender_execute', { code: BUILD_CRATE, label: 'Build crate' }));
    expect(built.executed, built.error).toBe(true);
    expect(built.created_objects).toContain('SM_Crate');
    const broken = await call(client, 'blender_execute', { code: 'raise SystemExit(3)', label: 'Fails' });
    expect(broken.isError).toBe(true);
    const scene = parsed(await call(client, 'blender_scene'));
    expect(scene.objects.map((o: { name: string }) => o.name)).toContain('SM_Crate');
  }, 180_000);

  it('blocks export while technical errors remain', async () => {
    const refused = await call(client, 'blender_export_asset', { name: 'Crate', category: 'prop', objects: ['Crate'] });
    expect(refused.isError).toBe(true);
    const reply = parsed(refused);
    expect(reply.exported).toBe(false);
    expect(reply.validation.issues.map((i: { code: string }) => i.code)).toContain('missing_uvs');
    expect((await env.studio.projects.get(projectId)).assets).toHaveLength(0);
  }, 120_000);

  it('unwraps, builds LODs and bakes textures', async () => {
    const unwrap = await call(client, 'blender_uv_unwrap', { object_name: 'SM_Crate' });
    expect(unwrap.isError, unwrap.content[0]?.text).toBeFalsy();
    const procedural = parsed(
      await call(client, 'blender_execute', {
        label: 'Procedural wood',
        code: `
mat = bpy.data.materials['M_Wood']; tree = mat.node_tree
noise = tree.nodes.new('ShaderNodeTexNoise'); noise.inputs['Scale'].default_value = 6
ramp = tree.nodes.new('ShaderNodeValToRGB')
ramp.color_ramp.elements[0].color = (0.12, 0.05, 0.02, 1); ramp.color_ramp.elements[1].color = (0.5, 0.28, 0.11, 1)
tree.links.new(noise.outputs['Fac'], ramp.inputs['Fac'])
tree.links.new(ramp.outputs['Color'], tree.nodes['Principled BSDF'].inputs['Base Color'])
`,
      }),
    );
    expect(procedural.executed, procedural.error).toBe(true);
    const report = parsed(await call(client, 'blender_validate_asset', { objects: ['Crate'], category: 'prop' }));
    expect(report.issues.map((i: { code: string }) => i.code)).toContain('material_will_not_export');
    const baked = await call(client, 'blender_bake_textures', { object_name: 'SM_Crate', asset_name: 'Crate', size: 256, samples: 4 });
    expect(baked.isError, baked.content[0]?.text).toBeFalsy();
    expect(parsed(baked).textures).toHaveLength(4);
    const lods = parsed(await call(client, 'blender_generate_lods', { object_name: 'SM_Crate', ratios: [0.5] }));
    expect(lods.levels[1].triangles).toBeLessThan(lods.levels[0].triangles);
  }, 300_000);

  it('renders images that an agent can look at', async () => {
    const result = await call(client, 'blender_render_views', { targets: ['SM_Crate'], views: ['three_quarter', 'front'], size: 512, label: 'crate' });
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    const images = result.content.filter((c) => c.type === 'image');
    expect(images).toHaveLength(2);
    for (const image of images) expect(Buffer.from(image.data!, 'base64').length).toBeGreaterThan(5000);
    const wire = await call(client, 'blender_render_views', { targets: ['SM_Crate'], views: ['three_quarter'], wireframe: true, size: 512 });
    expect(wire.isError, wire.content[0]?.text).toBeFalsy();
    // Temporary cameras, lights and overlays must not leak into the scene.
    const scene = parsed(await call(client, 'blender_scene'));
    expect(scene.objects.filter((o: { name: string }) => o.name.startsWith('GG_'))).toEqual([]);
  }, 300_000);

  it('exports FBX, verifies it by re-importing and records the asset', async () => {
    const result = await call(client, 'blender_export_asset', { name: 'Crate', category: 'prop', objects: ['Crate'], format: 'fbx' });
    const reply = parsed(result);
    expect(result.isError, JSON.stringify(reply.round_trip ?? reply.validation, null, 1)).toBeFalsy();
    expect(reply.round_trip.passed).toBe(true);
    const [asset] = (await env.studio.projects.get(projectId)).assets;
    expect(asset!.technical!.passed).toBe(true);
    expect(asset!.visual.status).toBe('not_reviewed');
    for (const file of asset!.files) expect((await fs.stat(path.join(directory, file.path))).size).toBeGreaterThan(0);
  }, 300_000);

  it('keeps the skeleton and animation through export', async () => {
    const built = parsed(await call(client, 'blender_execute', { code: BUILD_RIG, label: 'Rig' }));
    expect(built.executed, built.error).toBe(true);
    await call(client, 'blender_uv_unwrap', { object_name: 'SK_Post' });
    for (const format of ['fbx', 'glb']) {
      const result = await call(client, 'blender_export_asset', {
        name: `Post_${format}`, category: 'creature', objects: ['Post'], format, required_animations: ['Sway'],
      });
      const reply = parsed(result);
      expect(result.isError, `${format}: ${JSON.stringify(reply.round_trip ?? reply.validation, null, 1)}`).toBeFalsy();
      expect(reply.round_trip.found.bones).toBe(2);
    }
    const missing = parsed(
      await call(client, 'blender_validate_asset', { objects: ['Post'], category: 'creature', required_animations: ['Walk'] }),
    );
    expect(missing.passed).toBe(false);
  }, 300_000);

  it('restores a checkpoint and keeps the scene across a Blender restart', async () => {
    const saved = parsed(await call(client, 'blender_checkpoint', { label: 'Before delete' }));
    await call(client, 'blender_execute', { code: "bpy.data.objects.remove(bpy.data.objects['SM_Crate'])", label: 'Delete' });
    await call(client, 'blender_restore_checkpoint', { version_id: saved.version_id });
    await env.studio.blender.stop(projectId);
    const inspected = parsed(await call(client, 'blender_inspect', { names: ['SM_Crate'] }));
    expect(inspected.objects[0].mesh.uv_layers.length).toBeGreaterThan(0);
  }, 300_000);
});
