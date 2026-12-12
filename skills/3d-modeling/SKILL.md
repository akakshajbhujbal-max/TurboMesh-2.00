---
title: Professional 3D modelling for games
description: Workflow, topology, materials, UVs, baking, LODs and the quality gates every model must pass.
---
> For dense, finely detailed models read the `high-detail-modeling` skill as well. It covers building a clean cage, `blender_enhance` (bevel, subdivision, relief) and the project's quality targets. Anything that looks low-poly or faceted is not finished.

## Units and conventions
- Metric scene, 1 unit = 1 metre. A person is about 1.75 to 1.85 m tall.
- Z is up. The front of an asset faces -Y.
- Origin at the base centre, where the asset touches the ground (grips for hand-held items).
- Apply rotation and scale before export.
- Names: `SM_Crate`, `SK_Knight`, `M_Iron`, `T_Iron_BaseColor`. One collection per asset.

## Stages
1. **Plan.** Write down real dimensions, silhouette, main forms, materials, triangle budget and how the player sees it. Look at every reference with `project_read_file`.
2. **Blockout.** Establish proportion and silhouette with simple forms. Render front, side and top. Fix proportions now; detail will not hide them.
3. **Form.** Replace every primitive with modelled geometry: bmesh construction, extrusions, loop cuts, bevels, subdivision, mirror, array, curves, booleans followed by cleanup, Geometry Nodes for repetition.
4. **Detail.** Add the parts that make it believable: edge wear shapes, seams, rivets, straps, thickness on every shell, bevelled hard edges that catch light.
5. **Topology.** Quads where the surface deforms or subdivides. Loops follow joints and features. No internal faces, duplicate vertices or zero-area faces. Retopologise sculpted or boolean-heavy meshes (voxel remesh then QuadriFlow, or manual).
6. **UVs.** Unwrap with sensible seams (`blender_uv_unwrap` for a first pass). Keep texel density even.
7. **Materials.** Principled BSDF only for anything exported. Build procedural looks freely, then bake them (`blender_bake_textures`), because procedural nodes do not survive export.
8. **LODs.** `blender_generate_lods` for anything seen at distance. Check the silhouette of each level.
9. **Review.** `blender_render_views` from at least four angles. Ask: Is the silhouette readable? Are proportions right? Does anything float or intersect? Do materials read as what they are? List the faults, fix them, render again.
10. **Gate.** `blender_validate_asset`, fix every error, understand every warning, then `blender_export_asset`.

## Working through Blender Python
- Build in small steps and inspect after each one. Keep scripts repeatable: remove the object you are about to recreate.
- Prefer `bmesh` and `bpy.data` over operators that depend on selection or an open viewport. The worker has no window.
- Sculpt brush strokes need a viewport and are not available. Shape surfaces with proportional vertex displacement, multiresolution plus Python displacement, smoothing and remeshing.
- Helpers are available as `br`: `br.collection`, `br.material`, `br.assign`, `br.cube`, `br.cylinder`, `br.smooth`, `br.camera`, `br.look_at`.
- Assign `result = ...` to return data. Take a checkpoint before destructive changes.

## Visual quality is not technical quality
A model that looks good can still be unusable (no UVs, broken normals, unbaked materials, unweighted vertices). A model that validates can still look poor. It is finished only when both are acceptable.

