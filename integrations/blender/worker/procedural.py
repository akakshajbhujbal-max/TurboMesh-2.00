# SPDX-License-Identifier: GPL-3.0-or-later
"""Dense, game-ready models built from code, with no agent and no pretrained model.

Each template is a recipe: it builds a clean low-density cage (with support loops so edges stay crisp),
the studio unwraps the cage, subdivides it into real dense geometry, adds relief by displacement,
bakes procedural materials into PBR textures and exports. Nothing here is a placeholder: the output
is the same kind of mesh an agent would model by hand, and agents may use these as starting forms.
"""
import math
import random
import re

import bmesh
import bpy
from mathutils import Matrix, Vector

import pipeline
import scene_helpers as br

# Subdivision levels, radial resolution and texture size for each quality tier.
DENSITY = {
    'standard': {'sub': 1, 'rad': 32, 'tex': 1024, 'ico': 5, 'octaves': 4},
    'high': {'sub': 2, 'rad': 48, 'tex': 2048, 'ico': 6, 'octaves': 5},
    'ultra': {'sub': 3, 'rad': 64, 'tex': 4096, 'ico': 7, 'octaves': 6},
}

WOODS = {'oak': (0.55, 0.38, 0.2), 'pine': (0.72, 0.55, 0.3), 'walnut': (0.3, 0.19, 0.11),
         'driftwood': (0.52, 0.47, 0.4), 'mahogany': (0.42, 0.18, 0.1)}
METALS = {'iron': (0.32, 0.33, 0.35), 'bronze': (0.62, 0.4, 0.18), 'brass': (0.78, 0.62, 0.25),
          'gold': (0.95, 0.72, 0.2), 'steel': (0.72, 0.74, 0.78), 'black steel': (0.14, 0.15, 0.17)}
STONES = {'granite': (0.52, 0.5, 0.48), 'sandstone': (0.75, 0.6, 0.4), 'slate': (0.28, 0.31, 0.35),
          'basalt': (0.17, 0.17, 0.19), 'mossy': (0.3, 0.38, 0.2)}
MARBLES = {'white': (0.92, 0.92, 0.9), 'cream': (0.9, 0.84, 0.7), 'grey': (0.62, 0.63, 0.66), 'rose': (0.88, 0.7, 0.68)}
GLAZES = {'terracotta': (0.72, 0.34, 0.2), 'celadon': (0.55, 0.75, 0.65), 'cobalt': (0.08, 0.2, 0.6),
          'ivory': (0.9, 0.86, 0.76), 'obsidian': (0.05, 0.05, 0.07)}


def _number(key, label, low, high, default, step=None):
    return {'key': key, 'label': label, 'type': 'number', 'min': low, 'max': high, 'default': default,
            'step': step or (high - low) / 100.0}


def _choice(key, label, options, default=None):
    return {'key': key, 'label': label, 'type': 'choice', 'options': list(options), 'default': default or list(options)[0]}


# ── Templates ───────────────────────────────────────────────────────────────

def _radius_at(profile, z):
    for (r0, z0), (r1, z1) in zip(profile, profile[1:]):
        if z0 != z1 and min(z0, z1) <= z <= max(z0, z1):
            return r0 + (r1 - r0) * (z - z0) / (z1 - z0)
    return max(r for r, _ in profile)


def _vase(bm, p, rng, d):
    h, w = p['height'], p['width']
    shapes = {
        'amphora': [(0, 0), (.20, 0), (.24, .015), (.26, .05), (.33, .17), (.41, .36), (.43, .5), (.39, .66), (.29, .79),
                    (.19, .87), (.16, .92), (.165, .96), (.22, .985), (.25, 1.0), (.22, 1.012), (.19, 1.0), (.15, .96),
                    (.12, .9), (0, .88)],
        'urn': [(0, 0), (.22, 0), (.25, .02), (.2, .06), (.17, .1), (.24, .22), (.37, .42), (.4, .56), (.34, .72),
                (.26, .84), (.3, .9), (.34, .96), (.33, 1.0), (.3, 1.0), (.25, .96), (.2, .9), (0, .88)],
        'bottle': [(0, 0), (.3, 0), (.34, .02), (.36, .1), (.35, .3), (.3, .5), (.2, .62), (.1, .72), (.075, .8),
                   (.075, .9), (.09, .96), (.1, 1.0), (.085, 1.0), (.055, .96), (.05, .85), (0, .84)],
        'bowl': [(0, 0), (.22, 0), (.26, .03), (.36, .14), (.5, .45), (.56, .8), (.58, .96), (.575, 1.0), (.55, 1.0),
                 (.5, .84), (.4, .52), (.25, .22), (0, .17)],
    }
    profile = [(r * w * h, z * h) for r, z in shapes[p['style']]]
    br.lathe(bm, profile, segments=d['rad'], material_index=0)
    for index in range(int(p['bands'])):
        z = h * (0.2 + 0.6 * (index + 1) / (p['bands'] + 1))
        radius = _radius_at(profile, z)
        br.torus(bm, major=radius, minor=h * 0.016, center=(0, 0, z), major_segments=d['rad'], material_index=1)
    if p['style'] == 'amphora':
        for side in (-1, 1):
            top, low = Vector((side * .17 * w * h, 0, .9 * h)), Vector((side * .41 * w * h, 0, .55 * h))
            control = Vector((side * .58 * w * h, 0, .9 * h))
            path = [((1 - t) ** 2) * top + 2 * (1 - t) * t * control + (t ** 2) * low for t in [i / 14 for i in range(15)]]
            br.sweep(bm, path, radius=lambda t: h * (0.022 + 0.01 * math.sin(math.pi * t)), sides=12, material_index=0)


def _rock(bm, p, rng, d):
    result = bmesh.ops.create_icosphere(bm, subdivisions=3, radius=0.5)
    size = p['size']
    stretch = {'boulder': (1.0, 0.85, 0.7), 'shard': (0.55, 0.45, 1.5), 'pebble': (1.1, 0.9, 0.55)}[p['style']]
    stretch = Vector((stretch[0] * rng.uniform(0.9, 1.1), stretch[1] * rng.uniform(0.9, 1.1), stretch[2]))
    for v in result['verts']:
        v.co = Vector((v.co.x * stretch.x, v.co.y * stretch.y, v.co.z * stretch.z)) * size
    for f in bm.faces:
        f.material_index = 0


def _crate(bm, p, rng, d):
    s = p['size']
    half, board, rail = s / 2, s * 0.045, s * 0.09
    count = int(p['planks'])
    gap = s * 0.006
    height = (s - rail * 2) / count
    for side in range(4):
        angle = side * math.pi / 2
        for i in range(count):
            z = rail + height * (i + 0.5)
            wobble = rng.uniform(-0.004, 0.004) * s
            br.box(bm, (s - rail * 0.3, board, height - gap), (0, half - board / 2 + wobble, z), 0, orbit=angle)
    for sx in (-1, 1):
        for sy in (-1, 1):
            br.box(bm, (rail, rail, s), (sx * (half - rail / 2), sy * (half - rail / 2), s / 2), 1)
    for z in (rail / 2, s - rail / 2):
        for side in range(4):
            br.box(bm, (s, rail * 0.9, rail), (0, half - rail * 0.45, z), 1, orbit=side * math.pi / 2)
    br.box(bm, (s - rail, s - rail, board), (0, 0, s - rail * 0.55), 0)
    br.box(bm, (s - rail, s - rail, board), (0, 0, rail * 0.55), 0)
    if p['braces']:
        for side in range(4):
            length = math.hypot(s - rail * 2, s - rail * 2)
            br.box(bm, (rail * 0.8, board * 0.9, length), (0, half - board * 0.2, s / 2), 1, tilt=math.atan2(1, 1) * (1 if side % 2 else -1), orbit=side * math.pi / 2)


TEMPLATES = {
    'vase': {
        'title': 'Vase and urn', 'category': 'prop',
        'description': 'Turned ceramic vessels: amphora, urn, bottle or bowl, with raised bands and glaze.',
        'params': [_choice('style', 'Shape', ['amphora', 'urn', 'bottle', 'bowl']),
                   _number('height', 'Height (m)', 0.2, 1.6, 0.6), _number('width', 'Width', 0.6, 1.6, 1.0),
                   _number('bands', 'Raised bands', 0, 6, 2, 1), _choice('glaze', 'Glaze', list(GLAZES))],
        'materials': lambda p: [('ceramic', GLAZES[p['glaze']], dict(roughness=0.2, bump=0.05)),
                                ('metal', METALS['bronze'], dict(roughness=0.4))],
        'build': _vase, 'bevel': 0.0,
        'relief': lambda p, d: [dict(strength=0.0006 * p['height'], scale=22, per_material={0: 1.0})],
    },
    'rock': {
        'title': 'Rock and boulder', 'category': 'environment',
        'description': 'Carved, layered rock with real fractal relief. Boulders, shards and pebbles.',
        'params': [_choice('style', 'Shape', ['boulder', 'shard', 'pebble']), _number('size', 'Size (m)', 0.2, 4.0, 1.2),
                   _number('roughness', 'Roughness', 0.0, 1.0, 0.6), _choice('stone', 'Stone', list(STONES))],
        'materials': lambda p: [('stone', STONES[p['stone']], dict(roughness=0.85, bump=0.6, scale=3))],
        'build': _rock, 'bevel': 0.0, 'extra_levels': 2,
        'relief': lambda p, d: [
            dict(strength=0.10 * p['size'] * (0.4 + p['roughness']), scale=1.1 / p['size'], octaves=2, ridged=True, seed=1),
            dict(strength=0.028 * p['size'] * (0.4 + p['roughness']), scale=4.5 / p['size'], octaves=4, seed=2),
            dict(strength=0.004 * p['size'] * (0.4 + p['roughness']), scale=26.0 / p['size'], octaves=d['octaves'], seed=3)],
        'flatten_base': True,
    },
    'crate': {
        'title': 'Wooden crate', 'category': 'prop',
        'description': 'A planked crate with corner posts, rails and optional diagonal braces.',
        'params': [_number('size', 'Size (m)', 0.3, 1.8, 0.8), _number('planks', 'Planks per side', 3, 7, 4, 1),
                   _number('braces', 'Diagonal braces', 0, 1, 1, 1), _choice('wood', 'Wood', list(WOODS))],
        'materials': lambda p: [('wood', WOODS[p['wood']], dict(roughness=0.7, bump=0.5)),
                                ('wood', tuple(c * 0.8 for c in WOODS[p['wood']]), dict(roughness=0.75, bump=0.5, seed=3))],
        'build': _crate, 'bevel': 0.006,
        'relief': lambda p, d: [dict(strength=0.0012 * p['size'] * 10, scale=14, octaves=d['octaves'], seed=4)],
    },
}

# ── Engine ──────────────────────────────────────────────────────────────────

def _resolve(spec, given):
    values = {}
    given = given or {}
    for item in spec['params']:
        value = given.get(item['key'], item['default'])
        if item['type'] == 'number':
            try:
                value = float(value)
            except (TypeError, ValueError):
                value = float(item['default'])
            value = max(item['min'], min(item['max'], value))
        elif value not in item['options']:
            value = item['default']
        values[item['key']] = value
    return values


def templates(project):
    """What can be built, with the settings each one accepts."""
    return [{'id': key, 'title': spec['title'], 'description': spec['description'], 'category': spec['category'],
             'params': spec['params']} for key, spec in TEMPLATES.items()]


def _remove(stem):
    obj = bpy.data.objects.get(stem)
    if obj:
        mesh = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        if mesh and mesh.users == 0:
            bpy.data.meshes.remove(mesh)
    for material in [m for m in bpy.data.materials if m.name.startswith(f'M_{stem}_')]:
        bpy.data.materials.remove(material)


def build(project, template, params=None, seed=1, quality='high', name=None, bake=False):
    """Builds one template into the scene as a single dense mesh with an unwrapped, textured surface."""
    if template not in TEMPLATES:
        raise ValueError(f'Unknown template {template!r}. Choose from {sorted(TEMPLATES)}')
    if quality not in DENSITY:
        raise ValueError(f'quality must be one of {sorted(DENSITY)}')
    spec = TEMPLATES[template]
    p = _resolve(spec, params)
    d = DENSITY[quality]
    rng = random.Random(int(seed))
    stem = re.sub(r'[^A-Za-z0-9_-]+', '_', name or spec['title']).strip('_')[:60] or template
    _remove(stem)

    materials = []
    for index, (kind, color, options) in enumerate(spec['materials'](p)):
        options = dict(options)
        options.setdefault('seed', int(seed) + index)
        materials.append(br.pbr(f'M_{stem}_{index}', kind, (*color, 1.0), **options))
    obj = br.cage(stem, materials)
    bm = bmesh.new()
    spec['build'](bm, p, rng, d)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(obj.data)
    bm.free()
    cage_faces = len(obj.data.polygons)

    # Unwrap the light cage; subdivision carries the UVs onto the dense mesh.
    pipeline.uv_unwrap(project, obj.name, angle_limit=66.0, island_margin=0.012)
    br.subdivide(obj, levels=d['sub'] + spec.get('extra_levels', 0), bevel=spec.get('bevel', 0.0), bevel_segments=2)
    for relief in spec['relief'](p, d):
        relief = dict(relief)
        relief.setdefault('octaves', d['octaves'])
        relief['seed'] = relief.get('seed', 0) + int(seed)
        br.displace(obj, **relief)
    if spec.get('flatten_base'):
        floor = min(v.co.z for v in obj.data.vertices) * 0.62
        for vertex in obj.data.vertices:
            if vertex.co.z < floor:
                vertex.co.z = floor
        obj.data.update()
    if spec.get('detail'):
        spec['detail'](obj, p, d)
    br.finish_smooth(obj, 50)

    # Origin at the base centre, as game engines expect.
    low = Vector((min(v.co.x for v in obj.data.vertices), min(v.co.y for v in obj.data.vertices), min(v.co.z for v in obj.data.vertices)))
    high = Vector((max(v.co.x for v in obj.data.vertices), max(v.co.y for v in obj.data.vertices), max(v.co.z for v in obj.data.vertices)))
    obj.data.transform(Matrix.Translation((-(low.x + high.x) / 2, -(low.y + high.y) / 2, -low.z)))
    obj.data.update()
    collection = br.collection(stem)
    for owner in list(obj.users_collection):
        owner.objects.unlink(obj)
    collection.objects.link(obj)

    baked = None
    if bake:
        baked = pipeline.bake_textures(project, obj.name, stem, size=d['tex'], samples=8)
    return {'object': obj.name, 'template': template, 'category': spec['category'], 'params': p, 'quality': quality, 'seed': int(seed),
            'cage_faces': cage_faces, 'triangles': br.triangles(obj),
            'dimensions_m': [round(high.x - low.x, 3), round(high.y - low.y, 3), round(high.z - low.z, 3)],
            'baked': baked, 'next': 'Render it with blender_render_views, then bake_textures (if not baked), validate and export.'}

# ── More templates ──────────────────────────────────────────────────────────

def _barrel(bm, p, rng, d):
    h = p['height']
    radius = h * 0.36
    bulge = 0.15

    def rim(t):
        return radius * (1 - bulge * (2 * t - 1) ** 2)

    outer = [(rim(i / 14) * (0.97 if i in (0, 14) else 1.0), h * i / 14) for i in range(15)]
    profile = [(0, 0), (outer[0][0] * 0.9, 0), (outer[0][0], h * 0.012)] + outer[1:-1] + \
              [(outer[-1][0], h - h * 0.012), (outer[-1][0] * 0.94, h), (outer[-1][0] * 0.88, h - h * 0.012),
               (outer[-1][0] * 0.88, h - h * 0.035), (0, h - h * 0.035)]
    br.lathe(bm, profile, segments=d['rad'], material_index=0)
    slots = {2: [0.18, 0.82], 3: [0.12, 0.5, 0.88], 4: [0.1, 0.3, 0.7, 0.9]}[int(p['hoops'])]
    for t in slots:
        r = rim(t) + h * 0.008
        w, th = h * 0.032, h * 0.012
        br.lathe(bm, [(r, h * t - w), (r + th, h * t - w * 0.85), (r + th, h * t + w * 0.85), (r, h * t + w), (r, h * t - w)],
                 segments=d['rad'], material_index=1)


def _barrel_detail(obj, p, d):
    h, staves = p['height'], int(p['staves'])
    depth = h * 0.012

    def stave(co, normal):
        if abs(normal.z) > 0.75 or co.z < h * 0.03 or co.z > h * 0.97:
            return 0.0
        edge = abs(math.sin(staves * math.atan2(co.y, co.x) / 2.0))
        return -depth * (1.0 - edge ** 0.22)

    br.displace_fn(obj, stave, per_material={0})


def _chest(bm, p, rng, d):
    w = p['width']
    depth, body = w * 0.55, w * 0.4
    br.box(bm, (w, depth, body), (0, 0, body / 2), 0)
    for k in range(4):
        z = body * (k + 0.5) / 4
        for side in (-1, 1):
            br.box(bm, (w * 0.985, depth * 0.03, body / 4 - w * 0.006), (0, side * depth * 0.5, z), 0)
    radius = depth / 2
    arch = [(radius * math.cos(a * math.pi / 14), radius * 0.92 * math.sin(a * math.pi / 14)) for a in range(15)]
    br.extrude_profile(bm, arch, w * 1.01, center=(0, 0, body), plane='YZ', material_index=0)
    bigger = [(u * 1.045, v * 1.06) for u, v in arch]
    for x in (-w * 0.32, 0, w * 0.32):
        if x == 0 and not p['lock']:
            continue
        br.extrude_profile(bm, bigger, w * 0.07, center=(x, 0, body), plane='YZ', material_index=1)
        br.box(bm, (w * 0.07, depth * 1.04, body), (x, 0, body / 2), 1)
    for sx in (-1, 1):
        for sy in (-1, 1):
            br.box(bm, (w * 0.06, w * 0.06, body * 1.02), (sx * (w / 2 - w * 0.022), sy * (depth / 2 - w * 0.022), body / 2), 1)
    if p['lock']:
        br.box(bm, (w * 0.1, depth * 0.06, body * 0.3), (0, depth / 2 + depth * 0.02, body * 0.88), 1)


def _chest_detail(obj, p, d):
    br.displace(obj, strength=p['width'] * 0.0015, scale=12, octaves=d['octaves'], seed=7, per_material={0: 1.0})


def _column(bm, p, rng, d):
    h, R = p['height'], p['radius']
    pl = R * 0.22
    br.box(bm, (R * 2.7, R * 2.7, pl), (0, 0, pl / 2), 0)
    zb = pl
    base = [(0, zb), (R * 1.2, zb), (R * 1.22, zb + R * 0.06), (R * 1.14, zb + R * 0.14), (R * 1.17, zb + R * 0.22),
            (R * 1.08, zb + R * 0.3), (R * 1.0, zb + R * 0.36), (R * 0.98, zb + R * 0.42)]
    z1 = h - R * 0.74
    z0 = zb + R * 0.42
    shaft = []
    for i in range(1, 13):
        t = i / 12
        shaft.append((R * (0.98 - 0.12 * t ** 1.2 + 0.025 * math.sin(math.pi * t)), z0 + (z1 - z0) * t))
    cap = [(R * 0.86, z1 + R * 0.04), (R * 0.9, z1 + R * 0.09), (R * 1.04, z1 + R * 0.18), (R * 1.2, z1 + R * 0.34),
           (R * 1.3, z1 + R * 0.43), (R * 1.3, z1 + R * 0.52), (0, z1 + R * 0.52)]
    br.lathe(bm, base + shaft + cap, segments=d['rad'] + (d['rad'] % 4 == 0) * 0, material_index=0)
    br.box(bm, (R * 2.7, R * 2.7, R * 0.22), (0, 0, z1 + R * 0.52 + R * 0.11), 0)


def _column_detail(obj, p, d):
    h, R, flutes = p['height'], p['radius'], int(p['flutes'])
    z0, z1 = R * 0.22 + R * 0.5, h - R * 0.82
    depth = R * 0.075

    def flute(co, normal):
        if flutes == 0 or co.z < z0 or co.z > z1 or abs(normal.z) > 0.6:
            return 0.0
        fade = min(1.0, (co.z - z0) / (R * 0.25), (z1 - co.z) / (R * 0.25))
        edge = abs(math.cos(flutes * math.atan2(co.y, co.x) / 2.0))
        return -depth * fade * (edge ** 0.45)

    br.displace_fn(obj, flute)
    br.displace(obj, strength=R * 0.004, scale=5 / R, octaves=d['octaves'], seed=3)


def _sword(bm, p, rng, d):
    L = p['length']
    styles = {'arming': (0.058, 0.62, 0.1), 'longsword': (0.05, 0.7, 0.115), 'falchion': (0.075, 0.6, 0.085), 'dagger': (0.04, 0.55, 0.06)}
    width, blade_share, guard = styles[p['style']]
    blade_len = L * blade_share
    hilt = L - blade_len
    grip_top = hilt * 0.8
    g_w = L * guard
    # Pommel and grip along Z (the blade points up), a lathe each.
    br.lathe(bm, [(0, 0), (L * 0.022, 0), (L * 0.028, hilt * 0.04), (L * 0.026, hilt * 0.1), (L * 0.016, hilt * 0.14), (0, hilt * 0.14)],
             segments=d['rad'] // 2, material_index=1)
    br.lathe(bm, [(0, hilt * 0.14), (L * 0.0125, hilt * 0.14), (L * 0.0145, hilt * 0.3), (L * 0.0125, hilt * 0.5),
                  (L * 0.0145, hilt * 0.7), (L * 0.0125, grip_top), (0, grip_top)], segments=d['rad'] // 2, material_index=2)
    br.box(bm, (g_w, L * 0.026, L * 0.024), (0, 0, grip_top + L * 0.012), 1)
    for side in (-1, 1):
        br.lathe(bm, [(0, -L * 0.014), (L * 0.014, -L * 0.012), (L * 0.017, 0), (L * 0.014, L * 0.012), (0, L * 0.014)],
                 segments=16, material_index=1, offset=(side * g_w / 2, 0, grip_top + L * 0.012))
    br.lathe(bm, [(0, grip_top - L * 0.004), (L * 0.019, grip_top - L * 0.002), (L * 0.019, grip_top + L * 0.02), (0, grip_top + L * 0.024)],
             segments=16, material_index=1)
    rings = []
    z_start = grip_top + L * 0.024
    stations = 26
    for i in range(stations + 1):
        t = i / stations
        hw = width / 2 * (1 - 0.5 * t ** 1.6)
        if p['style'] == 'falchion':
            hw = width / 2 * (1 + 0.35 * math.sin(math.pi * min(1, t * 1.15)) - 0.6 * t ** 3)
        thickness = L * 0.0042 * (1 - 0.45 * t)
        if t > 0.9:
            k = max(0.02, (1 - t) / 0.1)
            hw *= k
            thickness *= k
        z = z_start + blade_len * t
        ring = [(hw, 0), (hw * .55, thickness), (hw * .16, thickness), (0, thickness * .55), (-hw * .16, thickness),
                (-hw * .55, thickness), (-hw, 0), (-hw * .55, -thickness), (-hw * .16, -thickness),
                (0, -thickness * .55), (hw * .16, -thickness), (hw * .55, -thickness)]
        rings.append([(x, y, z) for x, y in ring])
    br.ring_loft(bm, rings, material_index=0)


def _sword_detail(obj, p, d):
    L = p['length']
    top = L * (1 - {'arming': 0.62, 'longsword': 0.7, 'falchion': 0.6, 'dagger': 0.55}[p['style']])

    def wrap(co, normal):
        if co.z > top * 0.78 or co.z < top * 0.17 or abs(normal.z) > 0.5:
            return 0.0
        return L * 0.0009 * (0.5 + 0.5 * math.sin(26 * math.atan2(co.y, co.x) + 210 * co.z)) * (1 if True else 0)

    br.displace_fn(obj, wrap, per_material={2})


def _mushroom(bm, p, rng, d):
    h = p['height']
    count = int(p['clusters'])
    for index in range(count):
        scale = 1.0 if index == 0 else rng.uniform(0.45, 0.8)
        angle = rng.uniform(0, math.tau)
        spread = 0.0 if index == 0 else h * rng.uniform(0.28, 0.45)
        ox, oy = math.cos(angle) * spread, math.sin(angle) * spread
        hh = h * scale
        sr = hh * 0.1
        cap_r = hh * 0.46 * p['cap']
        cap_h = hh * 0.34
        hs = hh * 0.66
        stem = [(0, 0), (sr * 1.5, 0), (sr * 1.75, hh * 0.04), (sr * 1.3, hh * 0.14), (sr * 1.0, hh * 0.4),
                (sr * 0.9, hh * 0.62), (sr, hs), (0, hs)]
        br.lathe(bm, stem, segments=d['rad'] // 2, material_index=1, offset=(ox, oy, 0))
        top = [(sr, hs), (cap_r * 0.3, hs + cap_h * 0.06), (cap_r * 0.7, hs + cap_h * 0.04), (cap_r * 0.97, hs + cap_h * 0.1),
               (cap_r, hs + cap_h * 0.26), (cap_r * 0.9, hs + cap_h * 0.58), (cap_r * 0.62, hs + cap_h * 0.85),
               (cap_r * 0.28, hs + cap_h * 0.98), (0, hs + cap_h)]
        br.lathe(bm, top, segments=d['rad'], material_index=0, offset=(ox, oy, 0))


def _mushroom_detail(obj, p, d):
    h = p['height']

    def gills(co, normal):
        if normal.z > -0.35:
            return 0.0
        return h * 0.0035 * abs(math.sin(48 * math.atan2(co.y, co.x)))

    br.displace_fn(obj, gills, per_material={0})
    br.displace(obj, strength=h * 0.004, scale=9 / h, octaves=d['octaves'], seed=5)


def _lantern(bm, p, rng, d):
    h, sides = p['height'], int(p['sides'])
    R = h * 0.2
    seg = sides * 4
    br.lathe(bm, [(0, 0), (R * 1.05, 0), (R * 1.1, h * 0.02), (R * 1.04, h * 0.05), (R * 0.9, h * 0.08), (R * 0.9, h * 0.1), (0, h * 0.1)],
             segments=seg, material_index=0)
    for k in range(sides):
        angle = math.tau * k / sides
        br.box(bm, (R * 0.08, R * 0.08, h * 0.6), (math.cos(angle) * R * 0.88, math.sin(angle) * R * 0.88, h * 0.4),
               0, rotation_z=angle)
        mid = angle + math.pi / sides
        width = 2 * R * 0.88 * math.sin(math.pi / sides) * 0.86
        radius = R * 0.88 * math.cos(math.pi / sides)
        br.box(bm, (R * 0.035, width, h * 0.54), (math.cos(mid) * radius, math.sin(mid) * radius, h * 0.4), 1, rotation_z=mid)
    br.lathe(bm, [(R * 0.8, h * 0.68), (R * 1.0, h * 0.68), (R * 1.0, h * 0.7), (R * 0.8, h * 0.7), (R * 0.8, h * 0.68)],
             segments=seg, material_index=0)
    br.lathe(bm, [(R * 1.06, h * 0.7), (R * 1.12, h * 0.72), (R * 0.95, h * 0.78), (R * 0.55, h * 0.87), (R * 0.2, h * 0.94),
                  (R * 0.13, h * 0.96), (R * 0.15, h * 0.98), (R * 0.09, h), (0, h)], segments=seg, material_index=0)
    handle = [(R * 0.75 * math.cos(a), 0, h * 0.96 + R * 0.75 * math.sin(a)) for a in [math.pi * i / 16 for i in range(17)]]
    br.sweep(bm, handle, radius=R * 0.045, sides=10, material_index=0)
    br.lathe(bm, [(0, h * 0.1), (R * 0.22, h * 0.1), (R * 0.22, h * 0.3), (R * 0.2, h * 0.315), (R * 0.03, h * 0.32), (R * 0.03, h * 0.36), (0, h * 0.36)],
             segments=24, material_index=2)


def _lantern_detail(obj, p, d):
    br.displace(obj, strength=p['height'] * 0.0007, scale=18 / p['height'], octaves=d['octaves'], seed=9, per_material={0: 1.0})


TEMPLATES.update({
    'barrel': {
        'title': 'Barrel', 'category': 'prop',
        'description': 'A staved wooden barrel with iron hoops and a recessed lid.',
        'params': [_number('height', 'Height (m)', 0.4, 1.5, 0.9), _number('staves', 'Staves', 10, 28, 18, 1),
                   _number('hoops', 'Hoops', 2, 4, 3, 1), _choice('wood', 'Wood', list(WOODS))],
        'materials': lambda p: [('wood', WOODS[p['wood']], dict(roughness=0.75, bump=0.6, vertical=True)),
                                ('metal', METALS['iron'], dict(roughness=0.5, bump=0.1))],
        'build': _barrel, 'detail': _barrel_detail, 'bevel': 0.0, 'extra_levels': 1,
        'relief': lambda p, d: [dict(strength=p['height'] * 0.0014, scale=10 / p['height'], octaves=d['octaves'], seed=2, per_material={0: 1.0})],
    },
    'chest': {
        'title': 'Treasure chest', 'category': 'prop',
        'description': 'A planked chest with an arched lid, metal straps, corner posts and a lock.',
        'params': [_number('width', 'Width (m)', 0.4, 1.6, 0.9), _number('lock', 'Lock', 0, 1, 1, 1),
                   _choice('wood', 'Wood', list(WOODS)), _choice('metal', 'Metal', list(METALS))],
        'materials': lambda p: [('wood', WOODS[p['wood']], dict(roughness=0.7, bump=0.5)),
                                ('metal', METALS[p['metal']], dict(roughness=0.38, bump=0.3))],
        'build': _chest, 'detail': _chest_detail, 'bevel': 0.005, 'extra_levels': 1, 'relief': lambda p, d: [],
    },
    'column': {
        'title': 'Classical column', 'category': 'environment',
        'description': 'A fluted stone column with moulded base, tapering shaft and a carved capital.',
        'params': [_number('height', 'Height (m)', 1.5, 6.0, 3.4), _number('radius', 'Radius (m)', 0.12, 0.6, 0.3),
                   _number('flutes', 'Flutes (0 = smooth)', 0, 32, 20, 1), _choice('marble', 'Stone', list(MARBLES))],
        'materials': lambda p: [('marble', MARBLES[p['marble']], dict(roughness=0.35, bump=0.15, scale=2))],
        'build': _column, 'detail': _column_detail, 'bevel': 0.012, 'extra_levels': 1, 'relief': lambda p, d: [],
    },
    'sword': {
        'title': 'Sword', 'category': 'weapon',
        'description': 'A bladed weapon with fullered blade, guard, wrapped grip and pommel.',
        'params': [_choice('style', 'Style', ['arming', 'longsword', 'falchion', 'dagger']),
                   _number('length', 'Length (m)', 0.35, 1.5, 1.0), _choice('metal', 'Blade', ['steel', 'black steel', 'bronze']),
                   _choice('fittings', 'Fittings', ['brass', 'gold', 'bronze', 'iron'])],
        'materials': lambda p: [('metal', METALS[p['metal']], dict(roughness=0.2)),
                                ('metal', METALS[p['fittings']], dict(roughness=0.32)),
                                ('leather', (0.16, 0.09, 0.05), dict(roughness=0.7, bump=0.8))],
        'build': _sword, 'detail': _sword_detail, 'bevel': 0.0, 'extra_levels': 1,
        'relief': lambda p, d: [dict(strength=p['length'] * 0.0003, scale=30, octaves=3, seed=1, per_material={0: 1.0, 1: 1.0})],
    },
    'mushroom': {
        'title': 'Mushroom cluster', 'category': 'environment',
        'description': 'A cluster of mushrooms with gilled caps and organic stems.',
        'params': [_number('height', 'Height (m)', 0.1, 0.8, 0.3), _number('cap', 'Cap size', 0.6, 1.7, 1.0),
                   _number('clusters', 'Mushrooms', 1, 6, 3, 1), _choice('variety', 'Variety', ['amanita', 'brown', 'purple', 'orange'])],
        'materials': lambda p: [
            ({'amanita': 'spots'}.get(p['variety'], 'leather'),
             {'amanita': (0.75, 0.08, 0.06), 'brown': (0.4, 0.24, 0.12), 'purple': (0.4, 0.2, 0.5), 'orange': (0.85, 0.42, 0.1)}[p['variety']],
             dict(roughness=0.5, bump=0.0, scale=2)),
            ('leather', (0.9, 0.86, 0.75), dict(roughness=0.7, bump=0.4))],
        'build': _mushroom, 'detail': _mushroom_detail, 'bevel': 0.0, 'extra_levels': 1, 'relief': lambda p, d: [],
    },
    'lantern': {
        'title': 'Lantern', 'category': 'prop',
        'description': 'A faceted lantern with posts, glass panes, a conical roof, handle and candle.',
        'params': [_number('height', 'Height (m)', 0.2, 0.9, 0.4), _number('sides', 'Sides', 4, 8, 6, 2),
                   _choice('metal', 'Metal', ['iron', 'bronze', 'brass', 'black steel'])],
        'materials': lambda p: [('metal', METALS[p['metal']], dict(roughness=0.45, bump=0.3)),
                                ('plain', (0.95, 0.6, 0.15), dict(roughness=0.08)),
                                ('plain', (0.92, 0.88, 0.75), dict(roughness=0.6))],
        'build': _lantern, 'detail': _lantern_detail, 'bevel': 0.0015, 'extra_levels': 0, 'relief': lambda p, d: [],
    },
})


