# SPDX-License-Identifier: GPL-3.0-or-later
# Adapted from general.py of BlendRelay MCP (https://github.com/shefq/blendrelay-mcp), commit f080d89.
# Modified 2026-11-28 for TurboMesh: headless operation, per-project storage.
"""Scene persistence, inspection, Python execution and checkpoints."""
import contextlib
import io
import json
import shutil
import time
import traceback
import uuid

import bpy
import mathutils

import scene_helpers


def scene_path(project):
    return project / 'blender' / 'scene.blend'


def save(project):
    path = scene_path(project)
    path.parent.mkdir(parents=True, exist_ok=True)
    result = bpy.ops.wm.save_as_mainfile(filepath=str(path), check_existing=False)
    if 'FINISHED' not in result:
        raise RuntimeError('The Blender scene could not be saved.')


def open_or_create(project):
    path = scene_path(project)
    if path.is_file():
        bpy.ops.wm.open_mainfile(filepath=str(path), load_ui=False, use_scripts=False)
    else:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.context.scene.unit_settings.system = 'METRIC'
        bpy.context.scene.render.fps = 30
        save(project)


# ── Inspection ──────────────────────────────────────────────────────────────

def _round(values, digits=3):
    return [round(float(v), digits) for v in values]


def _aabb(obj):
    if not getattr(obj, 'bound_box', None):
        return None
    world = [obj.matrix_world @ mathutils.Vector(corner) for corner in obj.bound_box]
    return {
        'aabb_min': _round(min(p[i] for p in world) for i in range(3)),
        'aabb_max': _round(max(p[i] for p in world) for i in range(3)),
        'dimensions': _round(obj.dimensions),
    }


def object_summary(obj, detail=False):
    info = {'name': obj.name, 'type': obj.type, 'location': _round(obj.location),
            'collections': [c.name for c in obj.users_collection]}
    if not detail:
        return info
    info.update(rotation=_round(obj.rotation_euler, 4), scale=_round(obj.scale, 4))
    bounds = _aabb(obj)
    if bounds:
        info.update(bounds)
    data = obj.data
    if obj.type == 'MESH':
        info['mesh'] = {'vertices': len(data.vertices), 'edges': len(data.edges), 'polygons': len(data.polygons),
                        'uv_layers': [layer.name for layer in data.uv_layers],
                        'shape_keys': [k.name for k in data.shape_keys.key_blocks] if data.shape_keys else []}
        info['vertex_groups'] = [group.name for group in obj.vertex_groups[:80]]
    elif obj.type == 'ARMATURE':
        info['armature'] = {'bones': len(data.bones), 'bone_names': [b.name for b in data.bones[:200]]}
    elif obj.type == 'LIGHT':
        info['light'] = {'type': data.type, 'energy': data.energy, 'color': _round(data.color)}
    elif obj.type == 'CAMERA':
        info['camera'] = {'type': data.type, 'lens': data.lens}
    if data and hasattr(data, 'materials'):
        info['materials'] = [m.name if m else None for m in data.materials]
    if obj.parent:
        info['parent'] = obj.parent.name
    info['children'] = [child.name for child in obj.children[:50]]
    info['modifiers'] = [{'name': m.name, 'type': m.type} for m in obj.modifiers[:30]]
    animation = obj.animation_data
    if animation:
        info['animation'] = {'action': animation.action.name if animation.action else None,
                             'nla_strips': [s.name for t in animation.nla_tracks for s in t.strips][:60]}
    return info


def scene_summary(project, offset=0, limit=50):
    scene = bpy.context.scene
    objects = list(scene.objects)
    return {
        'object_count': len(objects),
        'objects': [object_summary(o) for o in objects[offset:offset + limit]],
        'truncated': offset + limit < len(objects),
        'collections': [c.name for c in bpy.data.collections][:200],
        'actions': [a.name for a in bpy.data.actions][:200],
        'frame': {'start': scene.frame_start, 'end': scene.frame_end, 'current': scene.frame_current},
        'fps': scene.render.fps,
    }


def inspect_objects(project, names):
    result = []
    for name in names[:50]:
        obj = bpy.data.objects.get(name)
        result.append(object_summary(obj, detail=True) if obj else {'name': name, 'error': 'not found'})
    return {'objects': result}


def inspect_data(project, data_type, offset=0, limit=50):
    sources = {'objects': bpy.data.objects, 'collections': bpy.data.collections, 'materials': bpy.data.materials,
               'node_groups': bpy.data.node_groups, 'actions': bpy.data.actions, 'armatures': bpy.data.armatures,
               'images': bpy.data.images}
    if data_type not in sources:
        raise ValueError('Unsupported Blender data type')
    values = list(sources[data_type])
    items = []
    for item in values[offset:offset + limit]:
        row = {'name': item.name, 'users': item.users}
        if data_type == 'objects':
            row = object_summary(item, detail=True)
        elif data_type == 'collections':
            row.update(objects=[o.name for o in item.objects][:100], children=[c.name for c in item.children][:50])
        elif data_type == 'materials':
            row.update(nodes=[n.bl_idname for n in item.node_tree.nodes] if item.node_tree else [])
        elif data_type == 'node_groups':
            row.update(tree_type=item.bl_idname, nodes=len(item.nodes), links=len(item.links))
        elif data_type == 'actions':
            row.update(frame_range=list(item.frame_range))
        elif data_type == 'armatures':
            row.update(bones=[b.name for b in item.bones][:200])
        elif data_type == 'images':
            row.update(size=list(item.size), filepath=item.filepath, source=item.source)
        items.append(row)
    return {'data_type': data_type, 'total': len(values), 'items': items}


# ── Python execution ────────────────────────────────────────────────────────

def _names():
    return {'objects': set(bpy.data.objects.keys()), 'materials': set(bpy.data.materials.keys())}


def execute(project, code, label='Edit', save_checkpoint=False):
    """Runs agent-written Python. This is not a sandbox."""
    before_checkpoint = checkpoint(project, 'Before: ' + label) if save_checkpoint else None
    before = _names()
    namespace = {'bpy': bpy, 'mathutils': mathutils, 'br': scene_helpers, '__name__': '__gamegem__'}
    output = io.StringIO()
    response = {}
    try:
        compiled = compile(code, '<agent code>', 'exec')
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            exec(compiled, namespace, namespace)
        value = json.loads(json.dumps(namespace.get('result'), default=str))
        if len(json.dumps(value)) > 60000:
            value = {'truncated': True, 'text': str(value)[:60000]}
        response.update(executed=True, result=value)
    except BaseException:  # includes SystemExit, which must not end the worker
        response.update(executed=False, error=traceback.format_exc()[-8000:])
    after = _names()
    response.update(
        output=output.getvalue()[-20000:],
        created_objects=sorted(after['objects'] - before['objects'])[:200],
        removed_objects=sorted(before['objects'] - after['objects'])[:200],
        created_materials=sorted(after['materials'] - before['materials'])[:100],
        scene_object_count=len(bpy.context.scene.objects),
    )
    if before_checkpoint:
        response['checkpoint'] = before_checkpoint['version_id']
    return response


# ── Checkpoints ─────────────────────────────────────────────────────────────

def _checkpoint_dir(project):
    path = project / 'blender' / 'checkpoints'
    path.mkdir(parents=True, exist_ok=True)
    return path


def list_checkpoints(project):
    index = _checkpoint_dir(project) / 'index.json'
    return json.loads(index.read_text(encoding='utf-8')) if index.exists() else []


def checkpoint(project, label):
    directory = _checkpoint_dir(project)
    entries = list_checkpoints(project)
    key = uuid.uuid4().hex
    path = directory / (key + '.blend')
    result = bpy.ops.wm.save_as_mainfile(filepath=str(path), copy=True, check_existing=False)
    if 'FINISHED' not in result or not path.exists():
        raise RuntimeError('Checkpoint could not be saved; nothing was changed.')
    entry = {'version_id': key, 'label': str(label)[:160], 'created_at': time.time()}
    entries.append(entry)
    temporary = directory / 'index.tmp'
    temporary.write_text(json.dumps(entries, indent=2), encoding='utf-8')
    temporary.replace(directory / 'index.json')
    return entry


def restore(project, version_id):
    entry = next((e for e in list_checkpoints(project) if e['version_id'] == version_id), None)
    if entry is None:
        raise ValueError('Unknown checkpoint')
    # The path is rebuilt from the validated id, never taken from the index file.
    path = _checkpoint_dir(project) / (entry['version_id'] + '.blend')
    if not path.is_file():
        raise RuntimeError('The checkpoint file is missing.')
    backup = checkpoint(project, 'Before restoring ' + entry['label'])
    shutil.copy2(path, scene_path(project))
    bpy.ops.wm.open_mainfile(filepath=str(scene_path(project)), load_ui=False, use_scripts=False)
    return {'restored': version_id, 'backup': backup['version_id']}


# ── Shared lookup ───────────────────────────────────────────────────────────

def resolve_targets(names, types=None):
    """Names may be objects or collections. Children of a named object are included."""
    found = []

    def add(obj):
        if obj.name in bpy.context.scene.objects and obj not in found:
            found.append(obj)
        for child in obj.children:
            add(child)

    if not names:
        found = [o for o in bpy.context.scene.objects if not o.hide_render]
    for name in names or []:
        collection = bpy.data.collections.get(name)
        obj = bpy.data.objects.get(name)
        if obj:
            add(obj)
        elif collection:
            for member in collection.all_objects:
                add(member)
        else:
            raise ValueError(f'No object or collection is named {name!r}')
    return [o for o in found if types is None or o.type in types]
