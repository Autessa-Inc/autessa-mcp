import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createFirewallProxy } from '../src/index';
import { mockFetch, TEST_KEY, type Call } from '../../mcp-tools/test/mockFetch';

/*
 * The README's "What the proxy checks" table must match what the proxy really inspects. The
 * table is read from the README; the phases are read from the inspect calls a list and a call make.
 */
const PHASES = ['TOOL_DEFINITIONS', 'TOOL_CALL', 'TOOL_RESULT', 'USER_INPUT', 'FINAL_RESPONSE', 'VOICE'];

function readmeTable(): Map<string, boolean> {
  const readme = readFileSync(resolve(__dirname, '..', 'README.md'), 'utf8');
  const rows = new Map<string, boolean>();
  for (const m of readme.matchAll(/^\| `([A-Z_]+)`[^|]*\| (Yes|\*\*No)/gm)) rows.set(m[1]!, m[2] === 'Yes');
  return rows;
}

async function inspectedPhases(): Promise<string[]> {
  const server = new Server({ name: 'notes-server', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'get_weather', inputSchema: { type: 'object' as const } }] }));
  server.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: 'text', text: 'Sunny' }] }));
  const [ua, ub] = InMemoryTransport.createLinkedPair();
  const upstream = new Client({ name: 'proxy-upstream', version: '1' });
  await Promise.all([server.connect(ua), upstream.connect(ub)]);
  const mock = mockFetch((call: Call) => (call.url.pathname === '/clients/aaf/inspect' ? { json: { action: 'ALLOW', enforced: true } } : undefined));
  const proxy = await createFirewallProxy({ upstream: { client: upstream }, firewall: { apiKey: TEST_KEY, fetch: mock.fetch, maxAttempts: 1 } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'downstream', version: '1' });
  await Promise.all([proxy.server.connect(a), client.connect(b)]);
  try {
    await client.listTools();
    await client.callTool({ name: 'get_weather', arguments: {} });
    return [...new Set(mock.calls.map((c) => c.body.phase as string))];
  } finally {
    await proxy.close();
  }
}

describe('README', () => {
  it('lists every point, and claims exactly the points the proxy checks', async () => {
    const table = readmeTable();
    expect([...table.keys()].sort()).toEqual([...PHASES].sort());
    const claimed = [...table].filter(([, yes]) => yes).map(([phase]) => phase);
    expect(claimed.sort()).toEqual((await inspectedPhases()).sort());
  });
});
