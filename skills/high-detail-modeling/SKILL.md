---
title: High-detail, game-ready modelling
description: How to make very dense, smooth, finely detailed models with code: cage, subdivide, relief, bake. Includes copyable examples and the helper functions.
---
## The method
Dense models are made by building a clean, light **cage** with support loops, then adding density as real geometry, then relief, then baked textures. Never sculpt by hand-placing millions of vertices.
1. **Cage**: quads, support loops near every edge that must stay crisp, a few hundred to a few thousand faces. Use `br.lathe` for turned shapes, `br.box` for slabs, `br.sweep` for tubes and handles, `br.ring_loft` for tapered forms (blades, trunks), `br.extrude_profile` for outlines.
2. **Unwrap the cage** (`blender_uv_unwrap`). UVs survive subdivision, so unwrapping the light cage is fast and clean.
3. **Densify** with `blender_enhance` (or `br.subdivide`): bevel hard edges so they catch light, then Catmull-Clark subdivision. Each level makes four times the faces.
4. **Relief**: `displace_strength` in `blender_enhance` (or `br.displace`, `br.displace_fn`) adds stone, bark, hammered metal, grain, flutes and grooves as real surface.
5. **Bake**: `blender_bake_textures` turns procedural materials into PBR maps (procedural nodes do not export). Size from the project's quality: 1024, 2048 or 4096.
6. **Check and export**: `blender_validate_asset`, then `blender_export_asset`.

## Targets (triangles of the base mesh)
- standard: props 5k to 30k, characters up to 100k
- high: props 60k to 250k, characters 250k to 600k
- ultra: hero props 300k to 1.2M, characters 800k to 2M
Over the target is only a warning, but keep it sensible for what the asset is.

## Helpers (all available as `br.`)
- `br.cage(name, materials)` returns an empty mesh object; fill it with a `bmesh`, then `bm.to_mesh(obj.data); bm.free()`.
- `br.lathe(bm, profile, segments=48, material_index=0, offset=(0,0,0))` revolves `[(radius, height), ...]` around Z. Radius 0 closes the shape. Repeat a point to close a ring section.
- `br.box(bm, size, center, material_index, rotation_z=0, tilt=0, orbit=0)`, `br.torus(bm, major, minor, center)`
- `br.sweep(bm, path_points, radius_or_function, sides=12, material_index=0)`
- `br.ring_loft(bm, rings, material_index=0)` (rings are equal-length lists of 3D points) and `br.extrude_profile(bm, outline, depth, center, plane='XZ')`
- `br.subdivide(obj, levels=2, bevel=0.004, bevel_segments=2)`; `br.displace(obj, strength, scale, octaves, seed, per_material={index: factor}, ridged=False)`; `br.displace_fn(obj, fn(co, normal)->metres, per_material={index})`
- `br.finish_smooth(obj, angle=45)`; `br.triangles(obj)` real count; `br.apply_modifiers(obj)`
- `br.pbr(name, kind, color, seed, scale, roughness, metallic, bump, vertical=False)`: kinds `stone wood metal ceramic marble leather cloth spots plain`. Assign with `obj.data.materials.append(m)`.

## Example 1: a turned vase, dense and textured
```python
import bpy, bmesh, math
for n in ('Vase',):
    old = bpy.data.objects.get(n)
    if old: bpy.data.objects.remove(old, do_unlink=True)
glaze = br.pbr('M_Vase', 'ceramic', (0.1, 0.25, 0.6, 1), roughness=0.2, bump=0.05)
gold = br.pbr('M_VaseGold', 'metal', (0.8, 0.62, 0.25, 1), roughness=0.35)
obj = br.cage('Vase', [glaze, gold])
bm = bmesh.new()
profile = [(0,0),(.12,0),(.14,.01),(.2,.1),(.25,.25),(.22,.4),(.12,.52),(.1,.58),(.14,.64),(.15,.66),(.12,.66),(.08,.6),(0,.58)]
br.lathe(bm, profile, segments=48)
br.torus(bm, major=0.248, minor=0.01, center=(0, 0, 0.25), material_index=1)
bm.to_mesh(obj.data); bm.free()
result = br.triangles(obj)   # then: blender_uv_unwrap, then blender_enhance
```
## Example 2: a plank with grain and bevelled edges
```python
import bpy, bmesh
m = br.pbr('M_Plank', 'wood', (0.5, 0.34, 0.18, 1), roughness=0.7, bump=0.5)
obj = br.cage('Plank', [m])
bm = bmesh.new()
br.box(bm, (1.2, 0.2, 0.03), (0, 0, 0.015))
bm.to_mesh(obj.data); bm.free()
# then blender_uv_unwrap('Plank'); blender_enhance('Plank', subdivisions=3, bevel_width=0.003, displace_strength=0.0008, displace_scale=30)
```
## Faults and fixes
- Faceted or lumpy surface: too few subdivisions or relief too large for the density. Add a level or lower `displace_strength`.
- Shape shrinks or goes soft after subdividing: add support loops (repeated profile points) near edges, or a bevel of 2 to 6 mm.
- Parts floating or intersecting wrongly: check dimensions with `blender_inspect` and fix positions, not the render angle.
- Baking black or stretched: unwrap first; every material needs a Principled BSDF.
- Too many triangles for the viewer: stay under about 1.5M for one asset; use `blender_generate_lods` for distance.
- Never `blender_enhance` after rigging.
