# SPDX-License-Identifier: GPL-3.0-or-later
"""3D models from a picture, with classic geometry only: no pretrained model, no network.

Three methods, all read the picture's silhouette (its alpha channel, or whatever differs from the
colour of its border):
  inflate  the silhouette becomes a solid with a rounded profile, textured with the picture on both
           sides. Good for characters, creatures, signs, leaves, swords, logos and other flat things.
  revolve  the silhouette seen from the side is spun around a vertical axis. Good for bottles, vases,
           goblets, towers, lamps and other turned objects. Handles and other parts that break the
           symmetry are lost.
  relief   brightness becomes height on a slab textured with the picture. Good for terrain, carvings
           and coins.
This is geometry, not understanding: it cannot guess the back of a photographed object.
"""
import math
import re
from collections import deque

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

import pipeline
import scene_helpers as br

RES = {'standard': 90, 'high': 130, 'ultra': 190}
SUBDIVISION = {'standard': 0, 'high': 1, 'ultra': 1}
BAKE = {'standard': 1024, 'high': 2048, 'ultra': 2048}


def _load(path):
    image = bpy.data.images.load(str(path), check_existing=False)
    width, height = image.size
    if not width or not height:
        raise ValueError('The picture could not be read.')
    flat = np.empty(width * height * 4, dtype=np.float32)
    image.pixels.foreach_get(flat)
    # Blender stores rows bottom to top; flip so row 0 is the top, as in the picture.
    return image, np.flipud(flat.reshape(height, width, 4))


def _components(mask):
    """Labels of 4-connected regions, and their sizes."""
    labels = np.zeros(mask.shape, dtype=np.int32)
    sizes = [0]
    height, width = mask.shape
    for y0 in range(height):
        for x0 in range(width):
            if mask[y0, x0] and not labels[y0, x0]:
                label = len(sizes)
                labels[y0, x0] = label
                queue, count = deque([(y0, x0)]), 0
                while queue:
                    y, x = queue.popleft()
                    count += 1
                    for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                        if 0 <= ny < height and 0 <= nx < width and mask[ny, nx] and not labels[ny, nx]:
                            labels[ny, nx] = label
                            queue.append((ny, nx))
                sizes.append(count)
    return labels, sizes


def silhouette(rgba):
    """Boolean mask of the subject. Uses transparency when the picture has any, else the border colour."""
    alpha = rgba[..., 3]
    if (alpha < 0.5).mean() > 0.02:
        mask = alpha > 0.5
    else:
        border = np.concatenate([rgba[0, :, :3], rgba[-1, :, :3], rgba[:, 0, :3], rgba[:, -1, :3]])
        background = np.median(border, axis=0)
        mask = np.linalg.norm(rgba[..., :3] - background, axis=2) > 0.16
    labels, sizes = _components(mask)
    if len(sizes) < 2:
        raise ValueError('No subject was found. Use a picture with a plain or transparent background.')
    mask = labels == (int(np.argmax(sizes[1:])) + 1)
    # Fill small holes (highlights that match the background) but keep real openings.
    inverse_labels, inverse_sizes = _components(~mask)
    border_labels = set(np.unique(np.concatenate([inverse_labels[0], inverse_labels[-1], inverse_labels[:, 0], inverse_labels[:, -1]])))
    limit = 0.015 * mask.sum()
    for label in range(1, len(inverse_sizes)):
        if label not in border_labels and inverse_sizes[label] < limit:
            mask |= inverse_labels == label
    return mask


def _crop(mask, rgba):
    ys, xs = np.where(mask)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    return mask[y0:y1, x0:x1], rgba[y0:y1, x0:x1], (x0, y0, x1, y1)


def _resample(mask, rgba, longest):
    height, width = mask.shape
    scale = longest / max(height, width)
    new_h, new_w = max(2, int(round(height * scale))), max(2, int(round(width * scale)))
    ys = np.minimum(height - 1, (np.arange(new_h) / scale).astype(int))
    xs = np.minimum(width - 1, (np.arange(new_w) / scale).astype(int))
    return mask[np.ix_(ys, xs)], rgba[np.ix_(ys, xs)]


def _distance(mask):
    """Approximate distance to the outside, in pixels (chamfer, two passes)."""
    big = 1e6
    d = np.where(mask, big, 0.0)
    height, width = d.shape
    for y in range(height):
        for x in range(width):
            if d[y, x]:
                best = d[y, x]
                if y: best = min(best, d[y - 1, x] + 1)
                if x: best = min(best, d[y, x - 1] + 1)
                if y and x: best = min(best, d[y - 1, x - 1] + 1.414)
                if y and x + 1 < width: best = min(best, d[y - 1, x + 1] + 1.414)
                d[y, x] = best
    for y in range(height - 1, -1, -1):
        for x in range(width - 1, -1, -1):
            if d[y, x]:
                best = d[y, x]
                if y + 1 < height: best = min(best, d[y + 1, x] + 1)
                if x + 1 < width: best = min(best, d[y, x + 1] + 1)
                if y + 1 < height and x + 1 < width: best = min(best, d[y + 1, x + 1] + 1.414)
                if y + 1 < height and x: best = min(best, d[y + 1, x - 1] + 1.414)
                d[y, x] = best
    # Pixels next to the outside are a half pixel from the edge.
    return np.where(mask, np.minimum(d, 1e5) - 0.5, 0.0)


def _blur(a, mask, times=2):
    for _ in range(times):
        padded = np.pad(a, 1, mode='edge')
        a = (padded[:-2, 1:-1] + padded[2:, 1:-1] + padded[1:-1, :-2] + padded[1:-1, 2:] + 4 * padded[1:-1, 1:-1]) / 8
        a = np.where(mask, a, 0.0)
    return a


def _solid(name, mask, front, back, size_x, size_z, rgba):
    """Closed solid from a grid: front/back are how far each pixel sticks out towards -Y and +Y."""
    height, width = mask.shape
    sx, sz = size_x / width, size_z / height
    index = -np.ones(mask.shape, dtype=np.int64)
    ys, xs = np.where(mask)
    index[ys, xs] = np.arange(len(ys))
    count = len(ys)
    verts, uvs = [], []
    for sign, depth in ((-1, front), (1, back)):
        for y, x in zip(ys, xs):
            verts.append(((x + 0.5) * sx - size_x / 2, sign * float(depth[y, x]), (height - y - 0.5) * sz))
            uvs.append(((x + 0.5) / width, 1.0 - (y + 0.5) / height))
    faces = []
    edges = {}
    for y in range(height - 1):
        for x in range(width - 1):
            a, b, c, d = index[y, x], index[y, x + 1], index[y + 1, x + 1], index[y + 1, x]
            if min(a, b, c, d) < 0:
                continue
            faces.append((a, b, c, d))                      # front
            faces.append((d + count, c + count, b + count, a + count))  # back, opposite winding
            for p, q in ((a, b), (b, c), (c, d), (d, a)):
                key = (min(p, q), max(p, q))
                edges[key] = edges.get(key, 0) + 1
    for (p, q), uses in edges.items():
        if uses == 1:  # an outer edge: close the gap between front and back
            faces.append((p, q, q + count, p + count))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    uv_layer = mesh.uv_layers.new(name='UVMap')
    for loop in mesh.loops:
        uv_layer.data[loop.index].uv = uvs[loop.vertex_index]
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(mesh)
    bm.free()
    return mesh


def _picture_material(name, image):
    material = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    material.use_nodes = True
    tree = material.node_tree
    tree.nodes.clear()
    out = tree.nodes.new('ShaderNodeOutputMaterial')
    shader = tree.nodes.new('ShaderNodeBsdfPrincipled')
    texture = tree.nodes.new('ShaderNodeTexImage')
    texture.image = image
    texture.extension = 'EXTEND'
    shader.inputs['Roughness'].default_value = 0.7
    tree.links.new(texture.outputs['Color'], shader.inputs['Base Color'])
    tree.links.new(shader.outputs['BSDF'], out.inputs['Surface'])
    return material


def _strip_material(name, colors):
    """A vertical colour gradient (bottom to top) as a Principled material, for turned objects."""
    material = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    material.use_nodes = True
    tree = material.node_tree
    tree.nodes.clear()
    out = tree.nodes.new('ShaderNodeOutputMaterial')
    shader = tree.nodes.new('ShaderNodeBsdfPrincipled')
    coords = tree.nodes.new('ShaderNodeTexCoord')
    split = tree.nodes.new('ShaderNodeSeparateXYZ')
    ramp = tree.nodes.new('ShaderNodeValToRGB')
    ranged = tree.nodes.new('ShaderNodeMapRange')
    tree.links.new(coords.outputs['Object'], split.inputs['Vector'])
    tree.links.new(split.outputs['Z'], ranged.inputs['Value'])
    tree.links.new(ranged.outputs['Result'], ramp.inputs['Fac'])
    tree.links.new(ramp.outputs['Color'], shader.inputs['Base Color'])
    tree.links.new(shader.outputs['BSDF'], out.inputs['Surface'])
    shader.inputs['Roughness'].default_value = 0.55
    elements = ramp.color_ramp.elements
    stops = len(colors)
    elements[0].position, elements[0].color = 0.0, (*colors[0], 1)
    elements[1].position, elements[1].color = 1.0, (*colors[-1], 1)
    for i in range(1, stops - 1):
        element = elements.new(i / (stops - 1))
        element.color = (*colors[i], 1)
    return material, ranged


def _finish(obj, project, quality, bake, stem, levels=None, angle=50):
    levels = SUBDIVISION[quality] if levels is None else levels
    if levels:
        br.subdivide(obj, levels=levels)
    br.finish_smooth(obj, angle)
    low = Vector((min(v.co.x for v in obj.data.vertices), min(v.co.y for v in obj.data.vertices), min(v.co.z for v in obj.data.vertices)))
    high = Vector((max(v.co.x for v in obj.data.vertices), max(v.co.y for v in obj.data.vertices), max(v.co.z for v in obj.data.vertices)))
    obj.data.transform(Matrix.Translation((-(low.x + high.x) / 2, -(low.y + high.y) / 2, -low.z)))
    obj.data.update()
    collection = br.collection(stem)
    for owner in list(obj.users_collection):
        owner.objects.unlink(obj)
    collection.objects.link(obj)
    baked = pipeline.bake_textures(project, obj.name, stem, size=BAKE[quality], samples=8) if bake else None
    return {'object': obj.name, 'category': 'prop', 'triangles': br.triangles(obj),
            'dimensions_m': [round(high.x - low.x, 3), round(high.y - low.y, 3), round(high.z - low.z, 3)],
            'baked': baked}


def build(project, image, method='inflate', name=None, height=1.0, depth=0.25, roundness=0.7, quality='high', bake=False):
    """Builds a model from a picture inside the project and returns what it made."""
    from pathlib import Path
    path = Path(image)
    if method not in ('inflate', 'revolve', 'relief'):
        raise ValueError('method must be inflate, revolve or relief')
    if quality not in RES:
        raise ValueError(f'quality must be one of {sorted(RES)}')
    stem = re.sub(r'[^A-Za-z0-9_-]+', '_', name or path.stem).strip('_')[:60] or 'Model'
    picture, rgba = _load(path)
    existing = bpy.data.objects.get(stem)
    if existing:
        mesh = existing.data
        bpy.data.objects.remove(existing, do_unlink=True)
        if mesh and mesh.users == 0:
            bpy.data.meshes.remove(mesh)
    height, depth = float(height), float(depth)

    if method == 'relief':
        mask = np.ones(rgba.shape[:2], dtype=bool)
        mask, small = _resample(mask, rgba, RES[quality])
        gray = small[..., :3] @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
        gray = _blur(gray, mask, 1)
        gray = (gray - gray.min()) / max(1e-6, gray.max() - gray.min())
        h, w = mask.shape
        size_z = height
        size_x = height * w / h
        base = max(0.01, depth * 0.15)
        mesh = _solid(stem, mask, base + gray * depth, np.full(mask.shape, base), size_x, size_z, small)
        obj = bpy.data.objects.new(stem, mesh)
        bpy.context.scene.collection.objects.link(obj)
        obj.data.materials.append(_picture_material(f'M_{stem}', picture))
        result = _finish(obj, project, quality, bake, stem, levels=0, angle=85)
    else:
        mask = silhouette(rgba)
        mask, rgba, (x0, y0, x1, y1) = _crop(mask, rgba)
        crop_w, crop_h = x1 - x0, y1 - y0
        if method == 'inflate':
            sampled_mask, small = _resample(mask, rgba, RES[quality])
            d = _distance(sampled_mask)
            radius = max(1.5, d.max() * (0.12 + 0.88 * float(roundness)))
            t = np.minimum(d / radius, 1.0)
            profile = 1 - (1 - t) ** 2.4
            h, w = sampled_mask.shape
            size_z = height
            size_x = height * w / h
            # depth is the total thickness: half comes out of each side.
            half = depth / 2.0
            thickness = half * np.where(sampled_mask, _blur(profile, sampled_mask, 4), 0.0)
            thickness = np.where(sampled_mask, np.maximum(thickness, half * 0.03), 0.0)
            mesh = _solid(stem, sampled_mask, thickness, thickness, size_x, size_z, small)
            # The grid's UVs cover the cropped subject; map them back into the whole picture.
            pw, ph = picture.size
            for loop in mesh.uv_layers.active.data:
                u, v = loop.uv
                loop.uv = ((x0 + u * crop_w) / pw, 1.0 - (y0 + (1.0 - v) * crop_h) / ph)
            obj = bpy.data.objects.new(stem, mesh)
            bpy.context.scene.collection.objects.link(obj)
            obj.data.materials.append(_picture_material(f'M_{stem}', picture))
            result = _finish(obj, project, quality, bake, stem, angle=85)
        else:
            small_mask, small = _resample(mask, rgba, RES[quality] * 2)
            rows = np.where(small_mask.any(axis=1))[0]
            top, bottom = rows.min(), rows.max()
            scale = height / (bottom - top + 1)
            profile, colors = [], []
            for y in range(bottom, top - 1, -1):
                cols = np.where(small_mask[y])[0]
                radius = (cols.max() - cols.min() + 1) / 2.0 * scale
                profile.append((radius, (bottom - y + 0.5) * scale))
                colors.append(np.median(small[y][small_mask[y]][:, :3], axis=0))
            r = np.array([p[0] for p in profile])
            for _ in range(3):
                r = np.convolve(np.pad(r, 2, mode='edge'), np.ones(5) / 5, mode='valid')
            keep = max(1, len(profile) // 90)
            points = [(float(r[i]), profile[i][1]) for i in range(0, len(profile), keep)]
            if points[-1][1] < profile[-1][1] - 1e-6:
                points.append((float(r[-1]), profile[-1][1]))
            points[0] = (points[0][0], 0.0)
            chain = ([(0.0, 0.0)] if points[0][0] > 1e-4 else []) + points + ([(0.0, points[-1][1])] if points[-1][0] > 1e-4 else [])
            stops = [tuple(float(c) for c in colors[min(len(colors) - 1, int(i * (len(colors) - 1) / 7))]) for i in range(8)]
            material, ranged = _strip_material(f'M_{stem}', stops)
            obj = br.cage(stem, [material])
            bm = bmesh.new()
            br.lathe(bm, chain, segments={'standard': 32, 'high': 48, 'ultra': 64}[quality])
            bm.to_mesh(obj.data)
            bm.free()
            ranged.inputs['From Min'].default_value = 0.0
            ranged.inputs['From Max'].default_value = max(p[1] for p in chain)
            pipeline.uv_unwrap(project, obj.name, angle_limit=66.0, island_margin=0.012)
            result = _finish(obj, project, quality, bake, stem, levels={'standard': 2, 'high': 2, 'ultra': 3}[quality])
    result.update({'method': method, 'quality': quality,
                   'note': 'Built from the picture with classic geometry (no AI model). Render it, then bake, validate and export.'})
    return result
