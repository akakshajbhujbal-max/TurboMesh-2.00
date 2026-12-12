---
title: Making models look real
description: Why models read as fake, the measurable rules that fix it, and the three-round realism check every model must pass before it is called finished.
---
Read this before you model anything that should look real, and again before you judge a render.
A model is "finished" only after the **three-round realism check** at the bottom of this page.

## Why a model reads as fake
Almost every unconvincing model fails on the same short list. Go through it by name.

1. **Perfect geometry.** Nothing real is a clean primitive. Straight lines sag, corners are rounded,
   surfaces are never flat, nothing is perfectly symmetric. A box with sharp 90° corners reads as a
   render of a box, not as a crate.
2. **No wear history.** Real objects have been used: chipped edges, dents where they were dropped,
   scratches where things slid, dirt in the crevices, polish where hands touch. An object with no
   history looks like a toy.
3. **Flat, saturated colour.** One flat albedo kills realism faster than low polygon count. Real
   surfaces vary in colour over centimetres and over metres, and real colours are less saturated
   than they look in your head.
4. **Wrong roughness.** Uniform roughness looks like plastic. Roughness varies: worn spots are
   smoother, dirty spots rougher.
5. **Missing secondary and tertiary forms.** Only the big shape was made. Reality has three scales:
   the silhouette (metres), secondary forms (centimetres: panels, folds, bark plates, muscle
   masses), and tertiary detail (millimetres: grain, pores, stitches, scratches).
6. **No thickness.** Single-sided sheets for leaves, cloth, metal plate and glass. Every real
   surface has an edge you can see.
7. **Wrong scale.** Detail sized for the wrong object (bricks that would be 40 cm, planks 20 cm
   thick). Always model in metres against a known reference.
8. **No bevels.** A hard edge with no bevel catches no light, so the form disappears. Every
   manufactured edge gets 0.5–3 mm; every worn or cast edge gets more.

## The rules, with numbers
### Scale and proportion
- Model in metres, real sizes. A door 2.0 × 0.9 m. A step 0.17 m rise, 0.28 m tread. A brick
  0.215 × 0.102 × 0.065 m. A plank 0.02–0.04 m thick. A chair seat 0.45 m high. A person 1.75 m.
- Put a 1.75 m reference box in the scene while you work on anything environmental, and render with
  it in the frame at least once.

### Edges and surface
- Bevel every hard edge: machined 0.3–1 mm, wood 1–3 mm, cast or worn stone 5–20 mm. Use 2–3 bevel
  segments so the highlight is a band, not a line.
- Add relief as geometry, not just as a texture: `blender_enhance` with `displace_strength`, or
  `br.displace` / `br.displace_fn`. Two octaves at different scales beat one.
- Break symmetry on purpose: rotate, offset or scale repeated parts by 1–5 %, and give each one a
  different random seed. Never instance an object twenty times with the same transform.

### Materials (values, not guesses)
- Metal: `metallic` 1.0, `roughness` 0.15 (polished) to 0.55 (cast, worn). Base colour is the metal's
  own tint, never grey-with-white-highlight. Painted metal is `metallic` 0.0 with a metal edge where
  the paint wore off.
- Non-metal: `metallic` 0.0 always. Roughness: glass 0.0–0.05, glazed ceramic 0.1, polished wood
  0.25, raw wood 0.6–0.8, dry stone 0.7–0.9, cloth 0.85–0.95, skin 0.45–0.6.
- Keep base colours out of the extremes: albedo between 0.03 and 0.85, never pure black or pure
  white. Snow is 0.8, fresh asphalt 0.05, white paint 0.75.
- Vary the surface: with `br.pbr` use a `kind` that matches the material and a non-zero `bump`, then
  add a second variation (dirt in the crevices, lighter on the raised parts) before baking.

### Lighting when you judge
- Judge with `engine: "cycles"` and `lighting: "studio"` for the final look; `eevee` is for fast
  iteration only. A model that looks right in workbench shading can look plastic in cycles.
- Render at `size: 768` or larger for the final judgement. Faults hide at 512.

## Procedural masks and colour: where baked models go wrong
These are the faults a real run produced, and they are the ones to watch for every time.
- **Mask edges.** A mask made by thresholding noise gives stair-stepped, blocky patch edges that
  read as camouflage paint. Soften every mask: blend over a band rather than cutting at one value,
  and add a second, finer noise to the threshold so the edge is ragged at two scales. Moss, rust,
  dirt and paint wear all need this.
- **Saturation.** Natural colour is far less saturated than it feels. Moss and lichen are dark olive
  or grey-green (roughly 0.10–0.20 red, 0.18–0.28 green, 0.08–0.14 blue), never lime. Leaves are
  yellower and duller than you expect, rust is brown-orange not orange, and dry earth is grey-brown.
  If a colour looks "nice", it is probably too saturated.
- **Where a mask sits.** Growth is not random: moss on the shaded and ground side, dirt in the
  crevices and at the base, wear on the edges and high points, water streaks running downwards.
  Drive the mask with position and normal (`br.displace_fn`-style logic), not noise alone.
- **Structure, not noise.** A surface that should have a pattern needs that pattern modelled or
  drawn, not generic noise: growth rings and radial cracks on a cut log, plank lines and nail heads
  on a crate, courses on brickwork, weave on cloth. Wavy noise where rings belong is an immediate
  tell.
- **Check the bake, not only the scene.** Procedural materials look better before baking. Always
  render once more *after* `blender_bake_textures`, because that is what will be exported.

## Trees, plants and rocks
These are the models people most often call fake, and the fixes are specific.
- **Trees**: build the trunk with `br.sweep` along a path that bends and tapers (never a cylinder),
  with 5–8 primary branches that each taper to about 20 % of the parent's radius, then secondary
  branches off those. Bark is relief on the trunk (`displace_strength` with a vertical-stretched
  noise), not a flat texture. Add a root flare: the trunk widens in the last 0.3 m into 4–6 roots
  that meet the ground. A 10 m tree has a trunk 0.3–0.45 m across at chest height.
- **Leaves**: never one flat plane each. Build a small leaf cluster card with thickness and a slight
  curl, then scatter hundreds with varied scale (±25 %), rotation (full 360° around all axes) and a
  colour variation per instance. Leaf mass follows the branch, is denser at the outside of the
  canopy, and the canopy silhouette is irregular, never a sphere.
- **Grass and small plants**: blades taper and bend, in clumps of 5–15 with varied height; a lawn is
  never uniform.
- **Stumps and cut logs**: the cut face has growth rings and radial checking cracks, is darker and
  greyer than fresh timber, and is never flat. Roots arch clearly out of the trunk and back into the
  ground with gaps under them, rather than slumping into a smooth skirt.
- **Rocks**: start from a subdivided shape, displace with at least two noise octaves (large flat
  faces plus fine grain), then flatten the bottom. Real rocks have a few large planar faces and
  sharp ridges between them, not a uniformly lumpy surface.

## Characters
- Anatomy first: read `character-art` for proportions and topology, then come back here.
- Skin is not one colour: three zones at the very least (redder cheeks, nose, ears and knuckles;
  yellower forehead and chin; bluer jaw, temples and under the eyes). Roughness 0.45–0.6, higher on
  the forehead and nose.
- Eyes sell a face more than anything else. The eyeball is a sphere about 0.024 m across, set **in**
  the socket, not on the face. Model a separate clear cornea bulge, an iris recessed behind it, and
  a dark pupil. Give the eye a wet line where the lid meets it, and visible lid thickness.
- Faces need asymmetry: no real face is mirrored. After mirroring, nudge one eye, one brow and the
  mouth corners by a few millimetres.
- Hair is never a smooth helmet. Build it from 20–60 shaped cards or tapered tubes that follow the
  skull, in clumps, with a defined hairline and some strands out of place. Eyebrows and lashes are
  separate geometry.
- Clothing has thickness, seams, and folds that follow gravity and the body underneath; it bunches
  at the elbow, knee and waist and hangs away from the body elsewhere.
- Hands and the face carry the realism: give them more polygons than anything else, and render a
  close-up of each.

## The three-round realism check
A model is not finished until you have done this. Do not skip rounds, and do not mark the task done
without it.

**Round 1 — form.** `blender_render_views` with `views: ["front", "side", "three_quarter"]`,
`size: 768`, `engine: "cycles"`, `lighting: "studio"`. Write down, as a list, every fault you can
see: proportion, silhouette, scale, floating or intersecting parts, faceting. Fix all of them.

**Round 2 — surface.** Render again, plus one `close_up` on the most important area (the face, a
handle, the bark). List every fault: flat colour, uniform roughness, missing bevels, missing wear,
repeated detail, symmetry. Fix all of them.

**Round 3 — verdict.** Render once more, after baking, including the exported result. Then answer
these four questions in your `project_review_asset` note, honestly:
1. Could this be a photograph of a real object? If not, what gives it away?
2. Is the scale right next to a 1.75 m figure?
3. Does it have a history (wear, dirt, damage) that fits where it lives?
4. Is anything still a bare primitive or a flat sheet?

If any answer is bad, fix it and run round 3 again. Only when round 3 comes back clean do you record
`approved` and mark the task done. If after three full rounds something still looks wrong and you
cannot fix it, say exactly what in `project_log` and in the review note — never call it realistic
when it is not.
