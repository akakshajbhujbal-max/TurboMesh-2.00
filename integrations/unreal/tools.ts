/** The studio's Unreal MCP tools. Most editor work goes through Unreal's own toolsets. */
import path from 'node:path';
import { z } from 'zod';
import { resolveInside } from '../../backend/files';
import { defineTool, json, type StudioTool, type ToolContent, type ToolResult } from '../../backend/mcp/tool';
import type { ProjectStore } from '../../backend/projects';
import type { Asset } from '../../shared/types';
import { STUDIO_TOOLSET, type UnrealManager, type UnrealReply } from './editor';
import { checkBuildLaunches, type Packager } from './packaging';
import { unrealName } from './project';

const APP = 'EditorToolset.EditorAppToolset';
const LOGS = 'EditorToolset.LogsToolset';

const toolsetName = z.string().min(1).max(200).regex(/^[A-Za-z0-9_.]+$/);
// Clients give up on slow tool calls at different times, so waiting is short unless asked for.
const waitSeconds = z.number().int().min(0).max(540).optional();
const vector = z.object({ x: z.number(), y: z.number(), z: z.number() });
const rotator = z.object({ pitch: z.number(), yaw: z.number(), roll: z.number() });

/** The starter character's actions, as created by unreal_create_player. */
const PLAYER_INPUTS: Record<string, string> = {
  move: 'IA_Move',
  look: 'IA_Look',
  jump: 'IA_Jump',
  sprint: 'IA_Sprint',
  interact: 'IA_Interact',
};

const playStep = z.object({
  input: z
    .string()
    .max(200)
    .regex(/^(move|look|jump|sprint|interact|\/Game\/[A-Za-z0-9_/.]+)$/)
    .optional()
    .describe('Held for the whole step: move, look, jump, sprint, interact, or the content path of another input action.'),
  x: z.number().min(-100).max(100).optional().describe('move: right (+) or left (-). look: turn right (+). Buttons: leave out.'),
  y: z.number().min(-100).max(100).optional().describe('move: forward (+) or back (-). look: tilt.'),
  place: z
    .object({ location: vector, yaw: z.number().optional(), pitch: z.number().optional() })
    .optional()
    .describe('Before the step, move the player here and aim it. Useful to reach something to test.'),
  seconds: z.number().min(0.05).max(60),
});

export type PlayStep = z.infer<typeof playStep>;

/** Turns tool arguments into the script the editor runs. */
export function inputScript(steps: PlayStep[]): object[] {
  return steps.map(({ input, x, y, place, seconds }) => ({
    seconds,
    ...(input && {
      action: input.startsWith('/Game/') ? input : `/Game/Studio/Player/Input/${PLAYER_INPUTS[input]}`,
      x: x ?? (y === undefined ? 1 : 0),
      y: y ?? 0,
    }),
    ...(place && { place: { ...place, location: [place.location.x, place.location.y, place.location.z] } }),
  }));
}

interface ScriptReport {
  state: 'running' | 'done' | 'failed' | 'stopped' | 'none';
  steps: unknown[];
  error: string;
}

/** Moves base64 images found in a reply into image content the agent can actually see. */
export function unpackImages(reply: UnrealReply): ToolResult {
  const content: ToolContent[] = [];
  const images: ToolContent[] = [];
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value !== 'object' || value === null) return value;
    const record = value as Record<string, unknown>;
    if (typeof record.data === 'string' && typeof record.mimeType === 'string' && record.mimeType.startsWith('image/')) {
      if (record.data) images.push({ type: 'image', data: record.data, mimeType: record.mimeType });
      return { mimeType: record.mimeType, data: record.data ? '(attached as an image)' : '' };
    }
    return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, walk(item)]));
  };
  for (const part of reply.content) {
    if (part.type === 'image' && part.data) images.push({ type: 'image', data: part.data, mimeType: part.mimeType ?? 'image/png' });
    if (part.type !== 'text') continue;
    let text = part.text ?? '';
    try {
      text = JSON.stringify(walk(JSON.parse(text)));
    } catch {
      // Plain text is passed through.
    }
    content.push({ type: 'text', text: text.length > 120_000 ? `${text.slice(0, 120_000)}\n… (shortened)` : text });
  }
  return { content: [...content, ...images], isError: reply.isError };
}

export interface ImportPlan {
  fbx: string;
  folder: string;
  name: string;
  skeletal: boolean;
  textures: Record<string, string>;
}

export function planImport(asset: Asset, projectDir: string, folder?: string): ImportPlan {
  const model = asset.files.find((f) => f.path.toLowerCase().endsWith('.fbx'));
  if (!model) throw new Error(`"${asset.name}" has no FBX file. Export it from Blender with format "fbx".`);
  const name = unrealName(asset.name);
  const textures: Record<string, string> = {};
  // One baked set can only describe an asset that has one material.
  if (asset.technical?.stats.materials === 1) {
    for (const file of asset.files) {
      const channel = /_(BaseColor|Metallic|Roughness|Normal)\.png$/.exec(file.path)?.[1];
      if (file.kind === 'texture' && channel) textures[channel] = resolveInside(projectDir, file.path);
    }
  }
  return {
    fbx: resolveInside(projectDir, model.path),
    folder: folder ?? `/Game/Studio/${name}`,
    name,
    skeletal: Number(asset.technical?.stats.armatures ?? 0) > 0,
    textures,
  };
}

/** Compares the size Blender measured with the size Unreal received, ignoring axis order. */
export function sizeMismatch(blenderMetres: string, unrealCm: number[], skeletal: boolean): string {
  const expected = blenderMetres.split(' x ').map((v) => Number(v) * 100).sort((a, b) => b - a);
  const actual = [...unrealCm].sort((a, b) => b - a);
  if (expected.length !== 3 || expected.some((v) => !Number.isFinite(v))) return '';
  // Skeletal bounds include room for the physics asset, so only the order of magnitude is strict.
  const tolerance = skeletal ? 0.6 : 0.05;
  const largest = Math.abs(actual[0]! - expected[0]!) / Math.max(expected[0]!, 1);
  return largest > tolerance
    ? `Size changed on import: Blender ${expected.map((v) => v.toFixed(1)).join(' x ')} cm, Unreal ${actual.map((v) => v.toFixed(1)).join(' x ')} cm.`
    : '';
}

export function unrealTools(unreal: UnrealManager, packager: Packager, projects: ProjectStore): StudioTool[] {
  const defaultAnnotations = {
    gridSpacing: 0, gridExtent: 0, gridHeight: 0, maxLabelDistance: 0,
    classFilter: { refPath: '/Script/Engine.Actor' }, maxLabels: 0,
  };
  const describeStatus = (projectId: string) => {
    const status = unreal.status(projectId);
    return {
      ...json({
        ...status,
        next:
          status.state === 'starting'
            ? 'Call unreal_status with wait_seconds until the state is ready.'
            : status.state === 'ready'
              ? 'Use unreal_toolsets, unreal_describe_toolset and unreal_call.'
              : 'Call unreal_start.',
      }),
      isError: status.state === 'failed',
    };
  };

  const needsStudioEditor = (projectId: string) => {
    if (unreal.status(projectId).attached) {
      throw new Error('This tool exists only in an editor the studio started.');
    }
  };

  /** Presses controls in the running game and returns what happened to the player. */
  const runScript = async (projectId: string, steps: PlayStep[], watch: string[]): Promise<ScriptReport> => {
    const script = JSON.stringify({ steps: inputScript(steps), watch });
    await unreal.value(projectId, STUDIO_TOOLSET, 'start_input_script', { script_json: script });
    // A slow editor runs fewer frames per second, but the script counts game time.
    const deadline = Date.now() + steps.reduce((total, step) => total + step.seconds, 0) * 5000 + 60_000;
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      const report = JSON.parse(await unreal.value<string>(projectId, STUDIO_TOOLSET, 'input_script_result')) as ScriptReport;
      if (report.state !== 'running') return report;
      if (Date.now() > deadline) return { ...report, state: 'failed', error: 'The controls did not finish in time.' };
    }
  };

  return [
    defineTool({
      name: 'unreal_start',
      group: 'unreal',
      description:
        'Open Unreal Editor for this project with the studio tools connected (creates the Unreal project the first time). The first start can take several minutes.',
      input: { wait_seconds: waitSeconds },
      async handler(args, context) {
        await unreal.start(context.projectId);
        await unreal.waitUntilReady(context.projectId, (args.wait_seconds ?? 40) * 1000);
        return describeStatus(context.projectId);
      },
    }),
    defineTool({
      name: 'unreal_status',
      group: 'unreal',
      readOnly: true,
      description: 'Whether Unreal Editor is stopped, starting or ready. With wait_seconds it waits for it to become ready.',
      input: { wait_seconds: waitSeconds },
      async handler(args, context) {
        await unreal.waitUntilReady(context.projectId, (args.wait_seconds ?? 0) * 1000);
        return describeStatus(context.projectId);
      },
    }),
    defineTool({
      name: 'unreal_stop',
      group: 'unreal',
      description: 'Save everything and close the Unreal Editor the studio opened.',
      input: {},
      async handler(_args, context) {
        await unreal.stop(context.projectId);
        return json({ stopped: true });
      },
    }),
    defineTool({
      name: 'unreal_toolsets',
      group: 'unreal',
      readOnly: true,
      description: 'List the editor toolsets Unreal offers (actors, assets, Blueprints, materials, levels, UI, Niagara, play-in-editor, logs and more).',
      input: {},
      handler: async (_args, context) => unpackImages(await unreal.listToolsets(context.projectId)),
    }),
    defineTool({
      name: 'unreal_describe_toolset',
      group: 'unreal',
      readOnly: true,
      description: 'Show the tools of one Unreal toolset with their argument schemas. Do this before calling them.',
      input: { toolset: toolsetName },
      handler: async (args, context) => unpackImages(await unreal.describeToolset(context.projectId, args.toolset)),
    }),
    defineTool({
      name: 'unreal_call',
      group: 'unreal',
      description: 'Call a tool in an Unreal toolset. Object references are passed as {"refPath": "..."}. Units are centimetres, Z is up.',
      input: {
        toolset: toolsetName,
        tool: z.string().min(1).max(200),
        arguments: z.record(z.string(), z.unknown()).optional(),
      },
      handler: async (args, context) => unpackImages(await unreal.call(context.projectId, args.toolset, args.tool, args.arguments ?? {})),
    }),
    defineTool({
      name: 'unreal_import_asset',
      group: 'unreal',
      description:
        'Import a studio asset (exported FBX from the asset database) into Unreal with correct scale, materials from baked textures, collision and LODs, then verify its size.',
      input: {
        assetId: z.string().max(80),
        folder: z.string().max(200).regex(/^\/Game\/[A-Za-z0-9_/]+$/).optional().describe('Default /Game/Studio/<AssetName>.'),
      },
      async handler(args, context): Promise<ToolResult> {
        const project = await projects.get(context.projectId);
        const asset = project.assets.find((a) => a.id === args.assetId);
        if (!asset) throw new Error(`Unknown asset: ${args.assetId}. Call project_get to list assets.`);
        if (unreal.status(context.projectId).attached) {
          throw new Error('This import tool exists only in an editor the studio started. Use Unreal’s StaticMeshTools or SkeletalMeshTools instead.');
        }
        const plan = planImport(asset, project.directory, args.folder);
        const raw = await unreal.value<string>(context.projectId, STUDIO_TOOLSET, 'import_model', {
          source_file: plan.fbx,
          folder: plan.folder,
          name: plan.name,
          skeletal: plan.skeletal,
          textures_json: JSON.stringify(plan.textures),
        });
        const report = JSON.parse(raw) as { mesh: string; size_cm: number[]; animations?: unknown[]; collision_shapes?: number };
        const problems = [sizeMismatch(String(asset.technical?.stats.dimensions_m ?? ''), report.size_cm, plan.skeletal)];
        if (!plan.skeletal && !report.collision_shapes) problems.push('The mesh has no collision.');
        const expected = (asset.technical?.stats.animations as unknown as string[] | undefined) ?? [];
        if (plan.skeletal && (report.animations?.length ?? 0) < expected.length) {
          problems.push(`Expected ${expected.length} animation(s), Unreal received ${report.animations?.length ?? 0}.`);
        }
        const failed = problems.filter(Boolean);
        await projects.log(
          context.projectId,
          context.actor,
          failed.length ? `Import of "${asset.name}" has problems: ${failed.join(' ')}` : `Imported "${asset.name}" into Unreal at ${report.mesh}.`,
          failed.length ? 'error' : 'info',
        );
        return { ...json({ ...report, problems: failed }), isError: failed.length > 0 };
      },
    }),
    defineTool({
      name: 'unreal_create_player',
      group: 'unreal',
      description:
        'Create a working player character (move, look, jump, sprint, interact with keyboard, mouse and gamepad), a game mode and the BP_Interactable base class, and use them in the open level. Existing player assets are kept, so call it again for each new level.',
      input: { perspective: z.enum(['first_person', 'third_person']) },
      async handler(args, context) {
        needsStudioEditor(context.projectId);
        const raw = await unreal.value<string>(context.projectId, STUDIO_TOOLSET, 'create_player', {
          third_person: args.perspective === 'third_person',
        });
        await projects.log(context.projectId, context.actor, 'Set up the player character in Unreal.', 'info');
        return json(JSON.parse(raw));
      },
    }),
    defineTool({
      name: 'unreal_screenshot',
      group: 'unreal',
      readOnly: true,
      description: 'Picture of the level from the editor camera, or from a position you give (centimetres and degrees).',
      input: { location: vector.optional(), rotation: rotator.optional() },
      async handler(args, context) {
        // Unreal requires both arguments, so the editor camera supplies whatever was not given.
        const camera = await unreal.value<{ location: unknown; rotation: unknown }>(context.projectId, APP, 'GetCameraTransform');
        return unpackImages(
          await unreal.call(context.projectId, APP, 'CaptureViewport', {
            captureTransform: {
              location: args.location ?? camera.location,
              rotation: args.rotation ?? camera.rotation,
              scale: { x: 1, y: 1, z: 1 },
            },
            annotations: defaultAnnotations,
            bShowUI: false,
          }),
        );
      },
    }),
    defineTool({
      name: 'unreal_play_test',
      group: 'unreal',
      description:
        'Play the game in the editor. Give steps to press controls (they are injected as input actions, so the player really moves) and get the player’s position and view before and after each step; watch lists actor labels whose position, rotation and visibility are reported too. Returns a picture from the end of the test and new errors from the log.',
      input: {
        seconds: z.number().int().min(1).max(120).optional().describe('How long to let the game settle before the picture or the first step.'),
        steps: z.array(playStep).min(1).max(200).optional(),
        watch: z.array(z.string().min(1).max(200)).max(50).optional(),
      },
      async handler(args, context): Promise<ToolResult> {
        const id = context.projectId;
        if (args.steps) needsStudioEditor(id);
        const logPattern = 'Error:|Warning: .*Blueprint|Accessed None';
        const readLog = () => unreal.value<string[]>(id, LOGS, 'GetLogEntries', { category: '', pattern: logPattern, maxEntries: 200 });
        const before = new Set(await readLog());
        await unreal.value(id, APP, 'StartPIE', {
          // A separate window shows only the game. Playing inside the editor's viewport lets other
          // editor windows cover the picture.
          options: { bSimulate: false, playMode: 'PlayMode_InEditorFloating', warmupSeconds: args.seconds ?? (args.steps ? 3 : 5) },
        });
        try {
          const running = await unreal.value<boolean>(id, APP, 'IsPIERunning');
          const controls = running && args.steps ? await runScript(id, args.steps, args.watch ?? []) : undefined;
          const picture = unpackImages(await unreal.call(id, APP, 'CaptureEditorImage'));
          const errors = (await readLog()).filter((line) => !before.has(line)).slice(0, 60);
          return {
            content: [
              { type: 'text', text: JSON.stringify({ ran: running, controls, newErrors: errors }, null, 1) },
              ...picture.content.filter((c) => c.type === 'image'),
            ],
            isError: !running || errors.some((e) => e.includes('Error:')) || (controls !== undefined && controls.state !== 'done'),
          };
        } finally {
          if (args.steps) await unreal.value(id, STUDIO_TOOLSET, 'stop_input_script').catch(() => undefined);
          await unreal.value(id, APP, 'StopPIE');
        }
      },
    }),
    defineTool({
      name: 'unreal_package',
      group: 'unreal',
      description: 'Package the game as a Windows build in the project’s builds folder. Runs in the background; poll with unreal_package_status.',
      input: { configuration: z.enum(['Development', 'Shipping']).optional(), wait_seconds: waitSeconds },
      async handler(args, context) {
        await packager.start(context.projectId, args.configuration);
        const status = await packager.wait(context.projectId, (args.wait_seconds ?? 30) * 1000);
        return { ...json(status), isError: status.state === 'failed' };
      },
    }),
    defineTool({
      name: 'unreal_package_status',
      group: 'unreal',
      readOnly: true,
      description: 'State of the Windows build. With wait_seconds it waits for packaging to end.',
      input: { wait_seconds: waitSeconds },
      async handler(args, context) {
        const status = await packager.wait(context.projectId, (args.wait_seconds ?? 0) * 1000);
        return { ...json(status), isError: status.state === 'failed' };
      },
    }),
    defineTool({
      name: 'unreal_check_build',
      group: 'unreal',
      description: 'Start the packaged game off screen, confirm it loads and stays running, then close it. This is a launch check, not a play-through.',
      input: {},
      async handler(_args, context) {
        const directory = await projects.directory(context.projectId);
        const { executable, state } = packager.status(context.projectId);
        if (state !== 'succeeded') throw new Error('Package the game first with unreal_package.');
        const report = await checkBuildLaunches(executable, path.join(directory, 'builds', 'launch-check.log'));
        await projects.log(
          context.projectId,
          context.actor,
          report.started ? 'The packaged game started and loaded.' : `The packaged game failed to start: ${report.problems.join(' ')}`,
          report.started ? 'info' : 'error',
        );
        return { ...json(report), isError: !report.started };
      },
    }),
  ];
}
