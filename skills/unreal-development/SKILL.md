---
title: Unreal Engine development through the studio
description: Opening the editor, the player character, importing studio assets, levels, Blueprint gameplay, play testing with controls, packaging and checking the build.
---
## Order of work
1. `unreal_start`, then `unreal_status` with `wait_seconds` until the state is `ready`. The first start compiles shaders and can take many minutes. Do not start it twice.
2. The main level `/Game/Maps/Main` is the game's default map. Keep it unless the plan needs more levels.
3. `unreal_create_player` (first or third person). Play-test it before building on it.
4. `unreal_toolsets` lists what the editor offers. Call `unreal_describe_toolset` before using a toolset; tool names and arguments must match exactly.
5. Import studio assets with `unreal_import_asset` (not by hand). It fixes scale, builds materials from baked textures, adds collision and levels of detail and verifies size.
6. Build the level, then `unreal_screenshot` from several positions and look critically.
7. Add gameplay one feature at a time. Compile, then `unreal_play_test` with steps that use the feature. Fix every new error.
8. Save: call `gamegem_toolset.GameGemTools` `save_all` through `unreal_call`.
9. `unreal_package`, wait with `unreal_package_status`, then `unreal_check_build`.

## The player
`unreal_create_player` makes these, under `/Game/Studio/Player/`:
- `BP_StudioPlayer`: a Character with a camera. Edit it for the game (speeds, flashlight, health). For third person, give its `Mesh` component your character model.
- `BP_StudioGameMode`: set on the open level. Call the tool again after creating another level.
- `BP_Interactable`: parent class for anything the player uses with E (doors, keys, switches). Make a child Blueprint, set its `Mesh`, and override the `Interact` event (`add_event` with the name `Interact`). The player's trace reaches about 3 m from eye height, so the object needs collision.
- `Input/IA_Move`, `IA_Look`, `IA_Jump`, `IA_Sprint`, `IA_Interact` and `IMC_Player`. New actions go into `IMC_Player`.

## Play testing
`unreal_play_test` with `steps` presses the controls in the running game, for example
`[{"input": "move", "y": 1, "seconds": 2}, {"input": "interact", "seconds": 0.2}, {"seconds": 1}]`.
- The reply gives the player's position and view before and after each step. Check the numbers: walking into a wall must stop, a door must move.
- `watch` takes actor labels and reports their position, rotation and visibility after each step.
- `place` puts the player at a position and aim, to test one thing without walking there. Finish with at least one run that walks the real route.
- `look` turns by an amount per frame, so use `place` when you need an exact direction.

## Useful toolsets
- `editor_toolset.toolsets.scene.SceneTools`: find, add and remove actors, load levels.
- `editor_toolset.toolsets.actor.ActorTools`: transforms and components.
- `editor_toolset.toolsets.object.ObjectTools`: read and set properties.
- `editor_toolset.toolsets.blueprint.BlueprintTools`: create Blueprints and edit graphs. Read `get_graph_dsl_docs` first; use `write_graph_dsl`, then `compile_blueprint`. Input action events have exec pins named `Triggered`, `Started` and `Completed`: wire them with `create_node` and `connect_pins`.
- `editor_toolset.toolsets.material.MaterialTools` and `material_instance`: materials.
- `editor_toolset.toolsets.programmatic.ProgrammaticToolset`: batch many calls in one restricted script.
- `EditorToolset.LogsToolset`: read the output log.
- `UMGToolSet`, `NiagaraToolsets`, `animation_toolset`, `state_tree_toolset`, AI toolsets: interface, effects, animation and AI.

## Conventions
- Units are centimetres. Z is up. Object references are `{"refPath": "..."}`; actor references come from the tool results.
- Content lives under `/Game/`: `Maps`, `Blueprints`, `Studio` (imports and the player), `UI`.
- Runtime gameplay must be Blueprints. No C++ compiler is available, and editor Python never ships in the game.

## Honesty
A play test only proves what its steps did. Say plainly which movements, interactions and objectives you exercised, with the positions you saw, and which you did not.
