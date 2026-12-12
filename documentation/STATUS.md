# Status

Last updated 2026-12-05 (first section), 2026-12-02 and 2026-11-28 (the rest). "Verified" means it ran on the development machine.

## Update 2026-12-05: realism, asking the user, agent and model picking

Built and tested with `npm run check` (typecheck, 141 tests, build) and the application smoke test,
which passed every check and closed cleanly:

- **Realism**: a new `realism` skill (why models read as fake, measured rules for scale, bevels,
  wear, PBR values, and specific recipes for trees, leaves, grass, rocks, skin, eyes and hair) plus a
  mandatory **three-round realism check**: render in Cycles with studio lighting at 768, list every
  fault, fix, render again, at least three times, then answer four verdict questions in
  `project_review_asset`. `project_next` now demands those rounds for 3D modelling, environment and
  animation tasks and lists `realism` among the skills to read. `common.md`, `builder.md`,
  `modeler.md`, `guided.md`, `character-art` and `environment-art` were updated to match.
- **The agent can ask the person a question**: new `project_ask_user` tool. The question appears in
  the chat as a highlighted card with the agent's suggested options and a free-text box; the agent's
  tool call waits for the answer. After 30 minutes with no answer the agent is told to decide for
  itself and say what it assumed, so a run never hangs. The tool is hidden from callers with no chat
  (outside clients), and questions are released when their run ends.
- **Fixed, reported by the owner: "does not let me select Claude Code in the main app"** (two
  faults, both only in the real application, which is why the first round of work missed them):
  the preload's own list of allowed channels is written separately from `shared/ipc.ts` and had not
  been extended, so `agents:select` and `questions:*` were refused with "Unknown channel" — the
  development mock replaces the bridge entirely, so it worked there. `tests/ipc-channels.test.ts`
  now compares the two lists. And the agent dropdown took its options from the search of this
  computer for installed programs: that search takes a moment and can fail, so until it arrived the
  dropdown was **empty and no agent could be chosen**. Every agent is now listed from
  `AGENT_NAMES` at once, and what was found only adds "(not found)" beside the name. The smoke test
  counts the options in the real window and picks an agent and a model through the real bridge.
- **Agent and model picking**: the agent dropdown in the home composer and the chat now *saves* the
  choice (`agents:select`), so the sidebar, the status row and the Assets tab can no longer show a
  different agent from the one that runs. Beside it, a model dropdown offers known models for that
  agent, any model list fetched from the service, and "Type a model name…". The chosen model is
  passed per run, recorded on the run, shown under the composer, and marked in the chat whenever it
  changes.

**First real agent run, 2026-12-05** (`GAMEGEM_LIVE=1 npx vitest run tests/live.test.ts -t realism`,
Claude Code 2.1.334 on a Pro plan, project `live-test-stump`, 3 min 54 s, $0.45 reported):

- The agent **asked a question on its own**: "How tall should the stump be?" with three options and
  a reason, waited for the answer, and built to the answer (0.4 m). The ask-and-wait path works
  end to end with a real agent.
- It read the `realism` skill, then `high-detail-modeling`, and ran **six render rounds, all in
  Cycles with studio lighting at 768**, including two close-ups, with real fixes between them
  (displacement retuned twice, the moss mask rebuilt after it came out as speckles).
- It exported FBX and GLB, 169k triangles, 2048 bake, validation and the re-import check passed.
- It recorded **`changes_requested`, not `approved`**, with a specific verdict: saturated lime moss
  with stair-stepped patch edges, a pale uniform cut top with wavy noise instead of growth rings,
  roots too low and blobby, missing rot and soil. The render agrees with that verdict. Honest
  self-assessment worked; the model is better than a primitive but is not photoreal after one pass.
- Those observed faults were fed back into the `realism` skill (mask edges, saturation, where masks
  sit, structure instead of noise, re-render after baking, stumps and cut logs).

Not verified, and limits:

- **One pass of one simple object is all that has been run.** No character, no tree with foliage, and
  no run that iterated to an `approved` verdict. Nothing in the studio can measure whether a render
  looks real, so a weak or hurried model can still claim a poor model is finished;
  `blender_validate_asset` checks technical faults only.
- The live test asserts that the rounds happened and a verdict with reasons was recorded, not that
  the verdict was `approved`: demanding approval would reward an agent for claiming realism it had
  not reached. The corrected assertions have not been re-run against a live agent.
- The model lists in `shared/models.ts` are suggestions typed by hand. "Load from the service" needs
  a saved API key or base URL; with a subscription sign-in only, the list cannot be fetched and the
  names must be picked or typed.

## Summary

The studio's tools work from a Blender model to a packaged Windows game that launches. No AI agent
has done that work yet, and the studio cannot yet prove that a game can be played to its end.

| Phase | State |
|---|---|
| 1. App, interface, projects, agents, tool server | Built. A working agent session is blocked: Claude Code is not signed in |
| 2. Blender integration | Built and verified on Blender 5.2.0 |
| 3. Unreal Engine | Built and verified on Unreal Engine 5.8.4 |
| 4. Audio | Not started |
| 5. Director scheduler | Partly: shared plan with dependencies exists; runs are started by hand |
| 6. Play testing, correction loop, packaging | Packaging and launch check built. No input-driving play tests, no automatic correction loop |
| 7. End-to-end demonstration | Not started |

## Update 2026-12-02: chat interface, project kinds, dense models, 2D, other agents

Built and tested on the development machine (`npm run check`, the Blender tests, and the application smoke
test `node tests/smoke/app-smoke.mjs`):

- **New interface**: home with a composer, sidebar of projects, a chat per project that folds tool calls into
  expandable "steps", plan panel, library with download, dark and light themes. Looked at in a browser with
  sample data and exercised in the real application by the smoke test.
- **Four project kinds** (3D game, 2D game, 3D model, 2D art). Model and 2D projects never need Unreal.
- **Dense models**: `blender_enhance` (bevel, subdivision, relief), a toolkit of lathe, sweep, loft and material
  helpers, quality tiers with triangle budgets. Nine built-in recipes build models of 13k to 40k (Standard),
  about 60k to 260k (High) and up to about 800k (Ultra) triangles, bake PBR textures and pass validation and the
  re-import check, with no agent. A 193k-triangle barrel went through build, bake, export and viewer in the app.
- **No-agent models from a sentence or a picture** (not only recipes): the sentence is read into a recipe with settings, shown before building (tested on eight sentences); a picture becomes a model by inflate, revolve or relief using classic geometry (silhouette, distance field, lathe, heightmap). Tested with generated pictures through Blender, validation and export. It is not AI: it cannot infer unseen sides, handles on turned objects are lost, and photos with busy backgrounds give poor silhouettes. Multi-view carving and any pretrained image-to-3D are not built; the owner's brief forbids pretrained 3D generation.
- **Download, recreate, new variation**, and previous versions kept in `exports/<name>/history/`.
- **Attach your own 3D models** (`.glb`, `.gltf`, `.fbx`, `.obj`, `.stl`, `.ply`, `.blend`): `blender_import_model`
  imports them (tested with a real GLB through Blender), the agent's prompt and next step mention them, and 2D
  games can copy attached images and sounds with `web_import_reference`.
- **2D games and art**: files written with `web_write_file`, static checks, a sandboxed in-app frame, a hidden
  browser that runs the game, presses keys and returns a picture and console output, SVG art saved as assets.
- **Long games with fewer tokens**: length tiers, compact `project_get`, `project_next`, a digest for fresh
  conversations, a fresh conversation every 4 passes, shared token-saving rules. The compact `project_get` is
  measured to be under half the size of the full one for an 80-task plan. **Real token savings have not been
  measured**, because no agent was run.
- **Other agents**: step by step instructions, worked Blender examples and `project_next` for Codex, Hermes and
  custom models, chosen automatically or in Settings.

Not verified, and limits:

- **No real agent has run any of this.** Claude Code, Codex and Hermes were not used; Codex and Hermes are not
  installed here. The step by step mode is designed to help weaker models but has not been shown to. Tool
  images (renders, screenshots) may not reach every agent; the text results still describe what happened.
- Whether agents make long games or better models than before is unknown until one runs. The tools, prompts and
  budgets are tested; the agents' behaviour is not.
- Recipes cover nine shapes. Characters, creatures and trees are not recipes: an agent must model them.
- No high-to-low-poly baking; no sculpting; no audio.
- The 2D preview browser is hidden and offscreen; pictures were checked in the smoke test only.
- Dark and light themes were checked on a few screens in a browser, not every screen.

## Verified

- Type check, production build and automated tests (`npm test`).
- Blender through the agent tools: scripted modelling, validation blocking bad exports, UVs, texture
  baking, LODs, renders, FBX/GLB export with re-import check, skeleton and animation, checkpoints.
- Unreal through the agent tools (`tests/unreal.test.ts`): editor start and connection; static and
  skeletal import at the right size with baked material, collision, skeleton and animation; actors
  placed; a Blueprint created; screenshots; play-in-editor without errors; Windows package built
  without Visual Studio; packaged game starts and loads its level.
- The same connect, package, launch check and close, by clicking in the real application with a
  visible editor (`GAMEGEM_SMOKE_UNREAL=1`).
- Outside AI connection: real Claude Code 2.1.330 connected with the copied command (in a temporary
  settings folder); the stdio bridge for Claude Desktop worked under the app's own runtime with a
  test client.
- In-app play, in the real application: the current project's game window was owned by the studio
  window, matched the play area to within a pixel, followed the window when moved, hid on other
  screens, returned, and closed on Stop. These are readings of window positions from Windows.
- The player also starts and stops the packaged game (`tests/unreal.test.ts`).
- Custom model: in the real application, with a stand-in model server on this computer, base URL,
  model and key were saved (the key encrypted by Windows), models listed, and a run called a studio
  tool and finished. Both API formats, images, retries, errors, stop and resume are tested.
- Internet sign-in: the official MCP library's OAuth client completed registration, approval, PKCE
  and tool calls against the gateway on this computer. Real Claude Code 2.1.330 reported that
  authentication is required, registered, appeared in the approval step and received the callback;
  it needs an interactive terminal to finish, which was not available.

## Not verified

| Item | Why |
|---|---|
| An agent doing real work (planning, modelling, building) | No real model has run: Claude Code is signed out and no API key has been entered |
| A real Cloudflare tunnel and HTTPS address | `cloudflared` is not installed and needs the owner's Cloudflare sign-in. Tunnel commands were checked with a stand-in program |
| Claude's website connecting as a custom connector | Needs the real HTTPS address |
| Adding to the real Claude Desktop settings file | The file was located; writing was tested on temporary files |
| A real hosted or local model server | Only stand-in servers |
| Codex CLI and Hermes Agent | Not installed. Adapters and setup text are written from their source and docs |
| Claude Desktop and Cursor themselves | The bridge and address were tested with stand-in clients |
| Quality of agent-made models | The test meshes are written by hand to exercise the pipeline and are not game art |
| How in-app play looks, and keyboard and mouse control of the docked game | Screen access was declined, so nobody has looked at it or played it yet |
| In-app play of the packaged game docked in the window; pointer locking; several monitors | Not run |
| "Use an editor I open myself" (attach mode) | Not run against a separately opened editor |
| Blueprint gameplay | A Blueprint was created; no gameplay graph was written or played |
| Epic's notice dialog, delete and Play buttons in the real window | Covered by code only |
| Shipping configuration; Windows 10; an installer for the studio | Not run or not built |

## Live agent test, 2026-11-28

Claude Code 2.1.330, started by the studio without desktop-app session variables, is signed out.
No model was called and the reported cost was $0. It connected to the studio's tool server and saw
the Director's tools only. After signing in:

```powershell
$env:GAMEGEM_LIVE = '1'; npx vitest run tests/live.test.ts --disableConsoleIntercept
```

Limits: Director 15 minutes and $3, 3D Artist 45 minutes and $8, as counted by Claude Code.

## Known limitations

- Unreal 5.8 or newer only. Its MCP plugin is experimental and may change.
- Gameplay is limited to Blueprints: no C++ compiler is installed.
- Play tests and the launch check press no controls.
- One Unreal Editor at a time.
- Epic's MCP server has no password; while the editor is open, programs on the computer can use it.
- No sculpt brushes in Blender; no ambient occlusion, emission, transparency or high-to-low baking.
- The Blender validator does not detect self-intersections, UV overlap or poor deformation.
- Outside AI clients share the Blender scene and editor with studio runs; avoid working on one
  project from both at once.
- Claude Code also applies the permission rules in the user's own Claude settings.
- No source control: Git is not installed.

## Needed from the owner

| For | Item |
|---|---|
| Live agent run | An API key and model for the custom agent, or sign in to Claude Code |
| HTTPS address | Install `cloudflared`, choose a hostname, sign in to Cloudflare (see CONNECTING.md) |
| Phase 4 | Whether to install the optional 7.4 GB audio model. Model-free sound effects need nothing |

## Next steps

1. Live agent run: the Director plans, the 3D Artist produces one prop, an agent places it in Unreal.
2. Audio: model-free sound effects and import into Unreal.
3. Play testing that drives the player to an objective, using Unreal automation tests.

