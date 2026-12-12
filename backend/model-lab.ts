/**
 * Builds a 3D model with no agent: a built-in recipe makes a dense, unwrapped mesh, the studio bakes
 * its materials, validates it, exports it and records it as an asset. The same checks as any asset.
 */
import path from 'node:path';
import type { Asset, ModelQuality, ModelTemplate, ValidationReport } from '../shared/types';
import type { BlenderManager } from '../integrations/blender/worker';
import { resolveInside } from './files';
import type { ProjectStore } from './projects';

export interface GenerateInput {
  template: string;
  params: Record<string, number | string>;
  seed: number;
  quality: ModelQuality;
  name: string;
}

interface BuildReply {
  object: string;
  category: Asset['category'];
  triangles: number;
}

interface ExportReply {
  exported: boolean;
  name: string;
  category: Asset['category'];
  files: Asset['files'];
  validation: ValidationReport;
  round_trip?: { passed: boolean; mismatches: string[] } & Record<string, unknown>;
}

export interface ImageInput {
  /** Path inside the project, for example references/bottle.png. */
  image: string;
  method: 'inflate' | 'revolve' | 'relief';
  height: number;
  depth: number;
  roundness: number;
  quality: ModelQuality;
  name: string;
}

export class ModelLab {
  constructor(
    private readonly blender: BlenderManager,
    private readonly projects: ProjectStore,
  ) {}

  templates(projectId: string): Promise<ModelTemplate[]> {
    return this.blender.request<ModelTemplate[]>(projectId, 'procedural_templates');
  }

  async generate(projectId: string, input: GenerateInput, actor = 'You'): Promise<Asset> {
    const built = await this.blender.request<BuildReply>(projectId, 'procedural_build', {
      template: input.template,
      params: input.params,
      seed: input.seed,
      quality: input.quality,
      name: input.name,
      bake: true,
    });
    const exported = await this.blender.request<ExportReply>(projectId, 'export_asset', {
      name: input.name,
      category: built.category,
      objects: [built.object],
      format: 'fbx',
      quality: input.quality,
    });
    if (!exported.exported) {
      const errors = exported.validation.issues.filter((i) => i.severity === 'error').map((i) => i.message);
      throw new Error(`The model did not pass its checks: ${errors.join('; ') || 'unknown problem'}`);
    }
    if (!exported.round_trip?.passed) {
      throw new Error(`The exported file lost data: ${exported.round_trip?.mismatches.join('; ')}`);
    }
    const asset = await this.projects.saveAsset(
      projectId,
      {
        name: exported.name,
        category: exported.category,
        files: exported.files,
        technical: exported.validation,
        roundTrip: exported.round_trip,
        recipe: { template: input.template, params: input.params, seed: input.seed, quality: input.quality },
      },
      actor,
    );
    await this.projects.log(projectId, actor, `Built "${asset.name}" from the ${input.template} recipe (${built.triangles.toLocaleString()} triangles).`);
    return asset;
  }

  /** Builds a model from a picture with classic geometry (no AI model), checks it, exports it and records it. */
  async fromImage(projectId: string, input: ImageInput, actor = 'You'): Promise<Asset> {
    const directory = await this.projects.directory(projectId);
    const file = resolveInside(directory, input.image);
    const built = await this.blender.request<BuildReply>(projectId, 'image_model', {
      image: file,
      method: input.method,
      name: input.name,
      height: input.height,
      depth: input.depth,
      roundness: input.roundness,
      quality: input.quality,
      bake: true,
    });
    const exported = await this.blender.request<ExportReply>(projectId, 'export_asset', {
      name: input.name,
      category: built.category,
      objects: [built.object],
      format: 'fbx',
      quality: input.quality,
    });
    if (!exported.exported) {
      const errors = exported.validation.issues.filter((i) => i.severity === 'error').map((i) => i.message);
      throw new Error(`The model did not pass its checks: ${errors.join('; ') || 'unknown problem'}`);
    }
    if (!exported.round_trip?.passed) throw new Error(`The exported file lost data: ${exported.round_trip?.mismatches.join('; ')}`);
    const asset = await this.projects.saveAsset(
      projectId,
      {
        name: exported.name,
        category: exported.category,
        files: exported.files,
        technical: exported.validation,
        roundTrip: exported.round_trip,
        origin: `From the picture ${path.basename(file)} (${input.method})`,
      },
      actor,
    );
    await this.projects.log(projectId, actor, `Built "${asset.name}" from ${path.basename(file)} by ${input.method} (${built.triangles.toLocaleString()} triangles).`);
    return asset;
  }
}