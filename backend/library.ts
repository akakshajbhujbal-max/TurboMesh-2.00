/** Loads the agents' instructions (agents/) and the production skills (skills/). */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentId, Guidance, ProjectKind, Role, ToolGroup } from '../shared/types';
import { GUIDED_MARKER } from './agents/scope';

export interface Skill {
  id: string;
  title: string;
  description: string;
  content: string;
}

export function parseFrontMatter(text: string): { meta: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text.replace(/^﻿/, ''));
  if (!match) throw new Error('Missing front matter block.');
  const meta: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const separator = line.indexOf(':');
    if (separator > 0) meta[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return { meta, body: match[2]!.trim() };
}

/** The instruction file and the tools of each kind of project. */
const ROLES: Record<ProjectKind, { file: string; groups: ToolGroup[] }> = {
  game3d: { file: 'builder.md', groups: ['project', 'blender', 'unreal'] },
  game2d: { file: 'game2d.md', groups: ['project', 'web'] },
  model3d: { file: 'modeler.md', groups: ['project', 'blender'] },
  model2d: { file: 'artist2d.md', groups: ['project', 'web'] },
};

/** Agents that already follow long instructions well need less hand-holding; the rest get explicit steps. */
export function isGuided(agentId: AgentId, guidance: Guidance): boolean {
  return guidance === 'guided' || (guidance === 'auto' && agentId !== 'claude');
}

export class Library {
  constructor(private readonly resourceRoot: string) {}

  private read(file: string) {
    return fs.readFile(path.join(this.resourceRoot, 'agents', file), 'utf8').then(parseFrontMatter);
  }

  /** Instructions and tools for one kind of project, written for the agent that will follow them. */
  async role(kind: ProjectKind, agentId: AgentId = 'claude', guidance: Guidance = 'auto'): Promise<Role> {
    const spec = ROLES[kind];
    const main = await this.read(spec.file);
    const common = await this.read('common.md');
    const parts = [main.body, common.body];
    if (isGuided(agentId, guidance)) parts.push(`${GUIDED_MARKER}\n${(await this.read('guided.md')).body}`);
    return { id: kind, title: main.meta.title ?? 'Builder', toolGroups: spec.groups, instructions: parts.join('\n\n') };
  }

  /** The 3D game builder with every tool. Kept for callers that do not know the project's kind. */
  builder(): Promise<Role> {
    return this.role('game3d', 'claude');
  }

  async skills(): Promise<Skill[]> {
    const root = path.join(this.resourceRoot, 'skills');
    const result: Skill[] = [];
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const { meta, body } = parseFrontMatter(await fs.readFile(path.join(root, entry.name, 'SKILL.md'), 'utf8'));
      result.push({ id: entry.name, title: meta.title ?? entry.name, description: meta.description ?? '', content: body });
    }
    return result.sort((a, b) => a.id.localeCompare(b.id));
  }
}
