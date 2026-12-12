import { describe, expect, it } from 'vitest';
import { buildChat, liveStatus, toolTitle, workSummary } from '../desktop/renderer/chat-model';
import type { StampedAgentEvent } from '../shared/types';

const at = '2026-12-02T10:00:00.000Z';
const e = (event: Record<string, unknown>) => ({ at, ...event }) as StampedAgentEvent;

describe('chat model', () => {
  it('names tools in plain words and uses the script label', () => {
    expect(toolTitle('mcp__gamegem__blender_execute', JSON.stringify({ code: 'x', label: 'Modelling the lantern' }))).toBe('Modelling the lantern');
    expect(toolTitle('gamegem.blender_render_views', '{}')).toBe('Rendering views');
    expect(toolTitle('mcp__gamegem__project_update_task', JSON.stringify({ status: 'done' }))).toBe('Finishing a task');
    expect(toolTitle('mcp__gamegem__web_write_file', JSON.stringify({ path: 'game.js' }))).toBe('Writing game.js');
    expect(toolTitle('mcp__gamegem__something_new', '{}')).toBe('Something new');
  });

  it('shows messages as chat and folds tool calls into one work block', () => {
    const items = buildChat([
      {
        id: 'r1',
        status: 'running',
        events: [
          e({ kind: 'user', text: 'A small island game' }),
          e({ kind: 'message', text: 'Planning the game.' }),
          e({ kind: 'tool_start', callId: 'a', name: 'mcp__gamegem__project_next', input: '{}' }),
          e({ kind: 'tool_end', callId: 'a', name: 'mcp__gamegem__project_next', output: 'ok', isError: false }),
          e({ kind: 'tool_start', callId: 'b', name: 'mcp__gamegem__blender_execute', input: JSON.stringify({ label: 'Building the beacon' }) }),
        ],
      },
    ]);
    expect(items.map((i) => i.type)).toEqual(['user', 'assistant', 'work']);
    const work = items[2]!;
    expect(work.type === 'work' && work.steps.map((s) => s.status)).toEqual(['done', 'running']);
    expect(work.type === 'work' && work.live).toBe(true);
    expect(liveStatus(items)).toBe('Building the beacon');
  });

  it('keeps work blocks apart across messages and marks failures', () => {
    const items = buildChat([
      {
        id: 'r1',
        status: 'completed',
        events: [
          e({ kind: 'tool_start', callId: 'a', name: 'gamegem.blender_validate_asset', input: '{}' }),
          e({ kind: 'tool_end', callId: 'a', name: 'gamegem.blender_validate_asset', output: 'bad', isError: true }),
          e({ kind: 'message', text: 'Fixing it.' }),
          e({ kind: 'tool_start', callId: 'b', name: 'gamegem.blender_validate_asset', input: '{}' }),
          e({ kind: 'tool_end', callId: 'b', name: 'gamegem.blender_validate_asset', output: 'ok', isError: false }),
          e({ kind: 'result', ok: true, text: '', usage: '$0.10' }),
        ],
      },
    ]);
    expect(items.map((i) => i.type)).toEqual(['work', 'assistant', 'work', 'result']);
    const first = items[0]!;
    expect(first.type === 'work' && workSummary(first)).toContain('1 failed');
    expect(items.some((i) => i.type === 'work' && i.live)).toBe(false);
  });

  it('turns studio-started passes into a quiet divider and joins runs in order', () => {
    const items = buildChat([
      { id: 'r1', status: 'completed', events: [e({ kind: 'user', text: 'Make it' })] },
      { id: 'r2', status: 'running', events: [e({ kind: 'notice', text: 'Next pass started by the studio (3D game).' }), e({ kind: 'reasoning', text: 'thinking' })] },
    ]);
    expect(items.map((i) => i.type)).toEqual(['user', 'system', 'work']);
  });
});
