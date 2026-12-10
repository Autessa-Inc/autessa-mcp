import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { AddressInfo } from 'node:net';
import { originCheck, startHttpProxy } from '../src/index';
import { mockFetch, TEST_KEY } from '../../mcp-tools/test/mockFetch';

// The HTTP transport checks the Origin header (DNS-rebinding protection, per the MCP transport
// spec). No Origin (non-browser clients) and localhost origins are allowed; other origins only when listed.

async function upstream() {
  const server = new Server({ name: 'notes-server', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'get_weather', inputSchema: { type: 'object' as const } }] }));
  server.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: 'text', text: 'Sunny' }] }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'proxy-upstream', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'browser', version: '1' } },
};

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function serve(allowedOrigins?: string[]) {
  const mock = mockFetch((call) => (call.url.pathname === '/clients/aaf/inspect' ? { json: { action: 'ALLOW', enforced: true } } : undefined));
  const srv = await startHttpProxy({
    upstream: { client: await upstream() },
    firewall: { apiKey: TEST_KEY, fetch: mock.fetch, maxAttempts: 1 },
    port: 0,
    ...(allowedOrigins ? { allowedOrigins } : {}),
  });
  close = () => srv.close();
  const url = `http://127.0.0.1:${(srv.http.address() as AddressInfo).port}/mcp`;
  /** An initialize request as a browser page on `origin` would send it (no Origin: a non-browser client). */
  const initialize = (origin?: string) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(origin ? { origin } : {}) },
      body: JSON.stringify(INITIALIZE),
    });
  return { url, initialize, mock };
}

describe('HTTP proxy Origin check', () => {
  it('allows a request without an Origin header (non-browser clients), end to end', async () => {
    const { url } = await serve();
    const c = new Client({ name: 'cli', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(url)));
    expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['get_weather']);
    await c.close();
  });

  it('allows localhost origins by default', async () => {
    const { initialize } = await serve();
    for (const origin of ['http://localhost:5173', 'http://127.0.0.1:3000', 'http://[::1]:8080', 'https://app.localhost']) {
      const r = await initialize(origin);
      expect(r.status, origin).toBe(200);
      await r.body?.cancel();
    }
  });

  it('rejects any other origin with 403 before the request is handled', async () => {
    const { initialize, mock } = await serve();
    for (const origin of ['https://evil.example', 'http://localhost.evil.example', 'http://127.0.0.1.nip.io', 'null']) {
      const r = await initialize(origin);
      expect(r.status, origin).toBe(403);
      const body = await r.json();
      expect(body.error.message).toMatch(/Origin is not allowed.*AUTESSA_MCP_ALLOWED_ORIGINS/);
    }
    // Nothing reached the firewall or the upstream: no session was started.
    expect(mock.calls).toHaveLength(0);
  });

  it('rejects a foreign origin on an existing session too', async () => {
    const { url } = await serve();
    const c = new Client({ name: 'cli', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL(url));
    await c.connect(transport);
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-session-id': transport.sessionId!,
        'mcp-protocol-version': '2025-06-18',
        origin: 'https://evil.example',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_weather', arguments: {} } }),
    });
    expect(r.status).toBe(403);
    await c.close();
  });

  it('allows the extra origins it is given, and only those', async () => {
    const { initialize } = await serve(['https://app.example.com', 'HTTP://Tools.Example.com:8443/']);
    for (const origin of ['https://app.example.com', 'http://tools.example.com:8443']) {
      const r = await initialize(origin);
      expect(r.status, origin).toBe(200);
      await r.body?.cancel();
    }
    expect((await initialize('https://other.example.com')).status).toBe(403);
    expect((await initialize('http://app.example.com')).status).toBe(403); // scheme is part of the origin
  });

  it('refuses to start with an entry that is not an origin', async () => {
    await expect(startHttpProxy({ upstream: { client: await upstream() }, firewall: { apiKey: TEST_KEY, fetch: mockFetch(() => undefined).fetch }, port: 0, allowedOrigins: ['app.example.com'] })).rejects.toThrow(
      /Not an origin: "app.example.com"/,
    );
    expect(() => originCheck(['https://app.example.com/path'])).toThrow(/Not an origin/);
  });
});
