// For AI clients that can only start local (stdio) MCP servers: forwards every message to the
// running studio. Needs GAMEGEM_MCP_URL and GAMEGEM_MCP_TOKEN. TurboMesh must be open.
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const url = process.env.GAMEGEM_MCP_URL;
const token = process.env.GAMEGEM_MCP_TOKEN;
if (!url || !token) {
  console.error('Set GAMEGEM_MCP_URL and GAMEGEM_MCP_TOKEN (copy them from TurboMesh, Settings).');
  process.exit(1);
}
const target = new URL(url);
if (target.hostname !== '127.0.0.1' && target.hostname !== 'localhost') {
  console.error('TurboMesh only accepts connections from this computer.');
  process.exit(1);
}

const local = new StdioServerTransport();
const studio = new StreamableHTTPClientTransport(target, { requestInit: { headers: { Authorization: `Bearer ${token}` } } });

local.onmessage = (message) => {
  studio.send(message).catch((error) => {
    console.error(`TurboMesh did not answer: ${error.message}`);
    if (message.id !== undefined && message.method) {
      void local.send({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32000, message: `TurboMesh is not reachable. Open it and turn on outside connections. ${error.message}` },
      });
    }
  });
};
studio.onmessage = (message) => void local.send(message);
studio.onerror = (error) => console.error(error.message);
process.stdin.on('end', () => void studio.close().finally(() => process.exit(0)));

await studio.start();
await local.start();
