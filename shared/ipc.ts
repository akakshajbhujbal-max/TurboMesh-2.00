/**
 * The only channels the interface may call. Each has a zod schema for its arguments, which the
 * main process applies before doing anything.
 */
import { z } from 'zod';
import { AGENT_IDS, CLIENT_KINDS, GAME_LENGTHS, GUIDANCE_MODES, MODEL_QUALITIES, PROJECT_KINDS, SECRET_NAMES } from './types';
import type {
  Asset,
  ClaudeDesktopStatus,
  ModelTemplate,
  Environment,
  GameBuild,
  McpInfo,
  Overview,
  PackageStatus,
  PendingQuestion,
  PlayStatus,
  ProjectDetail,
  ProjectFile,
  RemoteStatus,
  Run,
  SecretStatus,
  Settings,
  StampedAgentEvent,
  StudioEvent,
  UnrealStatus,
} from './types';

const id = z.string().regex(/^[a-z0-9-]{1,64}$/);
const questionId = z.string().regex(/^q_[a-f0-9]{16}$/);
const filePath = z.string().min(1).max(1024);
/** Model names are passed as command arguments, so they keep to a safe character set. */
const modelName = z.string().max(200).regex(/^[A-Za-z0-9._:/@+[\]-]*$/);

/** A key is sent to this address, so plain http is accepted only for this computer. */
export function isSafeEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

const baseUrl = z
  .string()
  .max(500)
  .refine((v) => v === '' || isSafeEndpoint(v), 'Use an https address, or http only for a server on this computer.');

export const settingsSchema = z.strictObject({
  projectsDir: filePath,
  activeAgent: z.enum(AGENT_IDS),
  guidance: z.enum(GUIDANCE_MODES),
  agents: z.record(
    z.enum(AGENT_IDS),
    z.strictObject({
      executable: z.string().max(1024),
      model: modelName,
      baseUrl,
    }),
  ),
  custom: z.strictObject({ apiFormat: z.enum(['openai', 'anthropic']), vision: z.boolean() }),
  remote: z.strictObject({
    enabled: z.boolean(),
    hostname: z
      .string()
      .max(253)
      .regex(/^$|^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Enter a name such as gem.yourdomain.com, without https://'),
    port: z.number().int().min(1024).max(65535),
    mode: z.enum(['managed', 'token']),
    allowBlenderPython: z.boolean(),
  }),
  permissions: z.strictObject({
    allowBlenderPython: z.boolean(),
    allowShell: z.boolean(),
    codexSandbox: z.enum(['read-only', 'workspace-write']),
  }),
  blender: z.strictObject({ executable: z.string().max(1024) }),
  unreal: z.strictObject({
    engineDir: z.string().max(1024),
    hidden: z.boolean(),
    attachUrl: z.union([
      z.literal(''),
      // Unreal's server grants full editor control, so only this computer is accepted.
      z.string().max(200).regex(/^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}\/[A-Za-z0-9/_-]*$/, 'Use an address such as http://127.0.0.1:8000/mcp'),
    ]),
    noticeAccepted: z.boolean(),
  }),
  external: z.strictObject({ enabled: z.boolean(), port: z.number().int().min(1024).max(65535) }),
});

export const ipcSchemas = {
  'overview:get': z.tuple([]),
  'environment:detect': z.tuple([z.boolean()]),
  'mcp:info': z.tuple([]),
  'settings:get': z.tuple([]),
  'settings:save': z.tuple([settingsSchema]),
  'dialog:pickFiles': z.tuple([]),
  'dialog:pickExecutable': z.tuple([]),
  'dialog:pickDirectory': z.tuple([]),
  'projects:create': z.tuple([
    z.strictObject({
      // Empty means "name it from the description".
      name: z.string().trim().max(80),
      prompt: z.string().trim().min(10).max(20000),
      attachments: z.array(filePath).max(20),
      kind: z.enum(PROJECT_KINDS),
      length: z.enum(GAME_LENGTHS),
      quality: z.enum(MODEL_QUALITIES),
    }),
  ]),
  'projects:setScope': z.tuple([id, z.strictObject({ length: z.enum(GAME_LENGTHS), quality: z.enum(MODEL_QUALITIES) })]),
  'assets:download': z.tuple([id, id, z.enum(['glb', 'fbx', 'package', 'file']), filePath.optional()]),
  'models:templates': z.tuple([id]),
  'models:pickImage': z.tuple([id]),
  'models:fromImage': z.tuple([
    id,
    z.strictObject({
      image: z.string().regex(/^references\/[^\\/]{1,200}\.(png|jpg|jpeg|webp|bmp|tga)$/i),
      method: z.enum(['inflate', 'revolve', 'relief']),
      height: z.number().min(0.05).max(20),
      depth: z.number().min(0.01).max(10),
      roundness: z.number().min(0).max(1),
      quality: z.enum(MODEL_QUALITIES),
      name: z.string().trim().min(1).max(60),
    }),
  ]),
  'models:generate': z.tuple([
    id,
    z.strictObject({
      template: z.string().regex(/^[a-z0-9_]{1,40}$/),
      params: z.record(z.string().max(40), z.union([z.number(), z.string().max(40)])),
      seed: z.number().int().min(0).max(999999),
      quality: z.enum(MODEL_QUALITIES),
      name: z.string().trim().min(1).max(60),
    }),
  ]),
  'projects:get': z.tuple([id]),
  'projects:delete': z.tuple([id]),
  'projects:openFolder': z.tuple([id]),
  'projects:addReferences': z.tuple([id]),
  'projects:files': z.tuple([id]),
  'projects:revealFile': z.tuple([id, filePath]),
  'assets:review': z.tuple([id, id, z.enum(['approved', 'changes_requested']), z.string().max(2000)]),
  'runs:list': z.tuple([id]),
  'runs:events': z.tuple([id, id]),
  'runs:start': z.tuple([
    z.strictObject({
      projectId: id,
      agentId: z.enum(AGENT_IDS),
      message: z.string().max(20000),
      resume: z.boolean(),
      untilDone: z.boolean(),
      // Empty or absent uses the model saved for this agent.
      model: modelName.optional(),
    }),
  ]),
  'runs:stop': z.tuple([id]),
  'questions:pending': z.tuple([id]),
  'questions:answer': z.tuple([questionId, z.string().trim().min(1).max(4000)]),
  'builds:list': z.tuple([id]),
  'builds:launch': z.tuple([id, filePath]),
  'unreal:status': z.tuple([id]),
  'unreal:open': z.tuple([id]),
  'unreal:close': z.tuple([id]),
  'unreal:package': z.tuple([id]),
  'unreal:checkBuild': z.tuple([id]),
  'player:status': z.tuple([]),
  'player:start': z.tuple([
    z.strictObject({ projectId: id, source: z.enum(['project', 'build']), buildPath: filePath.nullable(), lockMouse: z.boolean() }),
  ]),
  'player:stop': z.tuple([]),
  'player:focus': z.tuple([]),
  // The play area inside the studio window, in page pixels. Null while it is not visible.
  'player:area': z.tuple([
    z
      .strictObject({
        x: z.number().min(0).max(20000),
        y: z.number().min(0).max(20000),
        width: z.number().min(160).max(20000),
        height: z.number().min(90).max(20000),
      })
      .nullable(),
  ]),
  'secrets:status': z.tuple([]),
  // An empty value removes the secret.
  'secrets:set': z.tuple([z.enum(SECRET_NAMES), z.string().max(4000).regex(/^[\x21-\x7e]*$/, 'A key contains no spaces or special characters.')]),
  'models:list': z.tuple([z.enum(['claude', 'codex', 'custom'])]),
  'agents:select': z.tuple([z.enum(AGENT_IDS), modelName]),
  'remote:status': z.tuple([]),
  'remote:setup': z.tuple([]),
  'remote:stop': z.tuple([]),
  'remote:test': z.tuple([]),
  'remote:revokeAll': z.tuple([]),
  'claudeDesktop:status': z.tuple([]),
  'claudeDesktop:install': z.tuple([]),
  'claudeDesktop:remove': z.tuple([]),
  'external:copy': z.tuple([z.enum(CLIENT_KINDS)]),
  'external:newToken': z.tuple([]),
} as const;

export type IpcChannel = keyof typeof ipcSchemas;

export interface IpcResults {
  'overview:get': Overview;
  'environment:detect': Environment;
  'mcp:info': McpInfo;
  'settings:get': Settings;
  'settings:save': Settings;
  'dialog:pickFiles': string[];
  'dialog:pickExecutable': string | null;
  'dialog:pickDirectory': string | null;
  'projects:create': ProjectDetail;
  'projects:setScope': ProjectDetail;
  'assets:download': string | null;
  'models:templates': ModelTemplate[];
  'models:pickImage': string | null;
  'models:fromImage': Asset;
  'models:generate': Asset;
  'projects:get': ProjectDetail;
  'projects:delete': boolean;
  'projects:openFolder': void;
  'projects:addReferences': ProjectDetail;
  'projects:files': ProjectFile[];
  'projects:revealFile': void;
  'assets:review': ProjectDetail;
  'runs:list': Run[];
  'runs:events': StampedAgentEvent[];
  'runs:start': Run;
  'runs:stop': void;
  'questions:pending': PendingQuestion[];
  /** False when the question had already been answered, cancelled or timed out. */
  'questions:answer': boolean;
  'builds:list': GameBuild[];
  'builds:launch': void;
  'unreal:status': { editor: UnrealStatus; packaging: PackageStatus };
  'unreal:open': UnrealStatus;
  'unreal:close': void;
  'unreal:package': PackageStatus;
  'unreal:checkBuild': { started: boolean; mapLoaded: boolean; problems: string[]; logFile: string };
  'player:status': PlayStatus;
  'player:start': PlayStatus;
  'player:stop': void;
  'player:focus': void;
  'player:area': void;
  'secrets:status': SecretStatus;
  'secrets:set': SecretStatus;
  'models:list': string[];
  'agents:select': Settings;
  'remote:status': RemoteStatus;
  'remote:setup': RemoteStatus;
  'remote:stop': RemoteStatus;
  'remote:test': { ok: boolean; detail: string };
  'remote:revokeAll': RemoteStatus;
  'claudeDesktop:status': ClaudeDesktopStatus;
  'claudeDesktop:install': ClaudeDesktopStatus;
  'claudeDesktop:remove': ClaudeDesktopStatus;
  'external:copy': void;
  'external:newToken': void;
}

export type IpcArgs<C extends IpcChannel> = z.input<(typeof ipcSchemas)[C]>;

export type IpcReply<T> = { ok: true; value: T } | { ok: false; error: string };

export interface StudioBridge {
  invoke<C extends IpcChannel>(channel: C, ...args: IpcArgs<C>): Promise<IpcReply<IpcResults[C]>>;
  onEvent(listener: (event: StudioEvent) => void): () => void;
}

