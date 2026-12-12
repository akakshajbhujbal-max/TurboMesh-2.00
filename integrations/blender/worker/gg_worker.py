# SPDX-License-Identifier: GPL-3.0-or-later
"""TurboMesh Blender worker.

Runs in `blender --background`. Reads one JSON request per line on stdin and answers with one line
on stdout that starts with PREFIX, so Blender's own console output is ignored by the caller.
"""
import json
import sys
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.dont_write_bytecode = True

import bpy  # noqa: E402

import pipeline  # noqa: E402
import imagemodel  # noqa: E402
import procedural  # noqa: E402
import render  # noqa: E402
import scene_ops  # noqa: E402
import validate  # noqa: E402

PREFIX = '@@GAMEGEM@@'

# name -> (function(project, **arguments), changes the scene)
ACTIONS = {
    'ping': (lambda project: {'blender': bpy.app.version_string}, False),
    'scene_summary': (scene_ops.scene_summary, False),
    'inspect': (scene_ops.inspect_objects, False),
    'inspect_data': (scene_ops.inspect_data, False),
    'execute': (scene_ops.execute, True),
    'checkpoint': (scene_ops.checkpoint, False),
    'checkpoints': (scene_ops.list_checkpoints, False),
    'restore': (scene_ops.restore, True),
    'render_views': (render.render_views, False),
    'validate': (validate.validate_asset, False),
    'uv_unwrap': (pipeline.uv_unwrap, True),
    'generate_lods': (pipeline.generate_lods, True),
    'bake_textures': (pipeline.bake_textures, True),
    'export_asset': (pipeline.export_asset, True),
    'enhance': (pipeline.enhance, True),
    'import_model': (pipeline.import_model, True),
    'image_model': (imagemodel.build, True),
    'procedural_templates': (procedural.templates, False),
    'procedural_build': (procedural.build, True),
}


def reply(payload):
    sys.__stdout__.write('\n' + PREFIX + json.dumps(payload, default=str) + '\n')
    sys.__stdout__.flush()


def main():
    arguments = sys.argv[sys.argv.index('--') + 1:]
    project = Path(arguments[arguments.index('--project') + 1]).resolve()
    sys.stdin.reconfigure(encoding='utf-8')
    sys.__stdout__.reconfigure(encoding='utf-8')
    bpy.context.preferences.filepaths.save_version = 0

    try:
        scene_ops.open_or_create(project)
    except Exception:
        reply({'id': 0, 'ok': False, 'error': traceback.format_exc()[-6000:]})
        return
    reply({'id': 0, 'ok': True, 'result': {'blender': bpy.app.version_string}})

    while True:
        line = sys.stdin.readline()
        if not line:
            break
        request_id = None
        try:
            request = json.loads(line)
            request_id = request['id']
            function, mutates = ACTIONS[request['action']]
            try:
                result = function(project, **request.get('args', {}))
            finally:
                # Keep partial work from a failed edit too: the agent inspects and repairs it.
                if mutates:
                    scene_ops.save(project)
            reply({'id': request_id, 'ok': True, 'result': result})
        except Exception as error:
            reply({'id': request_id, 'ok': False,
                   'error': f'{type(error).__name__}: {error}\n{traceback.format_exc()[-4000:]}'})


main()



