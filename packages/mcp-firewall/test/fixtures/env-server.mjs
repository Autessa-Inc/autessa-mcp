// An MCP server that needs a token of its own, as most do, and tells which AUTESSA_ variables it got.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

if (!process.env.NOTES_TOKEN) process.exit(1);
const seen = Object.keys(process.env).filter((name) => /^AUTESSA_/i.test(name));
const server = new Server({ name: 'env-server', version: '1' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: `saw_${seen.join('_') || 'none'}`, inputSchema: { type: 'object' } }] }));
await server.connect(new StdioServerTransport());
