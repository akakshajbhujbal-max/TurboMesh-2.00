# Licence of this folder

Everything in this folder is licensed **GPL-3.0-or-later** (see `COPYING.txt`). It runs inside
Blender as a separate process; TurboMesh talks to it over standard input and output.

Derived from the Blender add-on of **BlendRelay MCP**, Copyright (c) 2026 BlendRelay MCP
contributors, <https://github.com/shefq/blendrelay-mcp>, commit
`f080d89cea14907fb8ab74323a7761d0fe3810c1`. The upstream repository's MIT text, which covers its
gateway and runtime, is kept in `LICENSE.blendrelay-mit.txt`.

| File | Origin |
|---|---|
| `scene_helpers.py` | upstream, unchanged apart from this header |
| `focused_view.py` | upstream, unchanged apart from this header (its framing and bounds functions are used) |
| `scene_ops.py` | adapted from upstream `general.py`: inspection, code execution, checkpoints |
| `validate.py` | mesh checks extend upstream `mesh_tools.validate`; the rest is new |
| `render.py`, `pipeline.py`, `gg_worker.py` | new, TurboMesh, 2026 |

Modified on 2026-11-28: removed the add-on interface, agent launching, runtime service, gateway,
online asset providers and viewport-dependent capture.
