# SPDX-License-Identifier: GPL-3.0-or-later
# From BlendRelay MCP (https://github.com/shefq/blendrelay-mcp) commit f080d89, adopted by TurboMesh.
"""Small general-purpose helpers exposed to generated Blender Python as ``br``."""
import math
import bpy
from mathutils import Matrix, Vector


def collection(name, parent=None):
    result=bpy.data.collections.get(name) or bpy.data.collections.new(name)
    target=parent or bpy.context.scene.collection
    if result.name not in target.children:target.children.link(result)
    return result


def material(name, color=(.8,.8,.8,1), metallic=0.0, roughness=.5):
    result=bpy.data.materials.get(name) or bpy.data.materials.new(name)
    result.diffuse_color=(*color[:3],color[3] if len(color)>3 else 1)
    result.use_nodes=True
    shader=result.node_tree.nodes.get('Principled BSDF')
    if shader:
        shader.inputs['Base Color'].default_value=result.diffuse_color
        shader.inputs['Metallic'].default_value=metallic
        shader.inputs['Roughness'].default_value=roughness
    return result


def assign(obj, mat):
    if obj.data and hasattr(obj.data,'materials'):
        if obj.data.materials:obj.data.materials[0]=mat
        else:obj.data.materials.append(mat)
    return obj


def _move_to(obj, target):
    for owner in list(obj.users_collection):owner.objects.unlink(obj)
    target.objects.link(obj)
    return obj


def cube(name, location=(0,0,0), dimensions=(1,1,1), material=None, target=None, bevel=0.0):
    bpy.ops.mesh.primitive_cube_add(location=location)
    obj=bpy.context.object;obj.name=name;obj.dimensions=dimensions
    bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    if target:_move_to(obj,target)
    if material:assign(obj,material)
    if bevel:
        modifier=obj.modifiers.new('Edge softness','BEVEL');modifier.width=bevel;modifier.segments=3
    return obj


def cylinder(name, location=(0,0,0), radius=1, depth=2, vertices=32, material=None, target=None):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices,radius=radius,depth=depth,location=location)
    obj=bpy.context.object;obj.name=name
    if target:_move_to(obj,target)
    if material:assign(obj,material)
    return obj


def area_light(name, location, energy=1000, size=5, color=(1,1,1), rotation=(0,0,0)):
    data=bpy.data.lights.get(name) or bpy.data.lights.new(name,'AREA')
    data.energy=energy;data.shape='DISK';data.size=size;data.color=color
    obj=bpy.data.objects.get(name) or bpy.data.objects.new(name,data)
    if not obj.users_collection:bpy.context.scene.collection.objects.link(obj)
    obj.location=location;obj.rotation_euler=rotation
    return obj


def camera(name='Camera', location=(10,-10,8), target=(0,0,0), lens=45):
    data=bpy.data.cameras.get(name) or bpy.data.cameras.new(name)
    obj=bpy.data.objects.get(name) or bpy.data.objects.new(name,data)
    if not obj.users_collection:bpy.context.scene.collection.objects.link(obj)
    obj.location=location;data.lens=lens;look_at(obj,target);bpy.context.scene.camera=obj
    return obj


def look_at(obj, target):
    direction=Vector(target)-obj.location
    if direction.length:obj.rotation_euler=direction.to_track_quat('-Z','Y').to_euler()
    return obj


def world(color=(.05,.05,.05,1), strength=.5):
    scene=bpy.context.scene
    scene.world=scene.world or bpy.data.worlds.new('BlendRelay World')
    scene.world.use_nodes=True
    background=scene.world.node_tree.nodes.get('Background')
    if background:
        background.inputs['Color'].default_value=color
        background.inputs['Strength'].default_value=strength
    return scene.world


def smooth(obj, angle_degrees=30):
    if obj.type=='MESH':
        for polygon in obj.data.polygons:polygon.use_smooth=True
        if hasattr(obj.data,'set_sharp_from_angle'):
            obj.data.set_sharp_from_angle(angle=math.radians(angle_degrees))
    return obj

# ── High-detail modelling (added for dense, game-ready meshes) ─────────────
# These build real geometry: nothing here is a shading trick. Dense meshes come from subdividing a
# clean, well-supported cage, then adding relief with displacement, then applying every modifier.
import random as _random

import bmesh
from mathutils import noise as _noise


def cage(name, material_slots=None):
    """An empty mesh object, linked to the scene, ready to be filled with bmesh."""
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    for material in material_slots or []:
        mesh.materials.append(material)
    return obj


def _normalise(bm):
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])


def lathe(bm, profile, segments=48, material_index=0, offset=(0, 0, 0), scale=1.0, closed_axis=True):
    """Revolves a profile of (radius, height) points around the Z axis into the bmesh.

    Points on the axis (radius 0) close the shape. List them from bottom to top. Add extra points
    near corners: they become support loops that keep edges crisp after subdivision.
    """
    before_faces = set(bm.faces)
    before_verts = set(bm.verts)
    verts = [bm.verts.new((max(r, 0.0) * scale, 0.0, z * scale)) for r, z in profile]
    edges = [bm.edges.new((verts[i], verts[i + 1])) for i in range(len(verts) - 1)]
    bmesh.ops.spin(bm, geom=verts + edges, cent=(0, 0, 0), axis=(0, 0, 1), angle=math.tau, steps=segments,
                   use_merge=True, use_duplicate=False)
    new_faces = [f for f in bm.faces if f not in before_faces]
    for face in new_faces:
        face.material_index = material_index
    ox, oy, oz = offset
    if ox or oy or oz:
        bmesh.ops.translate(bm, verts=[v for v in bm.verts if v not in before_verts], vec=(ox, oy, oz))
    _normalise(bm)
    return [f for f in bm.faces if f not in before_faces]


def box(bm, size=(1, 1, 1), center=(0, 0, 0), material_index=0, rotation_z=0.0, tilt=0.0, orbit=0.0):
    """A cuboid. rotation_z and tilt (about Y) turn it about its own centre; orbit then swings the placed
    box around the world Z axis, which is how four sides of a crate are made from one."""
    created = bmesh.ops.create_cube(bm, size=1.0)
    verts = created['verts']
    matrix = (Matrix.Rotation(orbit, 4, 'Z') @ Matrix.Translation(center) @ Matrix.Rotation(rotation_z, 4, 'Z')
              @ Matrix.Rotation(tilt, 4, 'Y') @ Matrix.Diagonal((*size, 1.0)))
    bmesh.ops.transform(bm, matrix=matrix, verts=verts)
    for face in {f for v in verts for f in v.link_faces}:
        face.material_index = material_index
    return verts

def torus(bm, major=1.0, minor=0.1, center=(0, 0, 0), major_segments=48, minor_segments=12, material_index=0):
    """A ring lying flat (axis Z). Built as a lathe of a circle."""
    before_faces = set(bm.faces)
    profile = [(major + minor * math.cos(a), minor * math.sin(a))
               for a in [math.tau * i / minor_segments for i in range(minor_segments)]]
    verts = [bm.verts.new((r, 0.0, z)) for r, z in profile]
    edges = [bm.edges.new((verts[i], verts[(i + 1) % len(verts)])) for i in range(len(verts))]
    bmesh.ops.spin(bm, geom=verts + edges, cent=(0, 0, 0), axis=(0, 0, 1), angle=math.tau,
                   steps=major_segments, use_merge=True, use_duplicate=False)
    fresh = [f for f in bm.faces if f not in before_faces]
    for face in fresh:
        face.material_index = material_index
    if center[2] or center[0] or center[1]:
        bmesh.ops.translate(bm, verts=list({v for f in fresh for v in f.verts}), vec=center)
    _normalise(bm)


def apply_modifiers(obj):
    """Turns the evaluated result of every modifier into the object's real mesh."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(depsgraph)
    mesh = bpy.data.meshes.new_from_object(evaluated, depsgraph=depsgraph)
    old = obj.data
    obj.data = mesh
    obj.modifiers.clear()
    if old.users == 0:
        bpy.data.meshes.remove(old)
    return obj


def triangles(obj):
    """The real triangle count after modifiers."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    mesh = obj.evaluated_get(depsgraph).to_mesh()
    try:
        mesh.calc_loop_triangles()
        return len(mesh.loop_triangles)
    finally:
        obj.evaluated_get(depsgraph).to_mesh_clear()


def subdivide(obj, levels=2, bevel=0.0, bevel_segments=2, bevel_angle=35.0, apply=True):
    """Bevels hard edges, then applies Catmull-Clark subdivision `levels` times. Real geometry."""
    if bevel > 0:
        modifier = obj.modifiers.new('GG_Bevel', 'BEVEL')
        modifier.width = bevel
        modifier.segments = bevel_segments
        modifier.limit_method = 'ANGLE'
        modifier.angle_limit = math.radians(bevel_angle)
        modifier.harden_normals = False
    if levels > 0:
        modifier = obj.modifiers.new('GG_Subsurf', 'SUBSURF')
        modifier.levels = levels
        modifier.render_levels = levels
        modifier.quality = 3
        modifier.uv_smooth = 'PRESERVE_BOUNDARIES'
    return apply_modifiers(obj) if apply else obj


def displace(obj, strength=0.01, scale=8.0, octaves=5, seed=0, per_material=None, ridged=False, direction='normal',
             lacunarity=2.1, gain=0.5):
    """Moves every vertex along its normal by fractal noise: stone relief, wood grain, hammered metal.

    strength: peak distance in metres. scale: features per metre. per_material: {material_index: factor}
    scales or removes the effect on parts that should stay smooth.
    """
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.normal_update()
    offset = Vector((seed * 17.31, seed * 9.77, seed * 5.13))
    for vertex in bm.verts:
        factor = 1.0
        if per_material:
            indices = {f.material_index for f in vertex.link_faces}
            factor = max((per_material.get(i, 0.0) for i in indices), default=0.0)
            if factor == 0.0:
                continue
        point = vertex.co * scale + offset
        if ridged:
            value = 1.0 - abs(_noise.fractal(point, gain * 2, lacunarity, octaves, noise_basis='PERLIN_ORIGINAL')) * 2.0
            value = value * value - 0.35
        else:
            value = _noise.fractal(point, 1.0 - gain, lacunarity, octaves, noise_basis='PERLIN_ORIGINAL')
        if direction == 'normal':
            vertex.co += vertex.normal * (value * strength * factor)
        else:
            vertex.co.z += value * strength * factor
    bm.normal_update()
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return obj


def finish_smooth(obj, angle=45):
    """Smooth shading everywhere except genuinely sharp creases."""
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    if hasattr(obj.data, 'set_sharp_from_angle'):
        obj.data.set_sharp_from_angle(angle=math.radians(angle))
    return obj


def pbr(name, kind='stone', color=(0.5, 0.5, 0.5, 1), seed=0, scale=4.0, roughness=0.6, metallic=0.0, bump=0.4, vertical=False):
    """A procedural Principled material. Kinds: stone, wood, metal, ceramic, marble, leather, cloth, plain.

    Procedural nodes are not exported by FBX or glTF. Call bake_textures on the object afterwards.
    """
    material = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    material.use_nodes = True
    tree = material.node_tree
    tree.nodes.clear()
    out = tree.nodes.new('ShaderNodeOutputMaterial')
    shader = tree.nodes.new('ShaderNodeBsdfPrincipled')
    tree.links.new(shader.outputs['BSDF'], out.inputs['Surface'])
    out.location = (700, 0)
    shader.location = (400, 0)
    rng = _random.Random(seed)
    base = Vector(color[:3])

    def node(kind_, x, y, **values):
        item = tree.nodes.new(kind_)
        item.location = (x, y)
        for key, value in values.items():
            setattr(item, key, value)
        return item

    def ramp(dark, light, x, y, mid=None):
        item = node('ShaderNodeValToRGB', x, y)
        item.color_ramp.elements[0].color = (*dark, 1)
        item.color_ramp.elements[1].color = (*light, 1)
        if mid:
            element = item.color_ramp.elements.new(0.5)
            element.color = (*mid, 1)
        return item

    shader.inputs['Roughness'].default_value = roughness
    shader.inputs['Metallic'].default_value = metallic
    shader.inputs['Base Color'].default_value = (*base, 1)
    height = None
    if kind == 'plain':
        return material
    mapping = node('ShaderNodeMapping', -900, 0)
    mapping.inputs['Location'].default_value = (rng.random() * 50, rng.random() * 50, rng.random() * 50)
    coords = node('ShaderNodeTexCoord', -1100, 0)
    tree.links.new(coords.outputs['Object'], mapping.inputs['Vector'])
    vector = mapping.outputs['Vector']

    if kind == 'wood' and vertical:
        mapping.inputs['Scale'].default_value = (scale * 5, scale * 5, scale * 0.45)
        streak = node('ShaderNodeTexNoise', -650, 200, noise_dimensions='3D')
        streak.inputs['Scale'].default_value = 6.0
        streak.inputs['Detail'].default_value = 6.0
        streak.inputs['Roughness'].default_value = 0.62
        streak.inputs['Distortion'].default_value = 0.35
        tree.links.new(vector, streak.inputs['Vector'])
        colour = ramp((base * 0.58)[:], tuple(min(1.0, c * 1.08) for c in base[:]), -350, 200)
        tree.links.new(streak.outputs['Fac'], colour.inputs['Fac'])
        tree.links.new(colour.outputs['Color'], shader.inputs['Base Color'])
        height = streak.outputs['Fac']
    elif kind == 'wood':
        mapping.inputs['Scale'].default_value = (scale * 0.6, scale * 0.6, scale * 1.6)
        wave = node('ShaderNodeTexWave', -650, 200, wave_type='BANDS', bands_direction='Z')
        wave.inputs['Scale'].default_value = 3.0
        wave.inputs['Distortion'].default_value = 2.2
        wave.inputs['Detail'].default_value = 3.0
        wave.inputs['Detail Scale'].default_value = 1.5
        wave.inputs['Detail Roughness'].default_value = 0.5
        tree.links.new(vector, wave.inputs['Vector'])
        grain = node('ShaderNodeTexNoise', -650, -50, noise_dimensions='3D')
        grain.inputs['Scale'].default_value = 40.0
        grain.inputs['Detail'].default_value = 4.0
        tree.links.new(vector, grain.inputs['Vector'])
        blend = node('ShaderNodeMath', -430, 150, operation='MULTIPLY_ADD')
        tree.links.new(wave.outputs['Fac'], blend.inputs[0])
        blend.inputs[1].default_value = 0.8
        tree.links.new(grain.outputs['Fac'], blend.inputs[2])
        blend.use_clamp = True
        colour = ramp((base * 0.55)[:], tuple(min(1.0, c * 1.08) for c in base[:]), -230, 150)
        tree.links.new(blend.outputs['Value'], colour.inputs['Fac'])
        tree.links.new(colour.outputs['Color'], shader.inputs['Base Color'])
        height = blend.outputs['Value']
    elif kind in ('stone', 'marble'):
        mapping.inputs['Scale'].default_value = (scale, scale, scale)
        fine = node('ShaderNodeTexNoise', -650, 100, noise_dimensions='3D')
        fine.inputs['Scale'].default_value = 6.0
        fine.inputs['Detail'].default_value = 14.0
        fine.inputs['Roughness'].default_value = 0.65
        tree.links.new(vector, fine.inputs['Vector'])
        if kind == 'marble':
            clouds = ramp(tuple(c * 0.84 for c in base[:]), tuple(min(1.0, c * 1.03) for c in base[:]), -400, 450)
            tree.links.new(fine.outputs['Fac'], clouds.inputs['Fac'])
            wave = node('ShaderNodeTexWave', -650, 350, wave_type='BANDS', bands_direction='DIAGONAL')
            wave.inputs['Scale'].default_value = 1.1
            wave.inputs['Distortion'].default_value = 7.0
            wave.inputs['Detail'].default_value = 3.0
            tree.links.new(vector, wave.inputs['Vector'])
            veins = node('ShaderNodeValToRGB', -400, 250)
            veins.color_ramp.elements[0].position = 0.0
            veins.color_ramp.elements[0].color = (1, 1, 1, 1)
            veins.color_ramp.elements[1].position = 0.46
            veins.color_ramp.elements[1].color = (1, 1, 1, 1)
            core = veins.color_ramp.elements.new(0.49)
            core.color = (0.5, 0.5, 0.54, 1)
            edge = veins.color_ramp.elements.new(0.53)
            edge.color = (1, 1, 1, 1)
            tree.links.new(wave.outputs['Fac'], veins.inputs['Fac'])
            mixed = node('ShaderNodeMix', -200, 350, data_type='RGBA', blend_type='MULTIPLY')
            mixed.inputs[0].default_value = 0.55
            tree.links.new(clouds.outputs['Color'], mixed.inputs[6])
            tree.links.new(veins.outputs['Color'], mixed.inputs[7])
            tree.links.new(mixed.outputs[2], shader.inputs['Base Color'])
            height = fine.outputs['Fac']
        else:
            cells = node('ShaderNodeTexVoronoi', -650, -150)
            cells.inputs['Scale'].default_value = 3.0
            tree.links.new(vector, cells.inputs['Vector'])
            mix = node('ShaderNodeMath', -420, 0, operation='MULTIPLY_ADD')
            tree.links.new(fine.outputs['Fac'], mix.inputs[0])
            mix.inputs[1].default_value = 0.7
            tree.links.new(cells.outputs['Distance'], mix.inputs[2])
            colour = ramp((base * 0.35)[:], tuple(min(1.0, c * 1.25) for c in base[:]), -200, 0, mid=(base * 0.8)[:])
            tree.links.new(mix.outputs['Value'], colour.inputs['Fac'])
            tree.links.new(colour.outputs['Color'], shader.inputs['Base Color'])
            height = mix.outputs['Value']
    elif kind == 'metal':
        mapping.inputs['Scale'].default_value = (scale * 3, scale * 3, scale * 0.6)
        scratch = node('ShaderNodeTexNoise', -650, 0, noise_dimensions='3D')
        scratch.inputs['Scale'].default_value = 70.0
        scratch.inputs['Detail'].default_value = 8.0
        tree.links.new(vector, scratch.inputs['Vector'])
        rough = node('ShaderNodeMapRange', -400, -200)
        rough.inputs['To Min'].default_value = max(0.05, roughness - 0.18)
        rough.inputs['To Max'].default_value = min(1.0, roughness + 0.22)
        tree.links.new(scratch.outputs['Fac'], rough.inputs['Value'])
        tree.links.new(rough.outputs['Result'], shader.inputs['Roughness'])
        tint = ramp((base * 0.75)[:], tuple(min(1.0, c * 1.1) for c in base[:]), -400, 100)
        tree.links.new(scratch.outputs['Fac'], tint.inputs['Fac'])
        tree.links.new(tint.outputs['Color'], shader.inputs['Base Color'])
        shader.inputs['Metallic'].default_value = max(metallic, 0.95)
        height = scratch.outputs['Fac']
    elif kind == 'ceramic':
        mapping.inputs['Scale'].default_value = (scale, scale, scale)
        cells = node('ShaderNodeTexVoronoi', -650, 0, feature='DISTANCE_TO_EDGE')
        cells.inputs['Scale'].default_value = 2.5
        tree.links.new(vector, cells.inputs['Vector'])
        crackle = node('ShaderNodeMapRange', -420, 0)
        crackle.inputs['From Max'].default_value = 0.08
        crackle.inputs['To Min'].default_value = 0.78
        crackle.inputs['To Max'].default_value = 1.0
        tree.links.new(cells.outputs['Distance'], crackle.inputs['Value'])
        mixer = node('ShaderNodeMix', -200, 100, data_type='RGBA', blend_type='MULTIPLY')
        mixer.inputs[0].default_value = 0.1
        mixer.inputs[6].default_value = (*base, 1)
        tree.links.new(crackle.outputs['Result'], mixer.inputs[7])
        tree.links.new(mixer.outputs[2], shader.inputs['Base Color'])
        height = crackle.outputs['Result']
    elif kind == 'spots':
        mapping.inputs['Scale'].default_value = (scale * 3, scale * 3, scale * 3)
        cells = node('ShaderNodeTexVoronoi', -650, 0)
        cells.inputs['Scale'].default_value = 7.0
        tree.links.new(vector, cells.inputs['Vector'])
        step = ramp((0.93, 0.9, 0.84), tuple(base[:]), -400, 0)
        step.color_ramp.interpolation = 'CONSTANT'
        step.color_ramp.elements[1].position = 0.2
        tree.links.new(cells.outputs['Distance'], step.inputs['Fac'])
        tree.links.new(step.outputs['Color'], shader.inputs['Base Color'])
        height = cells.outputs['Distance']
    elif kind in ('leather', 'cloth'):
        mapping.inputs['Scale'].default_value = (scale * 2, scale * 2, scale * 2)
        cells = node('ShaderNodeTexVoronoi', -650, 0)
        cells.inputs['Scale'].default_value = 40.0 if kind == 'leather' else 90.0
        tree.links.new(vector, cells.inputs['Vector'])
        tint = ramp((base * 0.6)[:], tuple(min(1.0, c * 1.1) for c in base[:]), -400, 0)
        tree.links.new(cells.outputs['Distance'], tint.inputs['Fac'])
        tree.links.new(tint.outputs['Color'], shader.inputs['Base Color'])
        height = cells.outputs['Distance']
    if kind == 'metal':
        bump = min(bump, 0.12)
    if height is not None and bump > 0:
        bump_node = node('ShaderNodeBump', 100, -250)
        bump_node.inputs['Strength'].default_value = bump
        bump_node.inputs['Distance'].default_value = 0.02
        tree.links.new(height, bump_node.inputs['Height'])
        tree.links.new(bump_node.outputs['Normal'], shader.inputs['Normal'])
    return material


def ring_loft(bm, rings, material_index=0, cap_start=True, cap_end=True, closed=True):
    """Bridges rings of equal length (each a list of 3D points) into a tube-like surface.

    This is how blades, handles, trunks and any swept or tapered form are made: give the cross-section
    at several stations and the studio joins them with quads.
    """
    count = len(rings[0])
    if any(len(r) != count for r in rings):
        raise ValueError('Every ring needs the same number of points.')
    grid = [[bm.verts.new(Vector(p)) for p in ring] for ring in rings]
    faces = []
    for a, b in zip(grid, grid[1:]):
        span = count if closed else count - 1
        for i in range(span):
            j = (i + 1) % count
            faces.append(bm.faces.new((a[i], a[j], b[j], b[i])))
    for cap, wanted, flip in ((grid[0], cap_start, True), (grid[-1], cap_end, False)):
        if wanted and closed:
            face = bm.faces.new(list(reversed(cap)) if flip else cap)
            faces.append(face)
    for face in faces:
        face.material_index = material_index
    _normalise(bm)
    return faces


def sweep(bm, path, radius=0.02, sides=12, material_index=0, cap=True, taper=None):
    """A tube along a list of 3D points. radius may be a number or a function of 0..1 along the path."""
    points = [Vector(p) for p in path]
    rings = []
    previous_normal = None
    for index, point in enumerate(points):
        if index == 0:
            tangent = points[1] - points[0]
        elif index == len(points) - 1:
            tangent = points[-1] - points[-2]
        else:
            tangent = points[index + 1] - points[index - 1]
        tangent.normalize()
        if previous_normal is None:
            helper = Vector((0, 0, 1)) if abs(tangent.z) < 0.9 else Vector((1, 0, 0))
            previous_normal = tangent.cross(helper).normalized()
        else:
            previous_normal = (previous_normal - tangent * previous_normal.dot(tangent)).normalized()
        binormal = tangent.cross(previous_normal).normalized()
        t = index / max(1, len(points) - 1)
        r = radius(t) if callable(radius) else radius
        rings.append([point + (previous_normal * math.cos(math.tau * k / sides) + binormal * math.sin(math.tau * k / sides)) * r
                      for k in range(sides)])
    return ring_loft(bm, rings, material_index, cap, cap)


def extrude_profile(bm, outline, depth, center=(0, 0, 0), plane='XZ', material_index=0):
    """Extrudes a closed 2D outline into a solid. plane XZ extrudes along Y, YZ along X, XY along Z."""
    axes = {'XZ': (0, 2, 1), 'YZ': (1, 2, 0), 'XY': (0, 1, 2)}[plane]
    half = depth / 2.0
    rings = []
    for offset in (-half, half):
        ring = []
        for u, v in outline:
            point = [0.0, 0.0, 0.0]
            point[axes[0]], point[axes[1]], point[axes[2]] = u, v, offset
            ring.append(Vector(point) + Vector(center))
        rings.append(ring)
    return ring_loft(bm, rings, material_index)


def displace_fn(obj, function, per_material=None):
    """Moves each vertex along its normal by function(vertex_position, normal) metres."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.normal_update()
    for vertex in bm.verts:
        if per_material is not None:
            indices = {f.material_index for f in vertex.link_faces}
            if not any(i in per_material for i in indices):
                continue
        vertex.co += vertex.normal * function(vertex.co.copy(), vertex.normal.copy())
    bm.normal_update()
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return obj






