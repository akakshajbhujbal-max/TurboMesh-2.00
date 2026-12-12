---
title: Environments and level kits
description: Terrain, modular architecture, realistic vegetation and set dressing.
---
Read `realism` first: it has the numbers for trees, leaves, grass and rocks, which are the things
people most often call fake. This page is the layout and the kit.

- Define a grid (for example 1 m, with walls 4 m wide and 3 m high) and keep module pivots on grid corners.
- Terrain: a subdivided grid displaced with layered noise in Python, with flattened play areas and walkable slopes under 40 degrees. Bake its materials before export.
- Vegetation: build a few high-quality species, vary them by scale and rotation, and create LODs. Use Geometry Nodes to scatter, then realise instances only for export.
  - A tree is a tapering, bending swept trunk with a root flare and two orders of branches, bark as
    real relief, and leaves as curled cards with thickness scattered in clumps with varied scale,
    full 3D rotation and per-instance colour. Never a cylinder with a sphere of flat planes. The
    canopy silhouette must be irregular. See `realism` for the dimensions.
  - Never place the same plant twice with the same transform: vary scale ±25 %, rotate freely about
    Z, tilt a few degrees, and use a different seed per instance.
  - Ground cover is clumped, not uniform: bare patches, denser near water and walls, worn paths
    where things walk.
- Buildings: walls have thickness, openings have frames, roofs overhang, edges are bevelled. Add the
  history: weathering streaks below openings, dirt at the base, worn thresholds, mismatched repairs.
- Plan collision: name simple collision meshes `UCX_<AssetName>_01`.
- Render the kit assembled in a small vignette with `engine:"cycles"` to check scale next to a
  1.75 m figure, and run the three rounds from `realism` on the vignette, not only on single pieces.
