# TurboMesh

A Windows desktop studio for making games and models with your own AI coding agent. You chat with the
agent, it does the work with the studio's tools, and you can open any step to see exactly what it did.

You can make four things: a **3D game** (Unreal Engine, models made in Blender), a **2D game** (plays inside
the studio), a **3D model** (dense, game-ready, downloadable) and **2D art** (SVG and PNG). 3D models can also be
built **without any agent** from the studio's own recipes.

**Current state:** see [documentation/STATUS.md](documentation/STATUS.md) for what has been tested, and what has not.
Sound and music are **not** built.

## Start

Double-click `Start TurboMesh.cmd`, or:

```powershell
npm start
```

## What you need

- Windows 10 or 11
- Node.js 22.12 or newer
- Blender 4.5 or newer (for 3D)
- Unreal Engine 5.8 or newer (only for 3D games)
- One agent, installed and signed in: Claude Code, Codex CLI or Hermes Agent, or your own model through
  an address and key. Running an agent uses your own plan or API credit.

The studio finds these automatically. Anything it misses can be selected in **Settings**.

Claude Code needs its own sign-in. The copy bundled with the Claude desktop app is signed in only inside that
app. If the studio shows **Not signed in**, run the `auth login` command it displays in PowerShell, then press
**Check this computer again** in Settings.

## Make something

1. Press **New creation**, choose what to make, and describe it. Games take a **length** (Short, Standard, Long,
   Epic) and 3D work takes a **detail** level (Standard, High, Ultra). You can attach reference images and
   documents, and **your own 3D models** (`.glb`, `.gltf`, `.fbx`, `.obj`, `.stl`, `.ply`, `.blend`): say
   "use the attached model as the player character" and the agent imports and uses it.
2. The project opens as a **chat**. The agent tells you in a line what it is doing; the work itself is folded
   away. Open "steps" under any message to see every call it made. Type at any time to change direction:
   sending a message stops the current work and applies your change.
3. With **Keep going until finished** ticked, the next pass starts by itself while tasks remain. It stops when
   every task is done or blocked, when three passes in a row change nothing, when a run fails (for example your
   plan's usage limit), or when you press Stop. The app sets no time or spending limit.
4. Tabs: **Chat**, **Models** or **Art** (library, downloads, recreate), **Play** (games), **Plan and files**.

### 3D models: download, recreate, no agent

- **Download** a model as GLB, FBX, or everything (model, preview, baked textures) into a folder.
- **Recreate**: describe a change or a completely new take; the agent rebuilds it and replaces it under the
  same name. The previous file is kept in `exports/<name>/history/`.
- **Create without an agent** (Models tab, no agent, no internet, no AI model; the studio builds it in Blender):
  - **Describe it**: type "a tall weathered oak barrel with four iron hoops, very detailed". The studio reads
    the words for a shape, material, size, counts and detail level among its nine recipes (vase, rock, crate,
    barrel, chest, column, sword, mushroom, lantern) and shows what it understood before building. If nothing
    matches it says so. It is keyword matching, not understanding.
  - **From a picture**: choose a PNG, JPG or WebP. *Inflate* turns the silhouette into a puffy textured solid
    (characters, signs, leaves); *Revolve* spins a side view around an axis (bottles, vases, towers; handles are
    lost); *Relief* turns brightness into height (terrain, carvings). This is classic geometry: it cannot know the
    back of a photographed object. One subject on a plain or transparent background works best. For a faithful
    model of what is in a picture, attach it in a chat and let the agent model it.
  - **Recipes**: pick a shape and adjust every setting. **New variation** rebuilds with a new seed.
  Models are typically 60k to 260k triangles at High and up to about 1M at Ultra, with baked textures, checks and
  FBX and GLB export.
### Long and short games

The length you choose changes the plan the agent writes, not the quality bar. Short games get a small, finished
slice. Long and Epic games are organised into chapters, built from reusable systems and data tables, and the
agent keeps a `docs/bible.md` so that fresh conversations can continue cheaply. To limit cost the studio sends
compact project summaries and, after a few passes, starts a fresh conversation from a short digest instead of
carrying the whole history. See [documentation/STATUS.md](documentation/STATUS.md) for what is measured.

### Other agents

Claude Code gets short instructions. Codex, Hermes and your own models get **step by step** instructions: they
ask the studio what to do next (`project_next`), get exact tools and examples, and are told how to write the
Blender code. Change this in **Settings** under "How closely to guide the agent".

## Connect Unreal Engine (3D games)

The Unreal editor has to be running while agents use it, and the studio runs it for you. Nothing needs to be
installed or switched on inside Unreal.

1. Open a 3D game project, **Plan and files** tab.
2. In the **Unreal Editor** panel press **Open Unreal and connect**. The first time you are shown Epic's notice
   about AI use.
3. Wait for **Connected**. The first start takes several minutes while shaders compile.

Agents open it themselves once you have accepted the notice. Build the Windows game in the **Play** tab.

## Play

- **3D games:** **Play current project** runs the latest saved level straight away; **Play packaged game** runs the
  build made with **Package for Windows**. Click in the game to control it. Tick **Let the game lock the mouse**
  for games that need it (Alt+Tab releases the pointer). The studio's character uses W A S D, the mouse, Space,
  Left Shift and E.
- **2D games** run in a sandboxed frame inside the studio, offline. The agent can also run the game in a hidden
  browser, press keys and look at the result.

## Connect an AI

- **Claude Desktop on this computer:** one button in Settings, no domain needed.
- **Claude on the web or other online services:** an HTTPS address on your Cloudflare domain.
- **Your own model:** any base URL, API key and model.

Steps for each are in [documentation/CONNECTING.md](documentation/CONNECTING.md).

## Safety

Agents work without asking for approval at each step. Blender Python is not a sandbox: it can reach whatever
your Windows account can. Shell access is off by default. Settings controls both. 2D games run in a sandboxed
frame with no network access.

## Development

```powershell
npm run check
```

```powershell
node tests/smoke/app-smoke.mjs
```

The first command type-checks, runs the tests (the Blender tests run when Blender is found) and builds. The
second launches the built app with a temporary profile, creates every kind of project, builds a model in Blender
through the interface, runs the 2D preview browser, and runs a chat with a stand-in model server.

To see the interface without Electron (sample data, no agent): `npx vite --port 5175`, then open
`http://localhost:5175`. After changing a recipe, refresh its picture:

```powershell
D:\blender.exe --background --factory-startup --python scripts/template-thumbnails.py -- $env:TEMP\thumbs
```

The full path from Blender to a packaged game takes several minutes and starts Unreal:

```powershell
$env:GAMEGEM_UNREAL = '1'; npx vitest run tests/unreal.test.ts --disableConsoleIntercept
```

To test a real agent on a small piece of work (this uses your quota; the test stops it after 40 minutes):

```powershell
$env:GAMEGEM_LIVE = '1'; npx vitest run tests/live.test.ts --disableConsoleIntercept
```

- [Architecture](documentation/ARCHITECTURE.md)
- [Repository assessment](documentation/REPOSITORY_ASSESSMENT.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)
#   T u r b o M e s h  
 #   T u r b o M e s h  
 #   T u r b o M e s h  
 #   T u r b o M e s h - 2 . 0 0  
 