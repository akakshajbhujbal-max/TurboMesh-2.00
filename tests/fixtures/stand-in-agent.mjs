// A stand-in for the three agent CLIs. It speaks each one's output protocol and uses the studio's
// MCP server exactly as configured by the adapter, so the adapters are tested end to end without a
// language model. It proves nothing about the real programs' behaviour.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const option = (name) => args[args.indexOf(name) + 1];

if (args.includes('--version')) {
  console.log('9.9.9 (stand-in)');
  process.exit(0);
}

async function useStudio(url, headers) {
  const client = new Client({ name: 'stand-in', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  const reply = await client.callTool({ name: 'project_log', arguments: { message: 'Hello from the stand-in agent', level: 'info' } });
  const tools = (await client.listTools()).tools.map((t) => t.name);
  await client.close();
  return { text: reply.content[0].text, tools };
}

async function stdinText() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

if (args[0] === 'acp') {
  let servers = [];
  const pending = new Map();
  let nextId = 100;
  const ask = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      out({ jsonrpc: '2.0', id, method, params });
    });
  createInterface({ input: process.stdin }).on('line', async (line) => {
    const rpc = JSON.parse(line);
    const answer = (result) => out({ jsonrpc: '2.0', id: rpc.id, result });
    const update = (value) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-1', update: value } });
    if (!rpc.method) return pending.get(rpc.id)?.(rpc.result);
    if (rpc.method === 'initialize') answer({ protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } });
    else if (rpc.method === 'session/new') {
      servers = rpc.params.mcpServers;
      answer({ sessionId: 'acp-1' });
    } else if (rpc.method === 'session/prompt') {
      const [server] = servers;
      const used = await useStudio(server.url, Object.fromEntries(server.headers.map((h) => [h.name, h.value])));
      const permission = await ask('session/request_permission', {
        sessionId: 'acp-1',
        toolCall: { toolCallId: 't2', title: 'rm -rf', kind: 'execute' },
        options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }],
      });
      update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'gamegem: project_log', rawInput: {} });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: used.text });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `shell ${permission.outcome.optionId}; ` } });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } });
      answer({ stopReason: 'end_turn' });
    }
  });
} else if (args[0] === 'exec') {
  const config = Object.fromEntries(args.flatMap((a, i) => (a === '-c' ? [args[i + 1].split(/=(.*)/s).slice(0, 2)] : [])));
  const url = JSON.parse(config['mcp_servers.gamegem.url']);
  const token = process.env[JSON.parse(config['mcp_servers.gamegem.bearer_token_env_var'])];
  await stdinText();
  out({ type: 'thread.started', thread_id: 'thread-1' });
  const used = await useStudio(url, { Authorization: `Bearer ${token}` });
  const call = { id: 'item_1', type: 'mcp_tool_call', server: 'gamegem', tool: 'project_log', arguments: {} };
  out({ type: 'item.started', item: { ...call, status: 'in_progress' } });
  out({ type: 'item.completed', item: { ...call, status: 'completed', result: { content: [{ type: 'text', text: used.text }] } } });
  out({ type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: 'done' } });
  out({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 2 } });
} else {
  const prompt = await stdinText();
  const config = JSON.parse(readFileSync(option('--mcp-config'), 'utf8')).mcpServers.gamegem;
  out({ type: 'system', subtype: 'init', session_id: args.includes('--resume') ? option('--resume') : 'session-1', mcp_servers: [{ name: 'gamegem', status: 'connected' }] });
  if (prompt.includes('PLEASE HANG')) await new Promise(() => setInterval(() => {}, 1000));
  if (prompt.includes('PLEASE CRASH')) {
    console.error('stand-in crashed on purpose');
    process.exit(7);
  }
  const used = await useStudio(config.url, config.headers);
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__gamegem__project_log', input: {} }] } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: used.text }] }] } });
  out({ type: 'assistant', message: { content: [{ type: 'text', text: `tools: ${used.tools.join(',')}` }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 'session-1', permission_denials: [] });
}
