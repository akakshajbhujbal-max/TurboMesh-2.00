# Third-party notices

## BlendRelay MCP (source included, modified)

`integrations/blender/worker/` is derived from <https://github.com/shefq/blendrelay-mcp>, commit
`f080d89`. Copyright (c) 2026 BlendRelay MCP contributors. The add-on code is licensed
GPL-3.0-or-later and the whole folder keeps that licence. See `NOTICE.md`, `COPYING.txt` and
`LICENSE.blendrelay-mit.txt` in that folder.

If TurboMesh is distributed, this folder must be distributed with its source and licence.

## npm packages

Installed by `npm install`; each package carries its licence in `node_modules/<name>/`.

| Package | Licence |
|---|---|
| electron | MIT (bundled Chromium and Node have their own notices) |
| react, react-dom | MIT |
| three | MIT |
| @modelcontextprotocol/sdk | MIT |
| zod | MIT |
| undici | MIT |
| koffi | MIT |
| vite, @vitejs/plugin-react, vitest | MIT |
| typescript | Apache-2.0 |

## Referenced but not included

UEAgent (MIT), Agent Audio (MIT code; model under Stability AI Community License and Gemma terms)
and sfx-api (no licence file) contribute no code to this project.

## External programs

Blender and Unreal Engine are used from the user's own installations and are not redistributed.
This includes Epic's Unreal MCP plugin and editor toolsets (marked `NoRedist`); the studio only
switches them on. `integrations/unreal/python` is TurboMesh's own code. Use of Unreal Engine,
including data sent to AI services, is governed by the user's Unreal Engine EULA.
