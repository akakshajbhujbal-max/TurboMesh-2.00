# Repository assessment

Inspected 2026-11-28. Source was downloaded to a temporary folder for review. "Verified" means it
was run on this machine; nothing below was run unless it says so.

## shefq/blendrelay-mcp (adopted, modified)

* Commit `f080d89cea14907fb8ab74323a7761d0fe3810c1`, release v0.7.9.
* Licence: **split**. `blendrelay_mcp` and `blendrelay_runtime` are MIT. The Blender add-on
  `blendrelay_blender` is **GPL-3.0-or-later**.
* Requires Blender 4.5 or newer.
* Shape: add-on with chat UI and agent launcher, a shared runtime service, a stdio MCP gateway and
  online asset providers (Poly Haven, Poly Pizza).
* Reused: scene and datablock inspection, Python execution wrapper, checkpoints, focused camera
  capture, mesh checks, scene helpers.
* Removed: chat UI, HUD, agent launching, model discovery, runtime service, gateway, online asset
  providers (The Game Gem creates its own assets).
* Limit found: its viewport screenshot needs an open 3D viewport, so a headless worker renders
  from cameras instead.

## CarlxsMG/UEAgent (evaluated, not integrated)

Not installed: Unreal's bundled plugin (below) covered Phase 3 without a download.

* Commit `7a438cd4c8d0e70bff5a342ecf49c1c827e0283c`, release v2.13.0. MIT.
* Declares Unreal 5.7 and 5.8, Win64. Releases include prebuilt 5.8 binaries (10.4 MB) with
  SHA-256 sums.
* Editor plugin serving Streamable HTTP on `127.0.0.1:55561/mcp`; checks `Host` and `Origin`.
* Auth token is empty by default and code execution is on by default. The Game Gem should set a
  token.
* Enables about 35 engine plugins in any project that uses it.
* The tool count (1,500+) and reliability claims are the author's and are untested here.

## Unreal's bundled MCP plugin (adopted)

* `Engine/Plugins/Experimental/ModelContextProtocol` plus `Experimental/Toolsets/*` in the local
  UE 5.8.4 install. Binaries are present, so nothing is downloaded or compiled.
* Experimental and marked `NoRedist`: use it from the user's engine, never ship it.
* Verified: starts with `-ModelContextProtocolStartServer -ModelContextProtocolPort=N`, listens on
  127.0.0.1, answers 403 to a web-page `Origin`, no authentication.
* `tools/list` offers three meta-tools (`list_toolsets`, `describe_toolset`, `call_tool`).
  Toolsets register about a minute after the port opens.
* Scripts run through `ProgrammaticToolset` are limited to a few safe modules.
* Its FBX import does not convert Blender's metre units; the studio's own import tool does.
* A Fab toolset that installs marketplace assets is present by default; the studio disables it.
* Logs a UE EULA section 6(e) notice about data sent to AI services.

## AIEGOBOT/agent-audio (optional, not installed)

* Commit `6b7aa5fe0d1b9b88e0b0bcfe338a10efcc6a9507`. Code is MIT.
* Model: Stable Audio 3 Medium under the Stability AI Community License, with Gemma terms for the
  text encoder. The user must accept these.
* About 7.36 GB of model downloads; 25 GB free disk and 32 GB RAM recommended on Windows.
* Windows path is CPU only; the RTX GPU is not used. Peak working set about 11.6 GiB in the
  author's test.
* Tools: `audio_status`, `generate_audio`. Text to WAV only. Described by its author as an early
  preview.

## gteuscher/sfx-api (design reference only)

* Commit `de52991082cc95483491d911f3f73c113dcc1644`.
* NumPy and SciPy synthesiser with an MCP server. No model downloads.
* `pyproject.toml` says MIT, but there is **no LICENSE file** and GitHub detects none. Its optional
  `pedalboard` effects are GPLv3.
* Decision: do not copy its code. Revisit if the author adds a licence file.

## Agent CLIs

| Agent | Source checked | Notes |
|---|---|---|
| Claude Code 2.1.330 | local `--help` | stream-json output, per-run MCP config, resume by id |
| Codex CLI rust-v0.172.0 | `codex-rs/exec`, `codex-rs/config` | JSONL events, `-c` overrides, per-server tool approval mode |
| Hermes Agent v0.23.5 | official docs | ACP, stream-json chat mode, MCP in `config.yaml` or per ACP session |
