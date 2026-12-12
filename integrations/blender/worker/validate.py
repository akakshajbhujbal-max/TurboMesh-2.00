# SPDX-License-Identifier: GPL-3.0-or-later
# Mesh checks extend mesh_tools.validate of BlendRelay MCP (commit f080d89). Modified 2026-11-28.
"""Technical production checks. Passing says nothing about how an asset looks."""
import datetime
import math

import bmesh
import bpy

import scene_ops

CATEGORIES = ('character', 'creature', 'environment', 'hard_surface', 'prop', 'furniture', 'weapon', 'clothing', 'other')
DEFORMING = ('character', 'creature')
DEFAULT_BUDGET = {'character': 100000, 'creature': 100000, 'environment': 500000, 'hard_surface': 80000,
                  'prop': 30000, 'furniture': 40000, 'weapon': 40000, 'clothing': 40000, 'other': 100000}
# Budgets are advice, not a barrier. Denser tiers exist for models meant to be shown close up.
QUALITY_BUDGET = {
    'standard': DEFAULT_BUDGET,
    'high': {'character': 600000, 'creature': 600000, 'environment': 800000, 'hard_surface': 300000, 'prop': 250000,
             'furniture': 250000, 'weapon': 250000, 'clothing': 250000, 'other': 300000},
    'ultra': {'character': 2000000, 'creature': 2000000, 'environment': 2500000, 'hard_surface': 1200000, 'prop': 1200000,
              'furniture': 1200000, 'weapon': 1200000, 'clothing': 1200000, 'other': 1200000},
}
# Node types that Blender's FBX and glTF exporters understand.
EXPORTABLE_NODES = {'ShaderNodeBsdfPrincipled', 'ShaderNodeOutputMaterial', 'ShaderNodeTexImage',
                    'ShaderNodeNormalMap', 'ShaderNodeUVMap', 'ShaderNodeMapping', 'ShaderNodeTexCoord',
                    'ShaderNodeSeparateColor', 'NodeFrame', 'NodeReroute'}
PRIMITIVES = {(8, 6): 'cube', (482, 512): 'UV sphere', (64, 34): 'cylinder', (42, 80): 'icosphere',
              (33, 33): 'cone', (576, 576): 'torus', (4, 1): 'plane'}


def material_problems(material):
    """Reasons a material will look different after export."""
    if not material.node_tree:
        return []
    output = next((n for n in material.node_tree.nodes
                   if n.bl_idname == 'ShaderNodeOutputMaterial' and n.is_active_output), None)
    if output is None or not output.inputs['Surface'].is_linked:
        return ['has no connected surface shader']
    if output.inputs['Surface'].links[0].from_node.bl_idname != 'ShaderNodeBsdfPrincipled':
        return ['does not use a Principled BSDF as its surface shader']
    # Only nodes that actually feed the output matter.
    pending, seen, bad = [output], set(), set()
    while pending:
        node = pending.pop()
        if node.name in seen:
            continue
        seen.add(node.name)
        if node.bl_idname not in EXPORTABLE_NODES:
            bad.add(node.bl_label)
        for socket in node.inputs:
            pending.extend(link.from_node for link in socket.links)
        if node.bl_idname == 'ShaderNodeTexImage' and node.image is None:
            bad.add('empty image texture')
    return [f'uses nodes that do not export ({", ".join(sorted(bad))}); bake textures first'] if bad else []


def evaluated_triangles(obj, depsgraph):
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    try:
        mesh.calc_loop_triangles()
        return len(mesh.loop_triangles)
    finally:
        evaluated.to_mesh_clear()


def find_armature(obj):
    for modifier in obj.modifiers:
        if modifier.type == 'ARMATURE' and modifier.object:
            return modifier.object
    return obj.parent if obj.parent and obj.parent.type == 'ARMATURE' else None


def armature_animations(armature):
    """Actions that will travel with this armature."""
    data = armature.animation_data
    if not data:
        return [], None
    strips = [s.action.name for t in data.nla_tracks for s in t.strips if s.action]
    return sorted(set(strips)), data.action.name if data.action else None


def _check_mesh(obj, add):
    mesh = obj.data
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        nonfinite = sum(not all(math.isfinite(c) for c in v.co) for v in bm.verts)
        if nonfinite:
            add('error', 'nonfinite_vertices', f'{nonfinite} vertices have invalid coordinates.')
            return
        zero_faces = sum(f.calc_area() < 1e-10 for f in bm.faces)
        if zero_faces:
            add('error', 'zero_area_faces', f'{zero_faces} faces have no area.')
        zero_edges = sum(e.calc_length() < 1e-7 for e in bm.edges)
        if zero_edges:
            add('error', 'zero_length_edges', f'{zero_edges} edges have no length.')
        loose = sum(not v.link_faces for v in bm.verts)
        if loose:
            add('error', 'loose_geometry', f'{loose} vertices belong to no face.')
        crowded = sum(len(e.link_faces) > 2 for e in bm.edges)
        if crowded:
            add('error', 'edges_with_extra_faces', f'{crowded} edges join more than two faces (often internal faces).')
        flipped = 0
        for edge in bm.edges:
            if len(edge.link_loops) == 2:
                first, second = edge.link_loops
                # Neighbouring faces with matching normals traverse a shared edge in opposite directions.
                if first.vert == second.vert:
                    flipped += 1
        if flipped:
            add('error', 'inconsistent_normals', f'{flipped} edges join faces whose normals point opposite ways.')
        boundary = sum(e.is_boundary for e in bm.edges)
        if boundary:
            add('warning', 'open_boundaries', f'{boundary} open boundary edges. Confirm each opening is intentional.')
        ngons = sum(len(f.verts) > 4 for f in bm.faces)
        if ngons:
            add('warning', 'ngons', f'{ngons} faces have more than four sides.')
        positions = {}
        for v in bm.verts:
            key = (round(v.co.x, 5), round(v.co.y, 5), round(v.co.z, 5))
            positions[key] = positions.get(key, 0) + 1
        doubled = sum(count - 1 for count in positions.values() if count > 1)
        if doubled:
            add('warning', 'overlapping_vertices', f'{doubled} vertices sit on top of other vertices.')
    finally:
        bm.free()


def _check_skin(obj, armature, add):
    bones = {b.name for b in armature.data.bones if b.use_deform}
    names = {g.index: g.name for g in obj.vertex_groups}
    unweighted = excess = unnormalised = 0
    for vertex in obj.data.vertices:
        weights = [g.weight for g in vertex.groups if names.get(g.group) in bones and g.weight > 1e-4]
        if not weights:
            unweighted += 1
            continue
        if len(weights) > 4:
            excess += 1
        if abs(sum(weights) - 1.0) > 0.02:
            unnormalised += 1
    if unweighted:
        add('error', 'unweighted_vertices', f'{unweighted} vertices follow no bone.')
    if excess:
        add('warning', 'many_influences', f'{excess} vertices have more than four bone influences.')
    if unnormalised:
        add('warning', 'unnormalised_weights', f'{unnormalised} vertices have weights that do not total 1.')


def validate_asset(project, objects, category, triangle_budget=None, required_animations=None, quality='standard'):
    if category not in CATEGORIES:
        raise ValueError(f'category must be one of {CATEGORIES}')
    targets = scene_ops.resolve_targets(objects)
    meshes = [o for o in targets if o.type == 'MESH']
    armatures = [o for o in targets if o.type == 'ARMATURE']
    for mesh in meshes:
        rig = find_armature(mesh)
        if rig and rig not in armatures:
            armatures.append(rig)
    issues = []

    def reporter(name):
        return lambda severity, code, message: issues.append(
            {'severity': severity, 'code': code, 'object': name, 'message': message})

    asset = reporter(None)
    if not meshes:
        asset('error', 'no_meshes', 'The asset contains no mesh objects.')
    depsgraph = bpy.context.evaluated_depsgraph_get()
    triangles = lod0_triangles = 0
    materials = set()
    corners = []
    for obj in meshes:
        add = reporter(obj.name)
        count = evaluated_triangles(obj, depsgraph)
        triangles += count
        if '_LOD' not in obj.name:
            lod0_triangles += count
        if not obj.data.polygons:
            add('error', 'no_faces', 'The mesh has no faces.')
            continue
        _check_mesh(obj, add)
        scale = obj.matrix_world.to_scale()
        if obj.matrix_world.determinant() < 0:
            add('error', 'negative_scale', 'Negative scale mirrors the normals. Apply the transform.')
        elif any(abs(s - 1.0) > 1e-4 for s in scale):
            add('error', 'unapplied_scale', f'Scale is {[round(s, 3) for s in scale]}. Apply scale before export.')
        if any(abs(a) > 1e-4 for a in obj.rotation_euler) and not obj.parent:
            add('warning', 'unapplied_rotation', 'Rotation has not been applied.')
        if not obj.data.uv_layers:
            add('error', 'missing_uvs', 'The mesh has no UV map.')
        else:
            uvs = obj.data.uv_layers.active.uv
            if uvs and all(abs(u.vector.x) < 1e-6 and abs(u.vector.y) < 1e-6 for u in uvs):
                add('error', 'collapsed_uvs', 'Every UV coordinate is at the origin.')
            elif any(not (-0.001 <= c <= 1.001) for u in uvs for c in u.vector):
                add('warning', 'uvs_outside_tile', 'Some UVs lie outside 0 to 1 (fine only for tiling textures).')
        slots = [s.material for s in obj.material_slots]
        if not slots or any(m is None for m in slots):
            add('error', 'missing_material', 'The mesh has an empty or missing material slot.')
        materials.update(m for m in slots if m)
        signature = (len(obj.data.vertices), len(obj.data.polygons))
        if signature in PRIMITIVES and not obj.modifiers:
            add('warning', 'unmodified_primitive',
                f'Looks like an unedited {PRIMITIVES[signature]}. Primitives are not finished assets.')
        rig = find_armature(obj)
        if rig:
            _check_skin(obj, rig, add)
        elif category in DEFORMING:
            add('error', 'not_skinned', 'Character and creature meshes must be bound to an armature.')
        # Measured after modifiers, so mirrored or arrayed meshes report their real size.
        evaluated = obj.evaluated_get(depsgraph)
        shape = evaluated.to_mesh()
        if '_LOD' not in obj.name:
            corners.extend(evaluated.matrix_world @ v.co for v in shape.vertices)
        evaluated.to_mesh_clear()

    for material in sorted(materials, key=lambda m: m.name):
        for problem in material_problems(material):
            asset('error', 'material_will_not_export', f'Material "{material.name}" {problem}.')

    if category in DEFORMING and not armatures:
        asset('error', 'no_armature', 'No armature was found for this character or creature.')
    animations = []
    for armature in armatures:
        stored, active = armature_animations(armature)
        animations.extend(stored)
        if active and active not in stored:
            reporter(armature.name)('warning', 'action_not_in_nla',
                                    f'Action "{active}" is not on an NLA track, so it may not export.')
        if any(abs(s - 1.0) > 1e-4 for s in armature.matrix_world.to_scale()):
            reporter(armature.name)('error', 'unapplied_scale', 'Apply the armature scale before export.')
    for wanted in required_animations or []:
        if wanted not in animations:
            asset('error', 'missing_animation', f'Required animation "{wanted}" is not on an NLA track of the armature.')

    budget = triangle_budget or QUALITY_BUDGET.get(quality, DEFAULT_BUDGET)[category]
    # LOD copies are alternatives to the base mesh, so only the base counts against the budget.
    if lod0_triangles > budget:
        # Advice, not a barrier: a detailed game may need more than the usual budget.
        asset('warning', 'over_triangle_budget', f'{lod0_triangles} triangles exceed the suggested budget of {budget}.')
    dimensions = [0.0, 0.0, 0.0]
    if corners:
        low = [min(c[i] for c in corners) for i in range(3)]
        high = [max(c[i] for c in corners) for i in range(3)]
        dimensions = [round(high[i] - low[i], 4) for i in range(3)]
        if max(dimensions) < 0.01 or max(dimensions) > 2000:
            asset('error', 'implausible_size', f'Largest dimension is {max(dimensions)} m. Check the units.')
        if category != 'environment' and (abs(low[2]) > max(dimensions) * 0.6):
            asset('warning', 'far_from_origin', 'The asset sits far above or below the world origin.')

    return {
        'passed': not any(i['severity'] == 'error' for i in issues),
        'category': category,
        'issues': issues,
        'stats': {'meshes': len(meshes), 'triangles': triangles, 'base_triangles': lod0_triangles,
                  'triangle_budget': budget, 'materials': len(materials), 'armatures': len(armatures),
                  'bones': sum(len(a.data.bones) for a in armatures), 'animations': sorted(set(animations)),
                  'dimensions_m': ' x '.join(str(d) for d in dimensions), 'objects': [o.name for o in meshes][:100]},
        'checkedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }

