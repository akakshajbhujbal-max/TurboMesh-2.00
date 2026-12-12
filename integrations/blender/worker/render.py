# SPDX-License-Identifier: GPL-3.0-or-later
"""Camera renders for visual inspection. Works without a window or viewport."""
import math
import re
import uuid

import bpy
from mathutils import Vector

import focused_view
import scene_ops

# Direction from the target towards the camera. Assets face -Y.
VIEWS = {
    'front': (0.0, -1.0, 0.06),
    'back': (0.0, 1.0, 0.06),
    'left': (1.0, 0.0, 0.06),
    'right': (-1.0, 0.0, 0.06),
    'top': (0.0, -0.001, 1.0),
    'three_quarter': (0.68, -0.72, 0.38),
    'rear_quarter': (-0.68, 0.72, 0.38),
}
ENGINES = {'eevee': ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT'), 'workbench': ('BLENDER_WORKBENCH',), 'cycles': ('CYCLES',)}


def _set_engine(scene, engine):
    for identifier in ENGINES[engine]:
        try:
            scene.render.engine = identifier
            return identifier
        except TypeError:
            continue
    raise RuntimeError(f'The {engine} renderer is not available in this Blender.')


def render_views(project, targets=None, views=None, engine='eevee', lighting='studio', size=768,
                 wireframe=False, frame=None, label='view', close_up=None):
    scene = bpy.context.scene
    views = views or ['three_quarter', 'front', 'left']
    unknown = [v for v in views if v not in VIEWS]
    if unknown:
        raise ValueError(f'Unknown view(s): {unknown}. Choose from {sorted(VIEWS)}')
    if engine not in ENGINES:
        raise ValueError('engine must be eevee, workbench or cycles')
    size = max(256, min(1600, int(size)))
    objects = scene_ops.resolve_targets(targets, {'MESH', 'CURVE', 'SURFACE', 'FONT', 'META'})
    if not objects:
        raise ValueError('There is nothing visible to render.')

    original_frame = scene.frame_current
    if frame is not None:
        scene.frame_set(int(frame))
    depsgraph = bpy.context.evaluated_depsgraph_get()
    low, high, center, corners = focused_view._evaluated_bounds(objects, depsgraph)
    if close_up:
        # Frame a smaller box around a point, as fractions of the bounds, e.g. a face.
        dims = high - low
        center = low + Vector((dims.x * close_up[0], dims.y * close_up[1], dims.z * close_up[2]))
        half = max(dims) * 0.14
        corners = [center + Vector((x, y, z)) for x in (-half, half) for y in (-half, half) for z in (-half, half)]
        low, high = center - Vector((half,) * 3), center + Vector((half,) * 3)
    radius = max((high - low).length * 0.5, 0.05)

    render = scene.render
    saved = {
        'camera': scene.camera, 'engine': render.engine, 'x': render.resolution_x, 'y': render.resolution_y,
        'percent': render.resolution_percentage, 'path': render.filepath,
        'format': render.image_settings.file_format, 'transparent': render.film_transparent,
        'world': scene.world, 'shading_light': scene.display.shading.light,
        'color_type': scene.display.shading.color_type,
    }
    visibility = {o: o.hide_render for o in scene.objects}
    temporary = []
    images = []
    try:
        wanted = set(objects)
        for obj in scene.objects:
            if obj not in wanted and obj.type not in ('LIGHT', 'ARMATURE', 'EMPTY'):
                obj.hide_render = True
            if obj.type == 'LIGHT' and lighting == 'studio':
                obj.hide_render = True
        _set_engine(scene, 'workbench' if wireframe else engine)
        render.resolution_x = render.resolution_y = size
        render.resolution_percentage = 100
        render.image_settings.file_format = 'PNG'
        render.film_transparent = False

        if lighting == 'studio':
            world = bpy.data.worlds.new('GG_StudioWorld')
            world.use_nodes = True
            background = world.node_tree.nodes.get('Background')
            background.inputs['Color'].default_value = (0.18, 0.19, 0.21, 1.0)
            background.inputs['Strength'].default_value = 0.8
            scene.world = world
            temporary.append(world)
            # Key, fill and rim suns follow no object, so brightness is scale independent.
            for name, direction, energy in (('Key', (0.5, -0.8, 0.7), 3.2), ('Fill', (-0.9, -0.3, 0.25), 1.1),
                                            ('Rim', (-0.2, 0.9, 0.6), 2.4)):
                data = bpy.data.lights.new('GG_' + name, 'SUN')
                data.energy = energy
                data.angle = math.radians(12)
                light = bpy.data.objects.new('GG_' + name, data)
                light.rotation_euler = (-Vector(direction)).to_track_quat('-Z', 'Y').to_euler()
                scene.collection.objects.link(light)
                temporary.extend([light, data])

        if wireframe:
            scene.display.shading.light = 'FLAT'
            scene.display.shading.color_type = 'MATERIAL'
            ink = bpy.data.materials.new('GG_Wire')
            ink.diffuse_color = (0.02, 0.02, 0.02, 1)
            temporary.append(ink)
            for obj in [o for o in objects if o.type == 'MESH']:
                data = obj.data.copy()
                data.materials.clear()
                data.materials.append(ink)
                for polygon in data.polygons:
                    polygon.material_index = 0
                overlay = obj.copy()
                overlay.data = data
                scene.collection.objects.link(overlay)
                modifier = overlay.modifiers.new('GG_WireModifier', 'WIREFRAME')
                modifier.thickness = radius * 0.004
                modifier.use_even_offset = False
                overlay.hide_render = False
                temporary.extend([overlay, data])
        else:
            scene.display.shading.light = 'STUDIO'
            scene.display.shading.color_type = 'MATERIAL'

        camera_data = bpy.data.cameras.new('GG_Camera')
        camera_data.lens = 85
        camera_data.clip_start = max(0.002, radius * 0.01)
        camera_data.clip_end = max(1000.0, radius * 60)
        camera = bpy.data.objects.new('GG_Camera', camera_data)
        scene.collection.objects.link(camera)
        scene.camera = camera
        temporary.extend([camera, camera_data])

        folder = project / 'renders'
        folder.mkdir(parents=True, exist_ok=True)
        stem = re.sub(r'[^A-Za-z0-9_-]+', '-', label)[:40] or 'view'
        tag = uuid.uuid4().hex[:6]
        for view in views:
            direction = Vector(VIEWS[view]).normalized()
            _, coverage, framed, _ = focused_view._calculate_distance_and_frame(
                scene, camera, center, direction, corners, radius, 0.08)
            path = folder / f'{stem}-{tag}-{view}{"-wire" if wireframe else ""}.png'
            render.filepath = str(path)
            bpy.ops.render.render(write_still=True)
            if not path.is_file():
                raise RuntimeError(f'Blender did not write the {view} render.')
            images.append({'view': view, 'path': path.relative_to(project).as_posix(),
                           'fully_framed': framed, 'frame_coverage': coverage})
    finally:
        for obj, hidden in visibility.items():
            obj.hide_render = hidden
        scene.camera = saved['camera']
        scene.world = saved['world']
        render.engine = saved['engine']
        render.resolution_x, render.resolution_y = saved['x'], saved['y']
        render.resolution_percentage = saved['percent']
        render.filepath = saved['path']
        render.image_settings.file_format = saved['format']
        render.film_transparent = saved['transparent']
        scene.display.shading.light = saved['shading_light']
        scene.display.shading.color_type = saved['color_type']
        # Objects are listed before their data, so removal order is safe.
        for block in temporary:
            if isinstance(block, bpy.types.Object):
                bpy.data.objects.remove(block, do_unlink=True)
        for block in temporary:
            try:
                kind = type(block).__name__
            except ReferenceError:
                continue
            if kind == 'Object':
                continue
            collection = {'World': bpy.data.worlds, 'Material': bpy.data.materials, 'Mesh': bpy.data.meshes,
                          'Camera': bpy.data.cameras, 'SunLight': bpy.data.lights}.get(kind)
            if collection is not None:
                collection.remove(block)
        if frame is not None:
            scene.frame_set(original_frame)
    return {'images': images, 'size': size, 'engine': 'workbench' if wireframe else engine,
            'targets': [o.name for o in objects][:100], 'bounds': {'min': list(low), 'max': list(high)}}
