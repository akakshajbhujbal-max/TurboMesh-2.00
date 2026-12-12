# TurboMesh: Technical Architecture

Written 2026-11-28 from inspection of this machine and the source of every referenced repository.
Implementation status lives in [STATUS.md](STATUS.md). Repository findings live in
[REPOSITORY_ASSESSMENT.md](REPOSITORY_ASSESSMENT.md).

## 1. What the application is

TurboMesh is a Windows desktop studio. It does not contain a language model. The user's own
coding agent (Claude Code, Codex CLI or Hermes Agent) supplies the intelligence. TurboMesh
supplies the project state, the production tools (Blender, Unreal, audio), the quality gates and
the interface.

## 2. Development machine

| Component | Found | Consequence |
|---|---|---|
| Windows 11 Home 26200 | yes | Target platform |
| Ryzen AI 9 465, 31 GB RAM, RTX 5070 Laptop 12 GB | yes | Adequate for Blender and Unreal |
| Free disk: C 715 GB, D 814 GB | yes | Adequate |
| Node 26.13.1, npm 11.20.0 | yes | Builds the desktop app |
| Python 3.14.10 | yes | Not needed at runtime; Blender ships its own Python |
| Blender 5.2.0 LTS at `D:\blender.exe` | yes | Runs headless; FBX and glTF exporters present |
| Unreal Engine 5.8.4 at `D:\Epic Games Dev\UE_5.8` | yes | Editor, `UnrealEditor-Cmd`, `RunUAT` present |
| Visual Studio / MSVC / Windows SDK | **no** | Unreal C++ cannot be compiled. Blueprints only until installed |
| Git | **no** | Source control unavailable; repositories were fetched as archives |
| Claude Code 2.1.330 (bundled with Claude desktop) | yes | Auto-detected |
| Codex CLI | **no** | Adapter cannot be tested here |
| Hermes Agent | **no** | Adapter cannot be tested here |

## 3. Processes

```
Electron main process  (the "studio server")
  |- Project store        JSON files per project, single writer
  |- Agent manager        runs one agent per project and continues it until the plan is finished
  |- MCP hub              Streamable HTTP on 127.0.0.1:<random>, bearer token per run
  |     |- project tools  specification, tasks, assets, activity, skills
  |     |- blender tools  inspect, build, render, validate, export
  |     |- unreal tools   editor control, import, player, play test with controls, package
  |- Blender manager      one headless Blender worker per project (JSON lines over stdio)
  |- Unreal manager       one Unreal Editor with its MCP server; packaging jobs
  |
  +-- preload (contextBridge, validated IPC)
        +-- Renderer (React, sandboxed, no Node)

Agent CLI process  --MCP over HTTP-->  MCP hub
```

### Why the MCP server lives inside the app

* Every tool call is visible in the Agent Workspace without scraping agent output.
* The app is the only writer of project state, so clients cannot corrupt it.
* A token maps to one run and one project. Only the tool groups of that connection are listed.
* Nothing is written into the user's global agent configuration. Each adapter injects the server
  for that run only.
* Replacing an integration means replacing one tool module.

### Why Blender is a managed headless worker

BlendRelay needs three moving parts: a Blender add-on with its own UI, a background runtime
service and a stdio gateway. TurboMesh needs none of the middle layer. It starts
`blender.exe --background` with a worker script and exchanges one JSON object per line over the
process's own stdin and stdout. There is no network port, the process dies with the app, and each
project gets an isolated scene. The reused BlendRelay modules (scene inspection, checkpoints,
focused camera capture, mesh checks, helpers) keep their GPL-3.0-or-later licence inside
`integrations/blender/worker/`. The desktop app talks to them across a process boundary.

## 4. Source layout

```
desktop/main        Electron main process, IPC handlers
desktop/preload     contextBridge API
desktop/renderer    React interface
shared/             types and the IPC contract used by both sides
backend/            projects, settings, detection, agents, MCP hub (no Electron imports)
integrations/       blender/ (worker + tools); unreal/ and audio/ arrive in their phases
agents/             builder.md: the instructions of the one agent that builds a game
skills/             production skills agents read through MCP
tests/              unit, integration and application smoke tests
documentation/
```

Game projects live outside the application, by default in `The Game Gem Projects` in the user's
home folder, so updating or reinstalling the studio never touches them. Documents is avoided
because Windows often syncs it to OneDrive. The folder can be changed in Settings.

`backend/` and `integrations/` never import Electron, so they are tested with plain Node.

## 5. Project on disk

```
<projects folder>/<slug>/
  project.json          id, name, prompt, status, agent session ids
  state/spec.json       structured game specification
  state/tasks.json      dependency-aware production plan
  state/assets.json     asset database
  state/activity.jsonl  append-only log
  references/           user attachments
  blender/scene.blend   working scene, plus checkpoints/
  renders/              inspection images
  exports/              validated FBX and GLB
  audio/                audio files
  unreal/               Unreal project, created the first time the editor is opened
  builds/               packaged games
```

State is plain JSON written atomically (temporary file, then rename).

## 6. Agents

Each adapter implements one interface: detect, build the launch, parse events, stop, resume.

| Agent | Transport | MCP injection | Resume | Verified here |
|---|---|---|---|---|
| Claude Code | `claude -p --output-format stream-json`, prompt on stdin | `--mcp-config <file> --strict-mcp-config` | `--resume <id>` | launch, tool-server connection and tool limits; no working session yet (signed out) |
| Codex CLI | `codex exec --json`, prompt on stdin | `-c mcp_servers.<name>.url=...`, token via environment variable | `exec resume <thread_id>` | no, not installed |
| Hermes Agent | Agent Client Protocol (`hermes acp`), JSON-RPC over stdio | `mcpServers` in `session/new` | `session/load` | no, not installed |

Known limits:

* Codex and Hermes adapters are written from their current source and documentation
  (Codex rust-v0.172.0, Hermes v0.23.5). Treat them as untested.
* Hermes needs its ACP extra and a gateway that accepts per-session MCP servers. Without it the
  tools will not appear, and the app reports that.
* Claude Code and Codex run non-interactively, so they cannot stop to ask for permission. The
  app grants the studio's MCP tools and file edits inside the project. Shell commands are off
  unless the user enables them in Settings.

### One builder

There are no departments. One agent receives `agents/builder.md` and every project, Blender and
Unreal tool. It writes the specification and a task list (each task has a work area and
dependencies) and carries the tasks out itself. One run per project at a time.

The app sets **no limit on run time, steps or spending**; the agent's own provider limits apply.
Long tool calls are allowed up to four hours. With "keep working until finished", a run that ends
normally is followed by another (resuming the same conversation) while tasks can still be worked on.
This ends when every task is done or stuck behind a blocked one, after three passes in a row that
change neither the plan, the assets, the documents nor the Unreal content, when a run fails, or when
the user presses Stop. The custom model client also ends a model that repeats the same failing call
fifteen times.
## 7. Blender asset pipeline

1. Agent reads the modelling skill.
2. Agent builds with Blender Python through `blender_execute`.
3. Agent renders several angles (`blender_render_views`) and looks at the images.
4. Agent unwraps, rigs and animates as the asset requires.
5. `blender_validate_asset` checks technical production requirements for the asset's category.
6. `blender_export_asset` refuses to export while errors remain, then re-imports the exported file
   into an empty scene to confirm what survived.
7. The asset is recorded with its validation report. Visual approval and technical validation are
   stored separately.

Procedural Blender materials do not survive FBX or glTF export. The validator reports this, and
textures must be baked first.

## 8. Unreal Engine

The studio uses **Epic's Unreal MCP plugin and editor toolsets**, which ship inside UE 5.8. It was
chosen over UEAgent because it needs no download, is already compiled for the installed engine and
was verified here. UEAgent remains an alternative if a capability is missing.

```
agent --> studio MCP hub (unreal_* tools) --> Unreal Editor MCP server (127.0.0.1, random port)
                                                 |- Epic toolsets: scene, actors, Blueprints,
                                                 |  materials, UMG, Niagara, PIE, logs, ...
                                                 +- GameGemTools (integrations/unreal/python):
                                                    levels, save, asset import, player, controls
```

**Player.** `unreal_create_player` builds, from editor Python, a Blueprint Character with a first or
third person camera, Enhanced Input actions and their mapping context, a game mode, and
`BP_Interactable`, the parent class of things the player uses. Nothing is downloaded.

**Play test.** `unreal_play_test` starts Play-In-Editor and, given steps, injects input action values
every frame, recording the player's position and view and the state of watched actors. This
exercises gameplay from the input action inwards; it does not test the key bindings themselves.

* The studio launches `UnrealEditor.exe` with `-EnablePlugins=...`,
  `-ModelContextProtocolStartServer` and `UE_PYTHONPATH` pointing at its own toolset. The game's
  `.uproject` lists **no plugins and no code**, which is why it packages without Visual Studio.
* The editor must be running while agents use it. One editor at a time.
* "Attach" mode connects to an editor the user opened, on a loopback address only. The studio's
  import tool is not available there.
* `Fab` (third-party asset downloads) and `MCPClient` toolsets are blocked.
* Import settings convert Blender's metre units; without that a 1 m object arrives 1 cm big.
  Materials are rebuilt from baked textures, with the normal map's green channel flipped. The
  imported size is compared with Blender's measurement.
* Blender LOD copies are not exported. Unreal generates its own.
* Packaging runs `RunUAT BuildCookRun`. The launch check starts the packaged game off screen and
  confirms it loads its level.
* Epic's server has no password; it refuses web-page origins. Any program on the computer can use
  it while the editor is open.
* Epic's notice about sending Unreal data to an AI service (UE EULA section 6(e)) is shown before
  the first connection.

Runtime gameplay uses Blueprints (or C++ later), never editor-only Python.

### In-app game player

The game runs as its own process: `UnrealEditor.exe <project> -game` for the current project, or
the packaged executable. The main process then makes the game's window borderless, sets the studio
window as its **owner** and keeps it exactly over the play area on the Preview screen
(`integrations/unreal/player.ts`, `windows.ts`, `desktop/main/play-area.ts`).

* Native rendering and input, with no streaming server and no plugin in the game.
* Windows only. Windows API calls go through `koffi` (prebuilt, nothing to compile).
* The game window draws above the page, so the page cannot overlap it. It is hidden whenever the
  play area is not completely visible.
* Windows are placed asynchronously and only docked once responsive, so a loading game should not
  stall the studio.
* Start-up overrides stop the game from locking the pointer unless the user asks for that.
* Alternative considered: Pixel Streaming. It needs a plugin packaged into the game, which risks
  requiring a C++ compiler, plus a signalling server.

## 8a. Outside AI clients

Off by default. When enabled, the same hub listens on a fixed loopback port and accepts one
permanent token kept in the application's data folder. That connection has extra tools to list,
create and open projects and to read the builder's instructions. Settings offers copy-ready setup for
Claude Code, Claude Desktop (through `integrations/mcp-bridge`, a stdio to HTTP forwarder), Codex,
Hermes and generic clients. The token is written to the clipboard by the main process and never
given to the interface.

## 8b. Internet clients

```
AI service --https--> Cloudflare --tunnel--> cloudflared --> RemoteGateway (127.0.0.1:47616)
                                                               |- OAuth 2.1: metadata, dynamic
                                                               |  registration, PKCE, refresh
                                                               +- /mcp --> the studio MCP hub
```

* A separate listener from the hub, so local and per-run tokens never work from the internet, and
  internet tokens never work locally.
* Sign-in is approved in the desktop application by matching a six-digit code. One request can wait
  at a time; refusals cause a short pause; registrations are rate limited.
* Only hashes of tokens are stored. Refresh tokens rotate, and replaying an old one ends the sign-in.
* Blender code execution is granted separately for internet clients and is off unless chosen.
* The tunnel is either created by the studio with `cloudflared` (login, create, route DNS without
  overwriting, run) or run from a dashboard token passed by environment variable.

## 8c. Custom model client

`backend/agents/custom.ts` is a small tool-calling loop for the model server the user chooses
(OpenAI-compatible chat completions or Anthropic-compatible messages). It contains no model and
adds no intelligence of its own: it connects to the MCP hub with the run's token, offers those
tools, and returns results and images. Conversations are saved in `state/sessions/` for resume.
API keys are encrypted with Windows protection (`backend/secrets.ts`) and bound to the origin they
were entered for.

## 9. Audio (Phase 4)

* Model-free sound effects: an in-house parametric synthesiser. `sfx-api` is the design
  reference; its code is not copied because the repository has no licence file.
* Optional generated music and effects: Agent Audio with Stable Audio 3 Medium, about 7.4 GB of
  model files and 25 GB recommended free disk. Never installed without explicit approval and the
  user's own acceptance of the model terms.
* An agent cannot be assumed to hear audio. The pipeline gives it measurable features (duration,
  loudness, peak, spectrum, loop seam) and gives the user playback for judging.

## 10. Testing and packaging games (Phase 6)

Scripted Play-In-Editor sessions (section 8) drive the player. Unreal automation tests are not used yet.
A project is marked finished only when its required tests pass and the packaged executable launches.

## 11. Security

* Renderer: `sandbox`, `contextIsolation`, no Node integration, strict Content Security Policy,
  navigation and new windows blocked.
* IPC: fixed channel list, every payload validated, sender checked.
* Files shown in the interface are served by a custom protocol restricted to project folders.
* MCP hub: loopback only, random port, per-run bearer token, `Host` and `Origin` checked.
* The app never stores agent API keys. Agents use their own sign-in.
* **Blender Python is not a sandbox.** An agent that can run Blender Python can reach anything the
  user's account can. The same is true of Unreal editor Python. Settings state this plainly and
  allow code execution to be turned off.
* Deleting a project asks for confirmation and moves it to the Recycle Bin.

## 12. Phases

| Phase | Content | Exit test |
|---|---|---|
| 1 | App, interface, projects, agent detection and adapters, MCP hub | Automated tests; app launches; a live agent run calls studio tools |
| 2 | Blender worker, validation, export | A mesh is built, rendered, validated, exported and re-imported |
| 3 | Unreal integration | Project, level, Blueprint and import created through MCP |
| 4 | Audio | Sounds synthesised, analysed and imported |
| 5 | One builder that continues by itself | A plan is carried out to the end |
| 6 | Automated play testing, correction loop, packaging | A packaged build passes its tests |
| 7 | End-to-end demonstration | The small game in the brief, made by agents |

## 13. Added 2026-12-02: kinds, chat, dense models, 2D, other agents

* **Project kinds** (`game3d`, `game2d`, `model3d`, `model2d`) choose the instruction file (`agents/builder.md`,
  `game2d.md`, `modeler.md`, `artist2d.md`) plus `common.md` and, for agents other than Claude (or when Settings
  says so), `guided.md`. They also choose the tool groups: model and 2D projects never get the `unreal` group;
  2D gets the new `web` group (`backend/mcp/web-tools.ts`).
* **Scope** (`backend/agents/scope.ts`): length tiers and quality tiers become text in the prompt, plus a digest
  of the plan for fresh conversations. `project_get` is compact by default; `project_next`
  (`backend/mcp/next-step.ts`) returns the one next step with tools, skills and examples. The manager starts a
  fresh conversation every `PASSES_PER_CONVERSATION` passes instead of resuming without end.
* **Chat**: `AgentEvent` gained `user`; `desktop/renderer/chat-model.ts` turns events into messages and folded
  work blocks (tested in `tests/chat-model.test.ts`). The interface is Home, a project shell with tabs, and
  Settings. `desktop/renderer/dev-mock.ts` provides sample data when the renderer runs in a plain browser.
* **Dense models**: `scene_helpers.py` (the `br` helpers) gained lathe, box, torus, sweep, loft, subdivide,
  displace and a procedural PBR material builder. `procedural.py` holds nine recipes; the model lab
  (`backend/model-lab.ts`) builds, bakes, validates, exports and records one without an agent. `pipeline.enhance`
  densifies any mesh, `pipeline.import_model` brings in files the person attached, and exports archive the
  previous version under `exports/<name>/history/`.
* **2D**: `backend/web.ts` has the static checks; `desktop/main/web-runner.ts` is a hidden, offscreen browser
  window that draws SVG and runs a game with key and mouse input. Games are served by `gg-game://game/<project>/`
  (own CSP, no network) and shown in a sandboxed frame.
