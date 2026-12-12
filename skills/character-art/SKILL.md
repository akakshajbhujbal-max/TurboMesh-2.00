---
title: Characters, creatures, clothing and armour
description: Anatomy, proportions, deformation-friendly topology, layered clothing, and what makes a character read as a real person.
---
Read `realism` as well: a character is where unrealism shows most, and the realism check applies in
full. Everything below is the anatomy; `realism` has the surface, the eyes, the skin and the hair.

## Proportions
- Adult human: about 7.5 head heights. Heroic: 8. Child: 5 to 6.
- Crotch near half height. Elbows near the waist. Wrists near the crotch. Hands reach mid-thigh. A hand covers the face; a foot is about a forearm long.
- For creatures, choose a real animal as the structural reference and keep joints where the skeleton needs them.

## Building the body
- Model one half with a Mirror modifier.
- Start from cross-section rings lofted along torso and limbs (bmesh), not from separate overlapping primitives. The Skin modifier can produce a base that you then refine.
- Join limbs into one continuous surface at shoulders and hips.
- Give three or more edge loops at elbows, knees, shoulders, hips, wrists, ankles and neck.
- Hands need separate fingers if they are visible. Faces need loops around eyes and mouth if they animate.
- Typical budgets at `standard` quality: main character 30k to 80k triangles, background character
  5k to 20k. At `high` go to 250k–600k and at `ultra` to 800k–2M, and spend the extra on the head,
  hands and clothing folds, not on the torso.
- Build the real anatomy underneath, even where clothing covers it: the ribcage, pelvis, shoulder
  blades, collarbones, knee caps and the big muscle masses. A limb that is a smooth tube reads as a
  mannequin. Secondary forms (deltoid, bicep, calf, forearm taper) are what make a body look alive.
- Nothing on a body is straight or symmetric: the forearm twists, the spine has an S-curve, the feet
  are not parallel, one shoulder sits lower. Add these after mirroring.

## Realistic heads
- Skull first, then features on it. Brow ridge, cheekbones, jaw angle and the chin are the shape of
  a face; eyes, nose and mouth sit on that.
- Eyes: see `realism`. The single biggest fault is an eyeball sitting on the face instead of in a
  socket with lid thickness.
- The nose has a bony bridge and cartilage below it, nostrils with thickness, and a visible
  philtrum to the lip. Lips have a defined edge and a darker line where they meet.
- Ears take as long as a nose and sit between brow and nose-base height.
- Neck: sternocleidomastoid and trapezius, not a cylinder.

## Clothing and armour
- Duplicate the body region, offset along normals, then reshape. Add thickness (Solidify) and rolled or bevelled edges.
- Layer in the order a person would wear it. Delete hidden body faces only after skinning is verified.
- Armour plates are rigid: weight each to one bone.

## Checks
Render front, side, back and three-quarter views with `engine:"cycles"` and `lighting:"studio"` at
`size:768`. Render a close view of the face and of the hands every round. Pose the rig into a deep
bend and a raised arm and look for collapsing joints. Then run the three rounds from `realism` and
answer its four verdict questions about the face specifically, not just the whole figure.
