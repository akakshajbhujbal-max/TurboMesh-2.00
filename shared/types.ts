/** Domain types shared by the backend, the Electron main process and the interface. */

/** 'custom' is the studio's own client for any model server the user chooses. */
export const AGENT_IDS = ['claude', 'codex', 'hermes', 'custom'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

/**
 * The name of each agent, known without looking at this computer. The interface lists the agents
 * from this, so the choice can be made before (or without) the search for installed programs
 * finishing; what was found only adds a note beside the name.
 */
export const AGENT_NAMES: Record<AgentId, string> = {
  claude: 'Claude Code',
  codex: 'OpenAI Codex CLI',
  hermes: 'Hermes Agent',
  custom: 'Custom model',
};

/** What kind of work a task is. One agent does all of them. */
export const TASK_AREAS = [
  'story',
  'modeling',
  'animation',
  'environment',
  'gameplay',
  'audio',
  'interface',
  'testing',
  'packaging',
] as const;
export type TaskArea = (typeof TASK_AREAS)[number];
export type ApiFormat = 'openai' | 'anthropic';

/** Secrets are stored encrypted by Windows and are never sent to the interface. */
export const SECRET_NAMES = ['claude', 'codex', 'custom', 'cloudflare'] as const;
export type SecretName = (typeof SECRET_NAMES)[number];
export type SecretStatus = Record<SecretName, { saved: boolean; origin: string }>;

export interface RemoteStatus {
  enabled: boolean;
  /** Whether signed-in internet clients may run Python in Blender. */
  allowBlenderPython: boolean;
  /** Address to give the AI service. Empty until a hostname is set. */
  url: string;
  tunnel: { state: 'off' | 'working' | 'connected' | 'failed'; detail: string };
  cloudflared: ToolStatus;
  clients: { name: string; connectedAt: string; lastUsedAt: string | null }[];
  error: string;
}

export interface ClaudeDesktopStatus {
  configFile: string;
  installed: boolean;
  /** False when the saved entry no longer matches this studio's address or key. */
  current: boolean;
  error: string;
}

export type ToolGroup = 'project' | 'blender' | 'unreal' | 'studio' | 'web';

/** What a project makes. Games and models are separate: a model project never needs Unreal. */
export const PROJECT_KINDS = ['game3d', 'game2d', 'model3d', 'model2d'] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

/** How long a game should be. Guides the plan, so short games stay cheap and long ones get depth. */
export const GAME_LENGTHS = ['short', 'standard', 'long', 'epic'] as const;
export type GameLength = (typeof GAME_LENGTHS)[number];

/** Geometry density for 3D work. */
export const MODEL_QUALITIES = ['standard', 'high', 'ultra'] as const;
export type ModelQuality = (typeof MODEL_QUALITIES)[number];

/** How much hand-holding an agent's instructions give. Auto picks by agent. */
export const GUIDANCE_MODES = ['auto', 'compact', 'guided'] as const;
export type Guidance = (typeof GUIDANCE_MODES)[number];

/** The permissions and instructions of whoever is calling the studio's tools. */
export interface Role {
  id: string;
  title: string;
  toolGroups: ToolGroup[];
  instructions: string;
}

export type TaskStatus = 'pending' | 'in_progress' | 'blocked' | 'done' | 'failed';

export interface Task {
  id: string;
  title: string;
  area: TaskArea;
  /** Chapter or milestone this belongs to. Keeps long plans readable. */
  milestone?: string;
  description: string;
  dependsOn: string[];
  status: TaskStatus;
  notes: { at: string; by: string; text: string }[];
  artifacts: string[];
  createdAt: string;
  updatedAt: string;
}

export interface GameSpec {
  title: string;
  summary: string;
  genre: string;
  perspective: string;
  coreLoop: string;
  objective: string;
  characters: string[];
  environments: string[];
  props: string[];
  mechanics: string[];
  audio: string[];
  interface: string[];
  story: string;
  outOfScope: string[];
  updatedAt: string;
}

export const ASSET_CATEGORIES = [
  'character',
  'creature',
  'environment',
  'hard_surface',
  'prop',
  'furniture',
  'weapon',
  'clothing',
  'audio',
  'sprite',
  'other',
] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  object: string | null;
  message: string;
}

export interface ValidationReport {
  passed: boolean;
  category: string;
  issues: ValidationIssue[];
  stats: Record<string, number | string | string[] | boolean>;
  checkedAt: string;
}

export interface Asset {
  id: string;
  name: string;
  category: AssetCategory;
  /** Paths are relative to the project folder and use forward slashes. */
  files: { path: string; kind: 'model' | 'preview-model' | 'image' | 'audio' | 'texture' | 'other' }[];
  /** Technical production checks. Independent from how the asset looks. */
  technical: ValidationReport | null;
  roundTrip: Record<string, unknown> | null;
  /** Set when the studio built this from one of its own recipes, so it can be varied without an agent. */
  /** How the studio made it when no agent did, for example a picture and a method. */
  origin?: string;
  recipe?: { template: string; params: Record<string, number | string>; seed: number; quality: ModelQuality };
  /** Visual judgement, recorded separately from the technical checks. */
  visual: { status: 'not_reviewed' | 'approved' | 'changes_requested'; by: string; note: string };
  createdAt: string;
  updatedAt: string;
}

/** One adjustable setting of a procedural model template. */
export interface TemplateParam {
  key: string;
  label: string;
  type: 'number' | 'choice';
  min?: number;
  max?: number;
  step?: number;
  default: number | string;
  options?: string[];
}

/** A model the studio can build without any agent, from code that ships with it. */
export interface ModelTemplate {
  id: string;
  title: string;
  description: string;
  category: AssetCategory;
  params: TemplateParam[];
}

export interface ReferenceFile {
  name: string;
  path: string;
  bytes: number;
}

export interface ProjectMeta {
  id: string;
  name: string;
  slug: string;
  prompt: string;
  directory: string;
  createdAt: string;
  updatedAt: string;
  /** Last session id per agent, used to resume work. */
  sessions: Record<string, string>;
  kind: ProjectKind;
  length: GameLength;
  quality: ModelQuality;
}

export type ProjectStage = 'new' | 'planned' | 'in_production' | 'tasks_complete';

export interface ProjectSummary extends ProjectMeta {
  stage: ProjectStage;
  taskCounts: Record<TaskStatus, number>;
  assetCount: number;
}

export interface ProjectDetail extends ProjectSummary {
  spec: GameSpec | null;
  tasks: Task[];
  assets: Asset[];
  references: ReferenceFile[];
}

export interface ActivityEntry {
  at: string;
  projectId: string;
  actor: string;
  message: string;
  level: 'info' | 'warning' | 'error';
}

export type RunStatus = 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted';

export type AgentEvent =
  | { kind: 'prompt'; text: string }
  /** What the user typed for this pass. Shown as their chat message. */
  | { kind: 'user'; text: string }
  | { kind: 'session'; sessionId: string }
  | { kind: 'message'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'tool_start'; callId: string; name: string; input: string }
  | { kind: 'tool_end'; callId: string; name: string; output: string; isError: boolean }
  | { kind: 'notice'; text: string }
  /** The agent needs a decision from the person before it can continue. */
  | { kind: 'question'; id: string; text: string; options: string[] }
  /** The person's reply to a question, or the studio's note that nobody answered. */
  | { kind: 'answer'; id: string; text: string; answered: boolean }
  | { kind: 'error'; message: string }
  | { kind: 'result'; ok: boolean; text: string; usage: string };

/** A question an agent is waiting on right now. */
export interface PendingQuestion {
  id: string;
  projectId: string;
  runId: string;
  text: string;
  options: string[];
  askedAt: string;
  /** When the studio stops waiting and lets the agent continue on its own judgement. */
  expiresAt: string;
}

export type StampedAgentEvent = AgentEvent & { at: string };

export interface Run {
  id: string;
  projectId: string;
  agentId: AgentId;
  /** The model this run was started with. Empty means the agent's own default. */
  model?: string;
  /** The studio starts further runs by itself until the plan is finished. */
  untilDone: boolean;
  status: RunStatus;
  sessionId: string | null;
  startedAt: string;
  endedAt: string | null;
  error: string | null;
}

export interface Settings {
  projectsDir: string;
  activeAgent: AgentId;
  /** How explicit the instructions to the agent are. */
  guidance: Guidance;
  /** baseUrl is empty to use the agent's normal service. */
  agents: Record<AgentId, { executable: string; model: string; baseUrl: string }>;
  custom: { apiFormat: ApiFormat; vision: boolean };
  /** The HTTPS address for AI services on the internet, through the user's Cloudflare domain. */
  remote: {
    enabled: boolean;
    hostname: string;
    port: number;
    /** 'managed': the studio creates the tunnel. 'token': the user made it in Cloudflare's dashboard. */
    mode: 'managed' | 'token';
    allowBlenderPython: boolean;
  };
  permissions: {
    allowBlenderPython: boolean;
    allowShell: boolean;
    codexSandbox: 'read-only' | 'workspace-write';
  };
  blender: { executable: string };
  unreal: {
    engineDir: string;
    /** Run the editor without a window. */
    hidden: boolean;
    /** MCP address of an editor the user opened. Empty means the studio starts its own. */
    attachUrl: string;
    /** Set only after the user has seen Epic's notice about its MCP plugin. */
    noticeAccepted: boolean;
  };
  /** A fixed, permanent connection for AI clients the user runs outside the studio. */
  external: { enabled: boolean; port: number };
}

export interface UnrealStatus {
  state: 'stopped' | 'starting' | 'ready' | 'failed';
  detail: string;
  url: string;
  projectFile: string;
  startedAt: string | null;
  attached: boolean;
}

export interface PackageStatus {
  state: 'idle' | 'running' | 'succeeded' | 'failed';
  detail: string;
  startedAt: string | null;
  endedAt: string | null;
  executable: string;
}

export type PlaySource = 'project' | 'build';

export interface PlayStatus {
  state: 'stopped' | 'starting' | 'running' | 'failed';
  projectId: string;
  source: PlaySource | null;
  detail: string;
}

export const CLIENT_KINDS = ['claude-code', 'claude-desktop', 'codex', 'hermes', 'json'] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];

export interface ExternalAccess {
  enabled: boolean;
  /** Empty when outside clients cannot connect. */
  url: string;
  error: string;
  lastClient: string;
  lastRequestAt: string | null;
  projectId: string;
}

export interface ToolStatus {
  found: boolean;
  path: string;
  version: string;
  detail: string;
}

export interface AgentStatus extends ToolStatus {
  id: AgentId;
  name: string;
  /** Plain statement of how far this adapter has been tested. */
  support: string;
  /** Null when the studio has no way to check, or the program was not found. */
  signedIn: boolean | null;
  /** What to do when signedIn is false. Empty otherwise. */
  signInHelp: string;
}

export interface Environment {
  agents: AgentStatus[];
  blender: ToolStatus;
  unreal: ToolStatus;
  cppToolchain: ToolStatus;
  hardware: { os: string; cpu: string; threads: number; memoryGb: number; gpu: string };
  checkedAt: string;
}

export interface McpInfo {
  running: boolean;
  url: string;
  tools: { name: string; group: ToolGroup; description: string }[];
  external: ExternalAccess;
}

export interface Overview {
  projects: ProjectSummary[];
  activity: ActivityEntry[];
  runs: Run[];
}

export interface ProjectFile {
  path: string;
  bytes: number;
  group: 'models' | 'textures' | 'renders' | 'audio' | 'levels' | 'blueprints' | 'source' | 'documents' | 'other';
}

export interface GameBuild {
  path: string;
  name: string;
  bytes: number;
  modifiedAt: string;
}

export type StudioEvent =
  | { type: 'run-event'; runId: string; projectId: string; event: StampedAgentEvent }
  | { type: 'runs-changed'; projectId: string }
  | { type: 'project-changed'; projectId: string }
  | { type: 'unreal-changed'; projectId: string }
  | { type: 'player-changed'; projectId: string }
  /** A question was asked or answered, so the interface can show or clear its box. */
  | { type: 'questions-changed'; projectId: string };

