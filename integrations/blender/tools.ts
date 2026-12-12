/** The studio's Blender MCP tools. */
import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { resolveInside } from '../../backend/files';
import { defineTool, json, type StudioTool, type ToolContent, type ToolResult } from '../../backend/mcp/tool';
import type { ProjectStore } from '../../backend/projects';
import { ASSET_CATEGORIES, MODEL_QUALITIES, type Asset, type ModelQuality, type ValidationReport } from '../../shared/types';
import type { BlenderManager } from './worker';

const name = z.string().min(1).max(120);
const names = z.array(name).min(1).max(100);
const modelCategory = z.enum(ASSET_CATEGORIES).exclude(['audio', 'sprite']);
const quality = z.enum(MODEL_QUALITIES).optional().describe('Geometry density. Defaults to the project’s setting.');
const VIEWS = ['front', 'back', 'left', 'right', 'top', 'three_quarter', 'rear_quarter'] as const;

interface ExportReply {
  exported: boolean;
  name: string;
  category: Asset['category'];
  files: Asset['files'];
  validation: ValidationReport;
  round_trip?: { passed: boolean; mismatches: string[] } & Record<string, unknown>;
}

export function blenderTools(
  blender: BlenderManager,
  projects: ProjectStore,
  pythonAllowed: () => Promise<boolean>,
): StudioTool[] {
  const call = async (projectId: string, action: string, args: object = {}) =>
    json(await blender.request(projectId, action, args));
  /** The quality the caller asked for, or the one the project was created with. */
  const qualityOf = async (projectId: string, asked: ModelQuality | undefined): Promise<ModelQuality> =>
    asked ?? (await projects.meta(projectId)).quality;

  return [
    defineTool({
      name: 'blender_scene',
      group: 'blender',
      readOnly: true,
      description: 'Summarise the project’s Blender scene: objects, collections, actions and frame range.',
      input: { offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(200).optional() },
      handler: (args, context) => call(context.projectId, 'scene_summary', args),
    }),
    defineTool({
      name: 'blender_inspect',
      group: 'blender',
      readOnly: true,
      description: 'Detailed information about named objects: transforms, bounds, mesh counts, UVs, bones, modifiers, materials, animation.',
      input: { names },
      handler: (args, context) => call(context.projectId, 'inspect', args),
    }),
    defineTool({
      name: 'blender_inspect_data',
      group: 'blender',
      readOnly: true,
      description: 'List Blender datablocks such as materials, node groups, actions or images.',
      input: {
        data_type: z.enum(['objects', 'collections', 'materials', 'node_groups', 'actions', 'armatures', 'images']),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
      handler: (args, context) => call(context.projectId, 'inspect_data', args),
    }),
    defineTool({
      name: 'blender_execute',
      group: 'blender',
      description:
        'Run Python in the project’s Blender (bpy, bmesh importable, mathutils, and helpers as br). Headless: no viewport or window. Assign `result` to return data. The scene is saved afterwards, also when the code fails part way.',
      input: {
        code: z.string().min(1).max(500_000),
        label: z.string().min(1).max(120),
        save_checkpoint: z.boolean().optional().describe('Checkpoint the scene before running.'),
      },
      enabled: async (context) => context.allowCode !== false && (await pythonAllowed()),
      async handler(args, context): Promise<ToolResult> {
        // Checked again at call time in case the setting changed after the tool was listed.
        if (context.allowCode === false || !(await pythonAllowed())) {
          throw new Error('The user has turned off Blender Python execution for this connection.');
        }
        const reply = await blender.request<{ executed: boolean }>(context.projectId, 'execute', args);
        return { ...json(reply), isError: !reply.executed };
      },
    }),
    defineTool({
      name: 'blender_templates',
      group: 'blender',
      readOnly: true,
      description:
        'List the studio’s built-in dense model recipes (vase, rock, crate, barrel, chest, column, sword, mushroom, lantern) and the settings each accepts. They are starting forms you may use or ignore.',
      input: {},
      handler: (_args, context) => call(context.projectId, 'procedural_templates'),
    }),
    defineTool({
      name: 'blender_build_template',
      group: 'blender',
      description:
        'Build a dense, unwrapped, textured model from a built-in recipe in one call (a few seconds). Use it as a fast starting form: render it, then change or extend it with blender_execute, or build something else entirely. ' +
        'Baked PBR textures are made when bake is true. Do not present an unchanged template as a custom asset the user asked for unless it matches their request.',
      input: {
        template: z.string().regex(/^[a-z0-9_]{1,40}$/),
        name,
        params: z.record(z.string().max(40), z.union([z.number(), z.string().max(40)])).optional().describe('Settings from blender_templates.'),
        seed: z.number().int().min(0).max(999999).optional(),
        quality,
        bake: z.boolean().optional(),
      },
      enabled: async (context) => context.allowCode !== false && (await pythonAllowed()),
      async handler(args, context): Promise<ToolResult> {
        const built = await blender.request(context.projectId, 'procedural_build', {
          template: args.template,
          name: args.name,
          params: args.params ?? {},
          seed: args.seed ?? 1,
          quality: await qualityOf(context.projectId, args.quality),
          bake: args.bake ?? false,
        });
        return json(built);
      },
    }),
    defineTool({
      name: 'blender_enhance',
      group: 'blender',
      description:
        'Make an existing mesh denser and smoother as real geometry: optional bevel of hard edges, Catmull-Clark subdivision, fractal surface relief, smooth shading. One call replaces a long script. ' +
        'Do it before rigging. A checkpoint is saved first. Typical: subdivisions 2, bevel_width 0.004, displace_strength 0.002.',
      input: {
        object_name: name,
        subdivisions: z.number().int().min(0).max(5).optional(),
        bevel_width: z.number().min(0).max(0.5).optional().describe('Metres. Rounds hard edges so they catch light.'),
        bevel_segments: z.number().int().min(1).max(6).optional(),
        displace_strength: z.number().min(0).max(0.5).optional().describe('Peak relief in metres.'),
        displace_scale: z.number().min(0.1).max(500).optional().describe('Features per metre.'),
        displace_octaves: z.number().int().min(1).max(8).optional(),
        seed: z.number().int().min(0).max(999999).optional(),
        smooth_angle: z.number().min(1).max(180).optional(),
      },
      async handler(args, context) {
        return call(context.projectId, 'enhance', args);
      },
    }),    defineTool({
      name: 'blender_import_model',
      group: 'blender',
      description:
        'Import a 3D model the person attached (.glb, .gltf, .fbx, .obj, .stl, .ply or .blend from references/) into the Blender scene, in its own collection. ' +
        'Returns its size, triangles, materials, bones and animations. These are the person’s own files: use them as the person asks (as the character, a prop, a base to modify), ' +
        'then render it, fix scale and orientation if needed, and export it through the normal pipeline. A glTF may need its .bin and texture files in the same folder (they are attached together).',
      input: {
        path: z.string().min(1).max(500).describe('Path inside the project, for example references/hero.glb.'),
        name: name.optional().describe('Collection name. Defaults to the file name.'),
        scale: z.number().min(0.0001).max(10000).optional().describe('Multiply the size. 1 keeps the file as it is.'),
      },
      enabled: async (context) => context.allowCode !== false && (await pythonAllowed()),
      async handler(args, context) {
        const directory = await projects.directory(context.projectId);
        const file = resolveInside(directory, args.path);
        const real = await fs.realpath(file).catch(() => {
          throw new Error(`There is no file ${args.path} in the project. Call project_get to see the attached references.`);
        });
        resolveInside(await fs.realpath(directory), real);
        return call(context.projectId, 'import_model', { path: real, name: args.name, scale: args.scale ?? 1 });
      },
    }),    defineTool({
      name: 'blender_model_from_image',
      group: 'blender',
      description:
        'Build a quick base model from a picture the person attached (references/…): "inflate" turns its silhouette into a puffy textured solid (characters, signs, leaves, flat things), ' +
        '"revolve" spins a side-view silhouette around a vertical axis (bottles, vases, towers, goblets), "relief" turns brightness into height (terrain, carvings, coins). ' +
        'It is classic geometry, not understanding: it cannot know the back of a photographed object. Use it as a starting form, then refine with blender_execute and blender_enhance, or model the subject yourself from the picture for better results.',
      input: {
        image: z.string().min(1).max(500).describe('Path inside the project, for example references/bottle.png.'),
        method: z.enum(['inflate', 'revolve', 'relief']),
        name,
        height: z.number().min(0.05).max(20).optional().describe('Metres. Default 1.'),
        depth: z.number().min(0.01).max(10).optional().describe('Thickness (inflate) or relief height, metres. Default 0.25.'),
        roundness: z.number().min(0).max(1).optional().describe('Inflate only: 0 is a flat extrusion, 1 is a pillow. Default 0.7.'),
        quality,
        bake: z.boolean().optional(),
      },
      enabled: async (context) => context.allowCode !== false && (await pythonAllowed()),
      async handler(args, context) {
        const directory = await projects.directory(context.projectId);
        const real = await fs.realpath(resolveInside(directory, args.image)).catch(() => {
          throw new Error(`There is no file ${args.image} in the project. Call project_get to see the attached references.`);
        });
        resolveInside(await fs.realpath(directory), real);
        return call(context.projectId, 'image_model', {
          image: real,
          method: args.method,
          name: args.name,
          height: args.height ?? 1,
          depth: args.depth ?? 0.25,
          roundness: args.roundness ?? 0.7,
          quality: await qualityOf(context.projectId, args.quality),
          bake: args.bake ?? false,
        });
      },
    }),
    defineTool({
      name: 'blender_render_views',
      group: 'blender',
      description:
        'Render objects or collections from several angles and return the images so you can judge them. Use wireframe to inspect topology, frame to inspect a pose.',
      input: {
        targets: z.array(name).max(100).optional().describe('Object or collection names. Omit for everything visible.'),
        views: z.array(z.enum(VIEWS)).min(1).max(6).optional(),
        engine: z.enum(['eevee', 'workbench', 'cycles']).optional(),
        lighting: z.enum(['studio', 'scene']).optional(),
        size: z.number().int().min(256).max(1600).optional(),
        wireframe: z.boolean().optional(),
        frame: z.number().int().optional(),
        label: z.string().max(40).optional(),
        close_up: z
          .array(z.number().min(-0.5).max(0.5))
          .length(3)
          .optional()
          .describe('Zoom on a point, as offsets from the centre in fractions of the size, e.g. [0,0,0.42] for a head.'),
      },
      async handler(args, context): Promise<ToolResult> {
        const reply = await blender.request<{ images: { view: string; path: string }[] }>(context.projectId, 'render_views', args);
        const directory = await projects.directory(context.projectId);
        const content: ToolContent[] = [{ type: 'text', text: JSON.stringify(reply) }];
        for (const image of reply.images) {
          content.push({ type: 'text', text: `View: ${image.view}` });
          content.push({
            type: 'image',
            mimeType: 'image/png',
            data: (await fs.readFile(resolveInside(directory, image.path))).toString('base64'),
          });
        }
        return { content };
      },
    }),
    defineTool({
      name: 'blender_checkpoint',
      group: 'blender',
      description: 'Save a named checkpoint of the whole scene.',
      input: { label: z.string().min(1).max(120) },
      handler: (args, context) => call(context.projectId, 'checkpoint', args),
    }),
    defineTool({
      name: 'blender_list_checkpoints',
      group: 'blender',
      readOnly: true,
      description: 'List scene checkpoints.',
      input: {},
      handler: (_args, context) => call(context.projectId, 'checkpoints'),
    }),
    defineTool({
      name: 'blender_restore_checkpoint',
      group: 'blender',
      description: 'Replace the scene with a checkpoint. The current scene is checkpointed first, so this can be undone.',
      input: { version_id: z.string().regex(/^[a-f0-9]{32}$/) },
      handler: (args, context) => call(context.projectId, 'restore', args),
    }),
    defineTool({
      name: 'blender_uv_unwrap',
      group: 'blender',
      description: 'Automatic UV unwrap (Smart UV Project) of one mesh.',
      input: {
        object_name: name,
        angle_limit: z.number().min(1).max(89).optional(),
        island_margin: z.number().min(0).max(0.2).optional(),
      },
      handler: (args, context) => call(context.projectId, 'uv_unwrap', args),
    }),
    defineTool({
      name: 'blender_generate_lods',
      group: 'blender',
      description: 'Create decimated level-of-detail copies named <object>_LOD1, _LOD2 and so on.',
      input: { object_name: name, ratios: z.array(z.number().min(0.01).max(0.95)).min(1).max(4).optional() },
      handler: (args, context) => call(context.projectId, 'generate_lods', args),
    }),
    defineTool({
      name: 'blender_bake_textures',
      group: 'blender',
      description:
        'Bake base colour, metallic, roughness and normal maps for one unwrapped mesh and replace its materials with the baked one. Needed because procedural materials do not export.',
      input: {
        object_name: name,
        asset_name: name,
        size: z.union([z.literal(256), z.literal(512), z.literal(1024), z.literal(2048), z.literal(4096)]).optional(),
        samples: z.number().int().min(1).max(256).optional(),
      },
      handler: (args, context) => call(context.projectId, 'bake_textures', args),
    }),
    defineTool({
      name: 'blender_validate_asset',
      group: 'blender',
      readOnly: true,
      description: 'Check technical production requirements: geometry, normals, transforms, UVs, materials, budget, skinning, animations.',
      input: {
        objects: names.describe('Object or collection names that make up the asset.'),
        category: modelCategory,
        triangle_budget: z.number().int().min(10).max(10_000_000).optional(),
        required_animations: z.array(name).max(50).optional(),
        quality,
      },
      handler: async (args, context) => call(context.projectId, 'validate', { ...args, quality: await qualityOf(context.projectId, args.quality) }),
    }),
    defineTool({
      name: 'blender_export_asset',
      group: 'blender',
      description:
        'Validate, export to FBX or GLB, re-import the file to verify what survived, render a thumbnail and record the asset. Refuses to export while validation errors remain.',
      input: {
        name,
        category: modelCategory,
        objects: names,
        format: z.enum(['fbx', 'glb']).optional(),
        triangle_budget: z.number().int().min(10).max(10_000_000).optional(),
        required_animations: z.array(name).max(50).optional(),
        quality,
      },
      async handler(args, context): Promise<ToolResult> {
        const reply = await blender.request<ExportReply>(context.projectId, 'export_asset', {
          ...args,
          quality: await qualityOf(context.projectId, args.quality),
        });
        if (!reply.exported) return { ...json(reply), isError: true };
        if (!reply.round_trip?.passed) {
          await projects.log(
            context.projectId,
            context.actor,
            `Export of "${reply.name}" lost data: ${reply.round_trip?.mismatches.join('; ')}`,
            'error',
          );
          return { ...json({ ...reply, note: 'The asset was not recorded. Fix the mismatches and export again.' }), isError: true };
        }
        const asset = await projects.saveAsset(
          context.projectId,
          {
            name: reply.name,
            category: reply.category,
            files: reply.files,
            technical: reply.validation,
            roundTrip: reply.round_trip,
          },
          context.actor,
        );
        return json({ ...reply, assetId: asset.id });
      },
    }),
  ];
}


