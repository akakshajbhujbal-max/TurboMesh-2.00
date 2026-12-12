"""Loaded by Unreal Editor at startup because the studio puts this folder on UE_PYTHONPATH."""
import traceback

import unreal

try:
    import gamegem_toolset

    gamegem_toolset.register()
    unreal.log('TurboMesh toolset registered.')
except Exception:  # the studio reports the missing toolset; the editor must keep running
    unreal.log_error('TurboMesh toolset failed to register:\n' + traceback.format_exc())
