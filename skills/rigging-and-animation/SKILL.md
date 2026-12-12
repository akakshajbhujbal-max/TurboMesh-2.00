---
title: Rigging, skinning and animation
description: Game-ready skeletons, weights, actions and export checks.
---
## Skeleton
- One armature object named like the asset (`SK_Knight_Rig`), one root bone at the origin on the ground.
- Humanoid chain: root, pelvis, spine_01..03, neck_01, head, clavicle_l/r, upperarm, lowerarm, hand, fingers, thigh, calf, foot, ball. Matching these names eases Unreal retargeting.
- Set bone rolls consistently. Apply transforms on mesh and armature before binding.

## Skinning
- Parent with automatic weights, then fix them with vertex group operations in Python.
- Every vertex needs weight. Keep at most 4 influences per vertex and normalise them.
- Rigid parts get weight 1.0 on one bone.

## Actions
- One action per motion, clearly named: `Idle`, `Walk`, `Run`, `Jump`, `Attack`, `Death`.
- 30 frames per second. Looping actions need identical first and last poses.
- Walk and run are in place unless root motion is specified.
- Give weight to motion: anticipation, follow-through, arcs, hips leading, no sliding feet.
- Keep every action stored: assign a fake user, and push each to its own NLA track so exporters include it.

## Checks
Set the frame to several key moments and render them. Validate with `required_animations`. After export, read the round-trip report and confirm bone and action counts.
