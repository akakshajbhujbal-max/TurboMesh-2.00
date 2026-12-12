---
title: Making long games with few tokens
description: How to plan, structure and build long games (hours of play) efficiently, and keep short games cheap, without losing quality.
---
## Principle
Long games are built from **systems** (written once, to full quality) and **data** (many small tables that the systems read), not from hand-built pieces. Tokens go into the systems and the data schema, then into generating data by script.

## Before building
1. Write `docs/bible.md`: premise, tone, rules, naming, the player's verbs, the chapter list with one line each, and the content schema. Keep it under about 150 lines. You will re-read it in fresh conversations instead of re-deriving it.
2. Write the plan with a `milestone` on every task (the chapter). Plan fully only the systems and the first two chapters; add each later chapter's tasks when you reach it. This keeps the plan small and the context cheap.
3. Define the content schema: quests, dialogue, enemies, items, rooms or levels as rows in tables (JSON, `.js` data files, Unreal DataTables or Blueprint data assets).

## Build order
1. Core loop and player to full quality (play-test it).
2. Systems: dialogue, quests or objectives, inventory or upgrades, save and load, enemy and pickup templates, level loading.
3. Chapter 1 and 2 completely, with art, to the final quality bar. They set the style for everything after.
4. Each further chapter: add its data, only the new art it needs, one new idea (mechanic, enemy, puzzle, setting), play-test, mark done.
5. Polish pass: UI, feedback, balance, a finale, credits.

## Keeping cost down
- One script generates many things: loops over a table to build rooms, props, enemies. Never write twenty near-identical scripts.
- Reuse assets with variation (materials, scale, `blender_build_template` seeds) before modelling something new.
- Do not re-read files or the whole plan: `project_next` and `project_get` are compact; `project_get {task}` reads one task in full.
- Each task's note is the memory of that task: write what exists, where, and how to use it, so the next conversation does not rediscover it.
- Fresh conversations start from the digest and `docs/bible.md`. Keep both current.

## Short games
Skip the bible beyond a few lines and the schema. One slice, finished and polished. Fewer tasks, same quality checks.
