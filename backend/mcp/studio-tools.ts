/**
 * Extra tools for AI clients the user runs outside the studio. Runs started by the studio are
 * already bound to one project, so they never see these.
 */
import { z } from 'zod';
import type { Library } from '../library';
import type { ProjectStore } from '../projects';
import { defineTool, json, type StudioTool } from './tool';

export function studioTools(projects: ProjectStore, library: Library, selected: () => void): StudioTool[] {
  return [
    defineTool({
      name: 'studio_list_projects',
      group: 'studio',
      readOnly: true,
      needsProject: false,
      description: 'List the game projects. Start here, then call studio_open_project.',
      input: {},
      async handler(_args, context) {
        const list = await projects.list();
        return json({
          open_project: context.projectId || null,
          projects: list.map((p) => ({ projectId: p.id, name: p.name, brief: p.prompt.slice(0, 300), stage: p.stage })),
        });
      },
    }),
    defineTool({
      name: 'studio_open_project',
      group: 'studio',
      needsProject: false,
      description: 'Choose the project that the project, Blender and Unreal tools work on.',
      input: { projectId: z.string().max(80) },
      async handler(args, context) {
        const project = await projects.meta(args.projectId);
        context.projectId = project.id;
        selected();
        await projects.log(project.id, context.actor, 'Opened the project from an outside AI client.');
        return json({ open_project: project.id, name: project.name, next: 'Call project_get.' });
      },
    }),
    defineTool({
      name: 'studio_create_project',
      group: 'studio',
      needsProject: false,
      description: 'Create a new game project from a description and open it.',
      input: { name: z.string().trim().min(1).max(80), brief: z.string().trim().min(10).max(20000) },
      async handler(args, context) {
        const project = await projects.create({ name: args.name, prompt: args.brief, attachments: [] });
        context.projectId = project.id;
        selected();
        return json({ open_project: project.id, name: project.name, directory: project.directory });
      },
    }),
    defineTool({
      name: 'studio_read_guide',
      group: 'studio',
      readOnly: true,
      needsProject: false,
      description: 'Read how to build a game in this studio. Do this before working.',
      input: {},
      async handler() {
        return { content: [{ type: 'text', text: (await library.builder()).instructions }] };
      },
    }),
  ];
}
