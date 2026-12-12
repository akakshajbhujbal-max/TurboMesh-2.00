import type { z } from 'zod';
import type { AgentEvent, Role, ToolGroup } from '../../shared/types';

export interface ToolContext {
  projectId: string;
  role: Role;
  runId: string;
  /** Name recorded in the activity log. */
  actor: string;
  /** False when this caller may not run code on the computer (an internet client without permission). */
  allowCode?: boolean;
  /** Adds an entry to this run's chat. Absent for callers that have no chat, such as outside clients. */
  emit?(event: AgentEvent): void;
}

export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
}

export interface StudioTool {
  name: string;
  group: ToolGroup;
  description: string;
  input: z.ZodRawShape;
  readOnly?: boolean;
  /** False for tools that work before any project is open. Default true. */
  needsProject?: boolean;
  /** Hidden from agents when this returns false. */
  enabled?(context: ToolContext): Promise<boolean>;
  handler(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult>;
}

/** Declares a tool with arguments typed from its zod shape. */
export function defineTool<S extends z.ZodRawShape>(
  tool: Omit<StudioTool, 'input' | 'handler'> & {
    input: S;
    handler(args: z.output<z.ZodObject<S>>, context: ToolContext): Promise<ToolResult>;
  },
): StudioTool {
  return tool as unknown as StudioTool;
}

export function json(value: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 1) }] };
}
