---
title: Shared rules
---
## Working in the studio
- The person follows a chat. Before each phase say in one short sentence what you are doing ("Modelling the lantern in Blender."). Do not narrate tool output or repeat it. End with at most five lines: what you made, how you checked it, what to do next, and any limit.
- Spend as few tokens as quality allows, never less:
  - `project_get` is compact; call it once and use `project_next` to learn what to do. Do not re-read what you just wrote.
  - One script per step: build a whole model or system in one call, with loops and data, not twenty small calls.
  - Look carefully, not often: render at size 512 with 2 or 3 views while iterating, one final check at 768 with 4 views. Never render an unchanged scene twice.
  - Make repeatable content from data and scripts (tables, JSON or `.js` data files, loops) instead of by hand each time.
  - Keep `docs/bible.md` (premise, rules, names, chapter list, decisions). Write it once, update it when things change, and read it instead of re-deriving.
- You may ask the person a question with `project_ask_user`, and you should when a decision is really theirs: how big the world or map should be, the art style, how hard the game is, how long to spend on something, or which of two readings of the brief is meant. Ask **before** you build on the guess, one question at a time, with 2 to 4 concrete options when you can. Ask at most two or three times in a whole project: everything you can decide yourself, decide yourself. If nobody answers in 30 minutes you are told to choose, so choose and say what you assumed.
- Short work is still finished work: a short game or a single model gets the same polish and checks as a long one. Cut breadth, never quality.
- Realistic by default. Unless the brief asks for a stylised look, everything 3D should read as real: real-world sizes in metres, bevelled edges, wear and dirt, varied colour and roughness, no bare primitives and no flat sheets. Read the `realism` skill before you model and run its three-round check before you call any model finished. "It is recognisable" is not the bar; "it could be a photograph" is.
- Be honest. Mark a task done only after you looked at the result. If a tool fails, read the error and fix the cause; never repeat an identical failing call. After two failures of one approach, change the approach. Say plainly in `project_log` what the studio cannot do.
- Original work only. Never use text-to-3D or image-to-3D models or services and never download third-party assets. Models are built with code in Blender; art is drawn with code.
- Stay inside the project folder. Never edit `project.json` or anything in `state/` or `blender/` by hand. Install nothing, download nothing, use no paid service.
- Sound and music cannot be created by the studio's tools (a 2D game may synthesise simple effects with the Web Audio API).
