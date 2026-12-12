# SPDX-License-Identifier: GPL-3.0-or-later
"""UV unwrapping, LODs, texture baking and validated export with a re-import check."""
import math
import re

import datetime
import shutil

import bpy

import render
import scene_helpers as br
import scene_ops
import validate


def _mesh(name):
    obj = bpy.data.objects.get(name)
    if obj is None or obj.type != 'MESH':
        raise ValueError(f'No mesh object is named {name!r}')
    return obj


def _activate(obj):
    if bpy.context.object and bpy.context.object.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    for other in bpy.context.selected_objects:
        other.select_set(False)
    obj.hide_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def uv_unwrap(project, object_name, angle_limit=66.0, island_margin=0.02):
    obj = _mesh(object_name)
    _activate(obj)
    if not obj.data.uv_layers:
        obj.data.uv_layers.new(name='UVMap')
    bpy.ops.object.mode_set(mode='EDIT')
    try:
        bpy.ops.mesh.select_all(action='SELECT')
        result = bpy.ops.uv.smart_project(angle_limit=math.radians(angle_limit), island_margin=island_margin)
    finally:
        bpy.ops.object.mode_set(mode='OBJECT')
    if 'FINISHED' not in result:
        raise RuntimeError('Smart UV Project did not finish.')
    return {'object': obj.name, 'uv_layer': obj.data.uv_layers.active.name,
            'note': 'Automatic unwrap. Place seams by hand where texture detail matters.'}


def generate_lods(project, object_name, ratios=(0.5, 0.25)):
    base = _mesh(object_name)
    if base.data.shape_keys:
        raise ValueError('LODs cannot be generated for a mesh with shape keys. Duplicate it and remove the keys first.')
    depsgraph = bpy.context.evaluated_depsgraph_get()
    levels = [{'object': base.name, 'triangles': validate.evaluated_triangles(base, depsgraph)}]
    for index, ratio in enumerate(ratios, start=1):
        if not 0.01 <= ratio < 1:
            raise ValueError('Each ratio must be between 0.01 and 1.')
        name = f'{base.name}_LOD{index}'
        old = bpy.data.objects.get(name)
        if old:
            bpy.data.objects.remove(old, do_unlink=True)
        copy = base.copy()
        copy.data = base.data.copy()
        copy.name = name
        for collection in base.users_collection:
            collection.objects.link(copy)
        _activate(copy)
        modifier = copy.modifiers.new('GG_Decimate', 'DECIMATE')
        modifier.ratio = ratio
        modifier.use_collapse_triangulate = True
        # Decimate the cage so skinning modifiers remain live above it.
        bpy.ops.object.modifier_move_to_index(modifier=modifier.name, index=0)
        bpy.ops.object.modifier_apply(modifier=modifier.name)
        copy.hide_render = True
        depsgraph = bpy.context.evaluated_depsgraph_get()
        levels.append({'object': copy.name, 'triangles': validate.evaluated_triangles(copy, depsgraph), 'ratio': ratio})
    return {'levels': levels, 'note': 'LOD copies are hidden from renders. Render each to check its silhouette.'}


# ── Baking ──────────────────────────────────────────────────────────────────

def _principled(material):
    if material.node_tree:
        for node in material.node_tree.nodes:
            if node.bl_idname == 'ShaderNodeBsdfPrincipled':
                return node
    return None


def bake_textures(project, object_name, asset_name, size=1024, samples=16):
    """Bakes base colour, metallic, roughness and normal into images and replaces the materials."""
    obj = _mesh(object_name)
    if not obj.data.uv_layers:
        raise ValueError('Unwrap the mesh before baking.')
    size = int(size)
    if size not in (256, 512, 1024, 2048, 4096):
        raise ValueError('size must be 256, 512, 1024, 2048 or 4096')
    materials = [s.material for s in obj.material_slots]
    if not materials or any(m is None or _principled(m) is None for m in materials):
        raise ValueError('Every material slot needs a material with a Principled BSDF.')
    unique = list(dict.fromkeys(materials))
    stem = re.sub(r'[^A-Za-z0-9_-]+', '_', asset_name)[:60] or 'Asset'
    folder = project / 'exports' / stem / 'textures'
    folder.mkdir(parents=True, exist_ok=True)
    scene_ops.checkpoint(project, f'Before baking {obj.name}')
    scene = bpy.context.scene
    saved_engine = scene.render.engine
    scene.render.engine = 'CYCLES'
    saved_samples = scene.cycles.samples
    scene.cycles.samples = max(1, min(256, int(samples)))
    scene.render.bake.margin = max(4, size // 128)
    _activate(obj)
    hidden = obj.hide_render
    obj.hide_render = False
    images = {}
    try:
        for channel, socket_name in (('BaseColor', 'Base Color'), ('Metallic', 'Metallic'),
                                     ('Roughness', 'Roughness'), ('Normal', None)):
            image = bpy.data.images.new(f'T_{stem}_{channel}', size, size, alpha=False)
            if channel != 'BaseColor':
                image.colorspace_settings.name = 'Non-Color'
            restore = []
            for material in unique:
                tree = material.node_tree
                target = tree.nodes.new('ShaderNodeTexImage')
                target.image = image
                tree.nodes.active = target
                added = [target]
                original = None
                if socket_name:
                    # Emission carries a raw input value, so metals do not bake to black.
                    output = next(n for n in tree.nodes
                                  if n.bl_idname == 'ShaderNodeOutputMaterial' and n.is_active_output)
                    original = output.inputs['Surface'].links[0].from_socket
                    emission = tree.nodes.new('ShaderNodeEmission')
                    added.append(emission)
                    source = _principled(material).inputs[socket_name]
                    if source.is_linked:
                        tree.links.new(source.links[0].from_socket, emission.inputs['Color'])
                    else:
                        value = source.default_value
                        colour = tuple(value) if socket_name == 'Base Color' else (value, value, value, 1.0)
                        emission.inputs['Color'].default_value = colour
                    tree.links.new(emission.outputs['Emission'], output.inputs['Surface'])
                    restore.append((tree, added, original, output))
                else:
                    restore.append((tree, added, None, None))
            try:
                result = bpy.ops.object.bake(type='EMIT' if socket_name else 'NORMAL')
                if 'FINISHED' not in result:
                    raise RuntimeError(f'Baking {channel} did not finish.')
                path = folder / f'T_{stem}_{channel}.png'
                image.filepath_raw = str(path)
                image.file_format = 'PNG'
                image.save()
                images[channel] = image
            finally:
                for tree, added, original, output in restore:
                    if original is not None:
                        tree.links.new(original, output.inputs['Surface'])
                    for node in added:
                        tree.nodes.remove(node)
    finally:
        scene.render.engine = saved_engine
        scene.cycles.samples = saved_samples
        obj.hide_render = hidden

    baked = bpy.data.materials.new(f'M_{stem}_{obj.name}')
    baked.use_nodes = True
    tree = baked.node_tree
    shader = _principled(baked)
    for row, (channel, image) in enumerate(images.items()):
        texture = tree.nodes.new('ShaderNodeTexImage')
        texture.image = image
        texture.location = (-700, 400 - row * 300)
        if channel == 'Normal':
            normal = tree.nodes.new('ShaderNodeNormalMap')
            normal.location = (-350, texture.location.y)
            tree.links.new(texture.outputs['Color'], normal.inputs['Color'])
            tree.links.new(normal.outputs['Normal'], shader.inputs['Normal'])
        else:
            tree.links.new(texture.outputs['Color'], shader.inputs['Base Color' if channel == 'BaseColor' else channel])
    obj.data.materials.clear()
    obj.data.materials.append(baked)
    for polygon in obj.data.polygons:
        polygon.material_index = 0
    return {'material': baked.name,
            'textures': [(folder / f'T_{stem}_{c}.png').relative_to(project).as_posix() for c in images],
            'note': 'The object now uses the baked material. A checkpoint holds the previous materials.'}


# ── Export ──────────────────────────────────────────────────────────────────

def _scene_stats():
    depsgraph = bpy.context.evaluated_depsgraph_get()
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    armatures = [o for o in bpy.context.scene.objects if o.type == 'ARMATURE']
    return {
        'meshes': len(meshes),
        'triangles': sum(validate.evaluated_triangles(o, depsgraph) for o in meshes),
        'armatures': len(armatures),
        'bones': sum(len(a.data.bones) for a in armatures),
        'animations': sorted(a.name for a in bpy.data.actions),
        'materials': len([m for m in bpy.data.materials if m.users]),
        'meshes_with_uvs': sum(1 for o in meshes if o.data.uv_layers),
        'images': len([i for i in bpy.data.images if i.source == 'FILE' or i.packed_file]),
    }


def _write(fmt, path):
    if fmt == 'fbx':
        result = bpy.ops.export_scene.fbx(
            filepath=str(path), use_selection=True, apply_scale_options='FBX_SCALE_ALL',
            object_types={'MESH', 'ARMATURE', 'EMPTY'}, add_leaf_bones=False, mesh_smooth_type='FACE',
            bake_anim=True, bake_anim_use_all_actions=False, bake_anim_use_nla_strips=True,
            path_mode='COPY', embed_textures=True, axis_forward='-Z', axis_up='Y')
    else:
        result = bpy.ops.export_scene.gltf(
            filepath=str(path), export_format='GLB', use_selection=True, export_apply=True,
            export_animations=True)
    if 'FINISHED' not in result or not path.is_file() or path.stat().st_size == 0:
        raise RuntimeError(f'The {fmt.upper()} export failed.')


def _read_back(fmt, path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if fmt == 'fbx':
        if hasattr(bpy.types, 'IMPORT_SCENE_OT_fbx'):
            bpy.ops.import_scene.fbx(filepath=str(path))
        else:
            bpy.ops.wm.fbx_import(filepath=str(path))
    else:
        bpy.ops.import_scene.gltf(filepath=str(path))
    stats = _scene_stats()
    # The glTF importer adds a helper mesh to display bones.
    if fmt == 'glb':
        helpers = [o for o in bpy.context.scene.objects if o.type == 'MESH' and o.name.startswith('Icosphere')
                   and not o.data.materials]
        if stats['armatures'] and helpers:
            depsgraph = bpy.context.evaluated_depsgraph_get()
            stats['meshes'] -= len(helpers)
            stats['triangles'] -= sum(validate.evaluated_triangles(o, depsgraph) for o in helpers)
    return stats


def export_asset(project, name, category, objects, format='fbx', triangle_budget=None, required_animations=None,
                 quality='standard'):
    if format not in ('fbx', 'glb'):
        raise ValueError('format must be fbx or glb')
    stem = re.sub(r'[^A-Za-z0-9_-]+', '_', name).strip('_')[:60]
    if not stem:
        raise ValueError('The asset name needs at least one letter or digit.')
    report = validate.validate_asset(project, objects, category, triangle_budget, required_animations, quality)
    if not report['passed']:
        return {'exported': False, 'validation': report}

    targets = scene_ops.resolve_targets(objects, {'MESH', 'ARMATURE', 'EMPTY'})
    # Distant-detail copies stay in Blender. Unreal builds its own levels of detail on import, and
    # exporting them as ordinary meshes would stack them on top of the real one.
    targets = [o for o in targets if not re.search(r'_LOD\d+$', o.name)]
    for mesh in [o for o in targets if o.type == 'MESH']:
        rig = validate.find_armature(mesh)
        if rig and rig not in targets:
            targets.append(rig)
    folder = project / 'exports' / stem
    folder.mkdir(parents=True, exist_ok=True)
    model = folder / f'{stem}.{format}'
    preview = folder / f'{stem}.glb'
    # Re-exporting under the same name replaces the asset; the previous model is kept in history/.
    previous = [f for f in (model, preview) if f.is_file()]
    if previous:
        archive = folder / 'history' / datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
        archive.mkdir(parents=True, exist_ok=True)
        for old in dict.fromkeys(previous):
            shutil.copy2(old, archive / old.name)

    if bpy.context.object and bpy.context.object.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    for obj in bpy.context.selected_objects:
        obj.select_set(False)
    for obj in targets:
        obj.hide_set(False)
        obj.select_set(True)
    bpy.context.view_layer.objects.active = targets[0]
    depsgraph = bpy.context.evaluated_depsgraph_get()
    expected = {
        'meshes': sum(1 for o in targets if o.type == 'MESH'),
        'triangles': sum(validate.evaluated_triangles(o, depsgraph) for o in targets if o.type == 'MESH'),
        'armatures': sum(1 for o in targets if o.type == 'ARMATURE'),
        'bones': sum(len(o.data.bones) for o in targets if o.type == 'ARMATURE'),
        'animations': report['stats']['animations'],
    }
    _write(format, model)
    if format != 'glb':
        _write('glb', preview)
    thumbnail = render.render_views(
        project, targets=[o.name for o in targets if o.type == 'MESH' and '_LOD' not in o.name],
        views=['three_quarter'], size=512, label=stem)['images'][0]['path']

    scene_ops.save(project)
    try:
        found = _read_back(format, model)
    finally:
        bpy.ops.wm.open_mainfile(filepath=str(scene_ops.scene_path(project)), load_ui=False, use_scripts=False)

    mismatches = []
    for key in ('meshes', 'triangles', 'armatures', 'bones'):
        if found[key] != expected[key]:
            mismatches.append(f'{key}: expected {expected[key]}, re-imported {found[key]}')
    for animation in expected['animations']:
        if not any(animation in imported for imported in found['animations']):
            mismatches.append(f'animation "{animation}" was not found after re-import')

    files = [{'path': model.relative_to(project).as_posix(), 'kind': 'model'}]
    if format != 'glb':
        files.append({'path': preview.relative_to(project).as_posix(), 'kind': 'preview-model'})
    files.append({'path': thumbnail, 'kind': 'image'})
    textures = folder / 'textures'
    if textures.is_dir():
        files.extend({'path': p.relative_to(project).as_posix(), 'kind': 'texture'} for p in sorted(textures.glob('*.png')))
    return {'exported': True, 'name': stem, 'category': category, 'format': format, 'files': files,
            'validation': report,
            'round_trip': {'passed': not mismatches, 'expected': expected, 'found': found, 'mismatches': mismatches}}

def enhance(project, object_name, subdivisions=1, bevel_width=0.0, bevel_segments=2, displace_strength=0.0,
            displace_scale=8.0, displace_octaves=5, seed=0, smooth_angle=45.0, max_triangles=3000000):
    """Turns a clean model into a denser one: bevels, Catmull-Clark subdivision, relief, smooth shading.

    Everything is applied, so the result is real geometry that exports. Do this before rigging."""
    obj = _mesh(object_name)
    if obj.data.shape_keys:
        raise ValueError('This mesh has shape keys, which cannot survive applying modifiers.')
    if any(m.type == 'ARMATURE' for m in obj.modifiers):
        raise ValueError('This mesh is already rigged. Enhance the mesh before adding the armature.')
    before = br.triangles(obj)
    estimate = before * (4 ** int(subdivisions)) * (1.6 if bevel_width else 1)
    if estimate > max_triangles:
        raise ValueError(f'This would make roughly {int(estimate):,} triangles (limit {max_triangles:,}). Use fewer subdivisions.')
    scene_ops.checkpoint(project, f'Before enhancing {obj.name}')
    br.subdivide(obj, levels=int(subdivisions), bevel=float(bevel_width), bevel_segments=int(bevel_segments))
    if displace_strength:
        br.displace(obj, strength=float(displace_strength), scale=float(displace_scale),
                    octaves=int(displace_octaves), seed=int(seed))
    br.finish_smooth(obj, float(smooth_angle))
    return {'object': obj.name, 'triangles_before': before, 'triangles_after': br.triangles(obj),
            'uv_layers': len(obj.data.uv_layers),
            'note': 'A checkpoint holds the previous mesh. If the mesh has no UVs, unwrap before baking.'}

MODEL_IMPORTERS = ('.glb', '.gltf', '.fbx', '.obj', '.stl', '.ply', '.blend')


def import_model(project, path, name=None, scale=1.0):
    """Brings a model the person attached into the scene, in its own collection, and describes it."""
    import pathlib
    source = pathlib.Path(path)
    extension = source.suffix.lower()
    if extension not in MODEL_IMPORTERS:
        raise ValueError(f'Cannot import {extension or "this file"}. Supported: {", ".join(MODEL_IMPORTERS)}')
    if not source.is_file():
        raise ValueError(f'File not found: {source.name}')
    if bpy.context.object and bpy.context.object.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    scene_ops.checkpoint(project, f'Before importing {source.name}')
    before = {o.name for o in bpy.data.objects}
    if extension in ('.glb', '.gltf'):
        bpy.ops.import_scene.gltf(filepath=str(source))
    elif extension == '.fbx':
        if hasattr(bpy.types, 'IMPORT_SCENE_OT_fbx'):
            bpy.ops.import_scene.fbx(filepath=str(source))
        else:
            bpy.ops.wm.fbx_import(filepath=str(source))
    elif extension == '.obj':
        bpy.ops.wm.obj_import(filepath=str(source))
    elif extension == '.stl':
        bpy.ops.wm.stl_import(filepath=str(source))
    elif extension == '.ply':
        bpy.ops.wm.ply_import(filepath=str(source))
    else:
        with bpy.data.libraries.load(str(source), link=False) as (src, dst):
            dst.objects = list(src.objects)
        for obj in dst.objects:
            if obj is not None:
                bpy.context.scene.collection.objects.link(obj)
    imported = [o for o in bpy.data.objects if o.name not in before]
    if not imported:
        raise RuntimeError('The file contained no objects.')
    label = (name or source.stem).strip() or source.stem
    collection = br.collection(label)
    for obj in imported:
        for owner in list(obj.users_collection):
            owner.objects.unlink(obj)
        collection.objects.link(obj)
    if scale != 1.0:
        for obj in imported:
            if obj.parent is None:
                obj.scale = tuple(c * float(scale) for c in obj.scale)
    bpy.context.view_layer.update()
    meshes = [o for o in imported if o.type == 'MESH']
    armatures = [o for o in imported if o.type == 'ARMATURE']
    depsgraph = bpy.context.evaluated_depsgraph_get()
    from mathutils import Vector
    corners = [o.matrix_world @ Vector(c) for o in meshes for c in o.bound_box]
    dims = [round(max(c[i] for c in corners) - min(c[i] for c in corners), 3) for i in range(3)] if corners else [0, 0, 0]
    return {
        'collection': collection.name, 'objects': [o.name for o in imported][:60],
        'meshes': len(meshes), 'armatures': len(armatures), 'bones': sum(len(a.data.bones) for a in armatures),
        'triangles': sum(validate.evaluated_triangles(o, depsgraph) for o in meshes),
        'materials': sorted({m.name for o in meshes for m in o.data.materials if m}),
        'has_uvs': all(o.data.uv_layers for o in meshes) if meshes else False,
        'animations': sorted(a.name for a in bpy.data.actions),
        'dimensions_m': dims,
        'note': 'Imported. Check scale (a person is about 1.8 m tall), orientation (Z up, front faces -Y) and the origin; then render it with blender_render_views.',
    }

