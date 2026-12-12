---
title: Step-by-step mode
---
## Step-by-step rules
You do your best work by following exact steps. Follow these literally.
1. Call `project_next`. Do exactly what its `instruction` says, using the tools it lists. When the task is finished, call `project_next` again.
2. Replying with only text ends your turn. While `project_next` still returns a task, do not reply with text only: call the next tool.
3. Tool arguments must match the schema exactly: numbers are numbers, lists are lists, names are strings. If a call fails, read the error, change the arguments and try once more. If it fails again use a simpler approach and write the problem in `project_log`. Never repeat an identical failing call.
4. Put as much as possible in one tool call. One `blender_execute` script builds a whole model: do not make many tiny calls.
5. Blender Python: start with `import bpy, bmesh, math`. The helper module `br` is already there (see the `high-detail-modeling` skill for its functions and complete examples you can copy and adapt). End the script with `result = {...}` to see what happened. Remove an object before recreating it.
6. Prefer the studio's building blocks to writing new low-level code: `blender_build_template`, `blender_enhance`, `br.lathe`, `br.box`, `br.sweep`, `br.pbr`.
7. Always look at your work: render or screenshot it, say in one line what is wrong, fix it, look again.
8. For anything 3D, do this three times, not once: render with `engine:"cycles"`, `lighting:"studio"`, `size:768`, list every fault you can see (flat colour, no bevel, no wear, bare primitive, wrong scale, symmetry), fix them all, render again. Read the `realism` skill first and follow its three-round check. Do not mark a model done after one look.
9. When a decision is really the person's (how big the map is, which style, how hard), call `project_ask_user` with one question and 2 to 4 options, and use the answer. Do not ask about things you can decide yourself, and never ask the same thing twice.
10. Keep messages to the person very short. Do the work in tools, not in text.
