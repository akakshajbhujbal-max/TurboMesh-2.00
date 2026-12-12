# Renders the thumbnails of the model recipes shown in the Model Lab.
# Run after changing a recipe:
#   D:\blender.exe --background --factory-startup --python scripts/template-thumbnails.py -- <scratch folder>
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'integrations' / 'blender' / 'worker'))
sys.dont_write_bytecode = True

import procedural  # noqa: E402
import render  # noqa: E402
import scene_ops  # noqa: E402

scratch = Path(sys.argv[sys.argv.index('--') + 1])
out = ROOT / 'desktop' / 'renderer' / 'public' / 'templates'
out.mkdir(parents=True, exist_ok=True)
scene_ops.open_or_create(scratch)
for template_id in procedural.TEMPLATES:
    built = procedural.build(scratch, template_id, {}, seed=5, quality='standard', name=f'thumb_{template_id}', bake=False)
    image = render.render_views(scratch, targets=[built['object']], views=['three_quarter'], size=384, label=f'thumb_{template_id}')['images'][0]
    shutil.copyfile(scratch / image['path'], out / f'{template_id}.png')
    print('thumbnail', template_id, built['triangles'], 'triangles')
