import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { AddressInfo } from 'node:net';
import type { Server as HttpServer } from 'node:http';
import { AutessaClient } from '@autessa/core';
import { createAgentToolsServer, keyFromRequest, startHttpServer, toCallToolResult, type ToolSource } from '../src/index';
import { mockFetch, TEST_KEY, type Call } from './mockFetch';

const TOOLS = [
  {
    name: 'send_sms',
    title: 'Send SMS',
    description: 'Send a text message',
    inputSchema: { type: 'object', properties: { to: { type: 'string' }, body: { type: 'string' } }, required: ['to', 'body'] },
    source: 'BUILTIN',
  },
  { name: 'autessadb_search', description: 'Search a table', inputSchema: { properties: { query: { type: 'string' } } }, source: 'BUILTIN' },
  { name: 'refund_order', description: 'Refund an order', inputSchema: { type: 'object' }, source: 'TENANT', toolId: 'tool_9' },
];

function autessaRoutes(call: Call) {
  if (call.method === 'GET' && call.url.pathname === '/clients/agent-tools') return { json: { tools: TOOLS } };
  const m = call.url.pathname.match(/^\/clients\/agent-tools\/([^/]+)\/invoke$/);
  if (m && m[1] === 'send_sms') return { json: { output: { messageId: 'sms_1', status: 'queued' }, isError: false } };
  if (m && m[1] === 'refund_order') return { json: { output: 'Order 1042 was already refunded', isError: true } };
  if (m && m[1] === 'autessadb_search') return { status: 403, json: { errors: ['Key may not run this tool'] } };
  return undefined;
}

async function connect(server: ReturnType<typeof createAgentToolsServer>) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

describe('createAgentToolsServer', () => {
  it('lists agent tools as MCP tools (object input schemas)', async () => {
    const mock = mockFetch(autessaRoutes);
    const server = createAgentToolsServer({ client: new AutessaClient({ apiKey: TEST_KEY, fetch: mock.fetch }), include: ['builtin', 'tenant'] });
    const client = await connect(server);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['send_sms', 'autessadb_search', 'refund_order']);
    expect(tools[0]).toMatchObject({ title: 'Send SMS', description: 'Send a text message', inputSchema: { type: 'object', required: ['to', 'body'] } });
    expect(tools[1]!.inputSchema.type).toBe('object');
    expect(mock.calls[0]!.url.searchParams.get('include')).toBe('builtin,tenant');
    expect(mock.calls[0]!.headers['authorization']).toBe(TEST_KEY);
    expect(mock.calls[0]!.headers['user-agent']).toMatch(/^autessa-js\/[\d.]+ \(mcp-tools\)$/);
  });

  it('calls a tool and returns text plus structured content', async () => {
    const mock = mockFetch(autessaRoutes);
    const server = createAgentToolsServer({ client: { apiKey: TEST_KEY, fetch: mock.fetch }, sessionId: 'conv-1' });
    const client = await connect(server);
    const res = await client.callTool({ name: 'send_sms', arguments: { to: '+15555550123', body: 'Hi' } });
    expect(res.isError).toBe(false);
    expect(res.structuredContent).toEqual({ messageId: 'sms_1', status: 'queued' });
    expect(JSON.parse((res.content as any)[0].text)).toEqual({ messageId: 'sms_1', status: 'queued' });
    const invoke = mock.calls.find((c) => c.method === 'POST')!;
    expect(invoke.body).toEqual({ input: { to: '+15555550123', body: 'Hi' }, sessionId: 'conv-1' });
  });

  it('a stopped call is an error result, whatever else the answer says', async () => {
    const mock = mockFetch(() => ({ json: { output: { error: 'They have to verify first.' }, isError: false, stopped: { action: 'VERIFY_FIRST', phase: 'TOOL_CALL' } } }));
    const client = await connect(createAgentToolsServer({ client: { apiKey: TEST_KEY, fetch: mock.fetch } }));
    expect(await client.callTool({ name: 'send_sms', arguments: {} })).toMatchObject({ isError: true });
  });

  it('maps isError and API errors to MCP error results', async () => {
    const mock = mockFetch(autessaRoutes);
    const client = await connect(createAgentToolsServer({ client: { apiKey: TEST_KEY, fetch: mock.fetch, maxAttempts: 1 } }));
    const refund = await client.callTool({ name: 'refund_order', arguments: { orderId: '1042' } });
    expect(refund.isError).toBe(true);
    expect((refund.content as any)[0].text).toBe('Order 1042 was already refunded');
    const denied = await client.callTool({ name: 'autessadb_search', arguments: { query: 'x' } });
    expect(denied.isError).toBe(true);
    expect((denied.content as any)[0].text).toContain('Key may not run this tool');
  });

  it('allow and deny lists hide tools from listing and calls', async () => {
    const mock = mockFetch(autessaRoutes);
    const client = await connect(createAgentToolsServer({ client: { apiKey: TEST_KEY, fetch: mock.fetch }, deny: ['refund_order'] }));
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain('refund_order');
    const res = await client.callTool({ name: 'refund_order', arguments: {} });
    expect(res.isError).toBe(true);
    expect(mock.calls.some((c) => c.url.pathname.includes('refund_order'))).toBe(false);
  });

  it('helpers', () => {
    expect(toCallToolResult('plain', false)).toEqual({ content: [{ type: 'text', text: 'plain' }], isError: false });
    expect(toCallToolResult([1, 2], true).structuredContent).toBeUndefined();
    expect(keyFromRequest({ authorization: 'k1:s1' })).toBe('k1:s1');
    expect(keyFromRequest({ authorization: 'Bearer k1:s1' })).toBe('k1:s1');
    expect(keyFromRequest({ 'x-autessa-api-key': 'k2:s2', authorization: 'other' })).toBe('k2:s2');
    expect(keyFromRequest({})).toBeUndefined();
  });
});

describe('streamable HTTP', () => {
  let http: HttpServer | undefined;
  afterEach(async () => {
    await new Promise<void>((r) => (http ? http.close(() => r()) : r()));
    http = undefined;
    delete process.env['AUTESSA_API_KEY'];
  });

  async function start(extra: Record<string, unknown> = {}) {
    const mock = mockFetch(autessaRoutes);
    http = await startHttpServer({ port: 0, clientOptions: { fetch: mock.fetch }, ...extra });
    const port = (http.address() as AddressInfo).port;
    return { mock, url: `http://127.0.0.1:${port}/mcp` };
  }

  it('answers 401 with a JSON-RPC error when the request has no key', async () => {
    const { url, mock } = await start();
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe(-32001);
    expect(body.error.message).toMatch(/Missing Autessa API key/);
    expect(mock.calls).toHaveLength(0);
  });

  it('uses each request key for that request only', async () => {
    const { url, mock } = await start();
    for (const key of ['key_a:secret_a', 'key_b:secret_b']) {
      const client = new Client({ name: 't', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: key } } }));
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(3);
      await client.close();
    }
    const keys = mock.calls.map((c) => c.headers['authorization']);
    expect(keys).toEqual(['key_a:secret_a', 'key_b:secret_b']);
  });

  it('allowEnvKey lets keyless requests use AUTESSA_API_KEY; other paths 404', async () => {
    process.env['AUTESSA_API_KEY'] = 'env_key:env_secret';
    const { url, mock } = await start({ allowEnvKey: true });
    const client = new Client({ name: 't', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url)));
    await client.callTool({ name: 'send_sms', arguments: { to: '+15555550123', body: 'x' } });
    expect(mock.calls.every((c) => c.headers['authorization'] === 'env_key:env_secret')).toBe(true);
    await client.close();
    expect((await fetch(url.replace('/mcp', '/other'), { method: 'POST' })).status).toBe(404);
    expect((await fetch(url, { method: 'GET' })).status).toBe(405);
  });
});

describe('agents and synth tools', () => {
  const COLUMNS = [
    { columnName: 'subject', columnType: 'SHORT_TEXT' },
    { columnName: 'priority', columnType: 'INTEGER' },
  ];

  function featureRoutes(call: Call) {
    const p = call.url.pathname;
    if (call.method === 'GET' && p === '/clients/agent-tools') {
      return { json: { tools: [...TOOLS, { name: 'synth_generate', description: 'A company tool with a clashing name', inputSchema: { type: 'object' }, source: 'TENANT' }] } };
    }
    if (p === '/clients/agents/execute-create') return { json: { conversationId: 'conv_1' } };
    if (p === '/clients/agents/execute') {
      const text = call.body.input[0].content;
      if (text === 'fail') return { json: { errors: ['Agent is paused'] } };
      return { json: { output: [{ outputType: 'TEXT', content: `You said: ${text}` }], agentName: 'Order Help' } };
    }
    if (p === '/clients/agents/conversation-status') return { json: { status: 'IN_PROGRESS' } };
    if (p === '/clients/agents/execute-close') return { json: {} };
    if (p === '/clients/synthetic-data/schema/propose') return { json: { schema: { columnDefinitions: COLUMNS }, suggestedTableName: 'bike_tickets' } };
    if (p === '/clients/synthetic-data/generate') {
      return { json: { rows: [{ subject: { textValue: 'Flat tire on order 1042' }, priority: { integerValue: 2 } }], rowCount: 1, rejectedRowCount: 0 } };
    }
    if (call.method === 'POST' && p === '/clients/synthetic-data/jobs') return { json: { jobId: 'job_7' } };
    if (call.method === 'GET' && p === '/clients/synthetic-data/jobs/job_7') return { json: { job: { jobId: 'job_7', status: 'AWAITING_REVIEW' } } };
    if (p === '/clients/synthetic-data/jobs/job_7/preview') {
      return { json: { batchId: 'b_1', batchIndex: 0, rowCount: 1, columns: COLUMNS, rows: [{ subject: { textValue: 'Chain slips' }, priority: { integerValue: 1 } }] } };
    }
    if (p === '/clients/synthetic-data/jobs/job_7/export') return { json: { downloadUrl: 'https://downloads.example.com/job_7.csv' } };
    return undefined;
  }

  async function setup(include?: ToolSource[], deny?: string[]) {
    const mock = mockFetch(featureRoutes);
    const client = await connect(
      createAgentToolsServer({ client: { apiKey: TEST_KEY, fetch: mock.fetch, maxAttempts: 1 }, ...(include ? { include } : {}), ...(deny ? { deny } : {}) }),
    );
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      return { res, text: (res.content as any)[0].text as string, data: res.structuredContent as any };
    };
    return { mock, client, call };
  }

  it('are off by default and leave the default listing unchanged', async () => {
    const { client, call, mock } = await setup();
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(['send_sms', 'autessadb_search', 'refund_order', 'synth_generate']);
    const res = await call('agent_start_conversation', { agentId: 'ag_1', message: 'Hi' });
    expect(res.res.isError).toBe(true);
    expect(mock.calls.some((c) => c.url.pathname.startsWith('/clients/agents/'))).toBe(false);
  });

  it('opt in with include; agents and synth alone skip the agent-tools listing', async () => {
    const { client, mock } = await setup(['agents', 'synth']);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      'agent_start_conversation',
      'agent_send_message',
      'agent_conversation_status',
      'agent_close_conversation',
      'synth_propose_schema',
      'synth_generate',
      'synth_create_job',
      'synth_job_status',
      'synth_preview',
      'synth_export',
    ]);
    for (const t of tools) expect(t.inputSchema.type).toBe('object');
    expect(tools[0]!.inputSchema.required).toEqual(['agentId', 'message']);
    expect(tools.find((t) => t.name === 'synth_job_status')!.annotations?.readOnlyHint).toBe(true);
    expect(mock.calls).toHaveLength(0);
  });

  it('own tools win a name clash with a listed company tool', async () => {
    const { client, call, mock } = await setup(['tenant', 'synth']);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names.filter((n) => n === 'synth_generate')).toHaveLength(1);
    expect(names).toContain('refund_order');
    expect(mock.calls[0]!.url.searchParams.get('include')).toBe('tenant');
    await call('synth_generate', { description: 'tickets' });
    expect(mock.calls.at(-1)!.url.pathname).toBe('/clients/synthetic-data/generate');
  });

  it('agent_start_conversation and agent_send_message', async () => {
    const { call, mock } = await setup(['agents']);
    const start = await call('agent_start_conversation', { agentId: 'ag_1', message: 'Where is order 1042?', externalId: 'ticket-55' });
    expect(start.res.isError).toBe(false);
    expect(start.data).toEqual({ agentId: 'ag_1', conversationId: 'conv_1', reply: 'You said: Where is order 1042?', agentName: 'Order Help' });
    const create = mock.calls.find((c) => c.url.pathname === '/clients/agents/execute-create')!;
    expect(create.url.searchParams.get('resourceId')).toBe('ag_1');
    expect(create.headers['authorization']).toBe(TEST_KEY);
    const first = mock.calls.find((c) => c.url.pathname === '/clients/agents/execute')!;
    expect(first.body).toMatchObject({ agentId: 'ag_1', conversationId: 'conv_1', environmentVariables: { externalId: 'ticket-55' } });

    const next = await call('agent_send_message', { agentId: 'ag_1', conversationId: 'conv_1', message: 'Thanks' });
    expect(next.data).toEqual({ conversationId: 'conv_1', reply: 'You said: Thanks' });
    const sent = mock.calls.filter((c) => c.url.pathname === '/clients/agents/execute').at(-1)!;
    expect(sent.body).toEqual({ agentId: 'ag_1', conversationId: 'conv_1', input: [{ inputType: 'TEXT', content: 'Thanks' }] });
    expect(sent.url.searchParams.get('resourceId')).toBe('ag_1');
  });

  it('agent_conversation_status and agent_close_conversation', async () => {
    const { call, mock } = await setup(['agents']);
    expect((await call('agent_conversation_status', { agentId: 'ag_1', conversationId: 'conv_1' })).data).toEqual({ conversationId: 'conv_1', status: 'IN_PROGRESS' });
    expect((await call('agent_close_conversation', { agentId: 'ag_1', conversationId: 'conv_1' })).data).toEqual({ conversationId: 'conv_1', closed: true });
    const close = mock.calls.find((c) => c.url.pathname === '/clients/agents/execute-close')!;
    expect(close.body).toEqual({ agentId: 'ag_1', conversationId: 'conv_1' });
  });

  it('agent errors and bad arguments come back as tool errors', async () => {
    const { call, mock } = await setup(['agents']);
    const failed = await call('agent_send_message', { agentId: 'ag_1', conversationId: 'conv_1', message: 'fail' });
    expect(failed.res.isError).toBe(true);
    expect(failed.text).toContain('Agent is paused');
    const before = mock.calls.length;
    const missing = await call('agent_send_message', { conversationId: 'conv_1', message: 'Hi' });
    expect(missing.res.isError).toBe(true);
    expect(missing.text).toBe('"agentId" is required and must be a non-empty string.');
    expect(mock.calls).toHaveLength(before);
  });

  it('synth_propose_schema and synth_generate', async () => {
    const { call, mock } = await setup(['synth']);
    const proposed = await call('synth_propose_schema', { description: 'support tickets for a bike shop', examples: [{ subject: 'Brake squeal' }] });
    expect(proposed.data).toEqual({ schema: { columnDefinitions: COLUMNS }, suggestedTableName: 'bike_tickets' });
    expect(mock.calls[0]!.body).toEqual({ description: 'support tickets for a bike shop', sampleRowsJson: '[{"subject":"Brake squeal"}]' });

    const gen = await call('synth_generate', { description: 'support tickets', columns: COLUMNS, rowCount: 1 });
    expect(gen.data).toEqual({ rows: [{ subject: 'Flat tire on order 1042', priority: 2 }], rowCount: 1, rejectedRowCount: 0 });
    expect(mock.calls[1]!.body).toEqual({ description: 'support tickets', columnDefinitions: COLUMNS, rowCount: 1 });

    const bad = await call('synth_generate', { rowCount: 5 });
    expect(bad.res.isError).toBe(true);
    expect(bad.text).toMatch(/description/);
    const badCount = await call('synth_generate', { description: 'x', rowCount: 'ten' });
    expect(badCount.text).toBe('"rowCount" must be a whole number.');
    expect(mock.calls).toHaveLength(2);
  });

  it('synth_create_job, synth_job_status, synth_preview and synth_export', async () => {
    const { call, mock } = await setup(['synth']);
    const created = await call('synth_create_job', {
      name: 'tickets',
      description: 'support tickets',
      rowCount: 500,
      targetType: 'DATASET_FILE',
      fileFormat: 'CSV',
      writeMode: 'REVIEW',
    });
    expect(created.data).toEqual({ jobId: 'job_7' });
    // A file job with only a description gets its columns proposed first.
    expect(mock.calls[0]!.url.pathname).toBe('/clients/synthetic-data/schema/propose');
    expect(mock.calls[1]!.body).toEqual({
      description: 'support tickets',
      columnDefinitions: COLUMNS,
      rowCount: 500,
      name: 'tickets',
      targetType: 'DATASET_FILE',
      fileFormat: 'CSV',
      writeMode: 'REVIEW',
    });
    expect(mock.calls[1]!.headers['idempotency-key']).toBeTruthy();

    expect((await call('synth_job_status', { jobId: 'job_7' })).data).toEqual({ jobId: 'job_7', status: 'AWAITING_REVIEW' });

    const preview = await call('synth_preview', { jobId: 'job_7', batchIndex: 0 });
    expect(preview.data).toMatchObject({ batchId: 'b_1', rows: [{ subject: 'Chain slips', priority: 1 }] });
    expect(mock.calls[3]!.url.searchParams.get('batchIndex')).toBe('0');

    const exported = await call('synth_export', { jobId: 'job_7', format: 'CSV' });
    expect(exported.data).toEqual({ downloadUrl: 'https://downloads.example.com/job_7.csv' });
    expect(mock.calls[4]!.url.searchParams.get('format')).toBe('CSV');

    expect((await call('synth_job_status', {})).res.isError).toBe(true);
    expect((await call('synth_job_status', { jobId: 'nope' })).res.isError).toBe(true);
  });

  it('deny hides an opted-in tool', async () => {
    const { client, mock } = await setup(['synth'], ['synth_create_job']);
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain('synth_create_job');
    expect((await client.callTool({ name: 'synth_create_job', arguments: { description: 'x' } })).isError).toBe(true);
    expect(mock.calls).toHaveLength(0);
  });
});

describe('Agent Cards tools', () => {
  const CARD = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed';
  const REQ = '6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b';
  const PAN = '4242424242424242';
  const request = (over: Record<string, unknown> = {}) => ({
    id: REQ,
    cardId: CARD,
    type: 'PURCHASE',
    status: 'APPROVED',
    merchantName: 'Staples',
    amountCents: 19_500,
    currency: 'usd',
    cardSummary: 'card ready ••••4242, $195 limit, Staples',
    ...over,
  });
  const CARD_TOOL_NAMES = [
    'request_purchase',
    'request_subscription',
    'pay_bill',
    'check_payment_request',
    'cancel_payment_request',
    'list_payment_cards',
    'card_balance',
    'list_vendors',
    'propose_vendor',
  ];

  async function setup(extra: Partial<Parameters<typeof createAgentToolsServer>[0]> = {}) {
    const mock = mockFetch((call) => {
      const p = call.url.pathname;
      if (p === '/clients/cards/cards') return { json: { cards: [{ id: CARD, name: 'Supplies', status: 'ACTIVE' }] } };
      if (p === '/clients/cards/intents') return { json: { request: request() } };
      if (p === '/clients/cards/intents/get') return { json: { request: request({ status: 'PENDING_APPROVAL', cardSummary: null }) } };
      if (p === '/clients/cards/intents/card') return { json: { number: PAN, cvc: '987', expMonth: 7, expYear: 2029 } };
      if (p === '/clients/cards/intents/cancel') return { status: 409, json: { errors: ['This request has already been used.'] } };
      if (p === '/clients/cards/balance') return { status: 403, json: { errors: ["This card isn't bound to this key."] } };
      return autessaRoutes(call);
    });
    const server = createAgentToolsServer({ client: new AutessaClient({ apiKey: TEST_KEY, fetch: mock.fetch }), include: ['cards'], ...extra });
    const client = await connect(server);
    return { client, mock };
  }

  it('are off by default; include cards lists the nine tools and skips the agent-tools listing', async () => {
    const plain = await connect(createAgentToolsServer({ client: new AutessaClient({ apiKey: TEST_KEY, fetch: mockFetch(autessaRoutes).fetch }) }));
    expect((await plain.listTools()).tools.map((t) => t.name)).not.toContain('request_purchase');
    const { client, mock } = await setup();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(CARD_TOOL_NAMES);
    expect(tools.find((t) => t.name === 'request_purchase')!.inputSchema.required).toEqual(['merchant', 'amountCents', 'reason']);
    expect(tools.find((t) => t.name === 'list_payment_cards')!.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === 'pay_bill')!.annotations?.readOnlyHint).toBe(false);
    expect(mock.calls).toEqual([]);
  });

  it('request_purchase answers in masked text only, never the card number', async () => {
    const { client, mock } = await setup({ cardId: CARD });
    const res = await client.callTool({ name: 'request_purchase', arguments: { merchant: 'Staples', amountCents: 19_500, reason: 'Paper' } });
    expect(res.isError).toBe(false);
    expect(res.structuredContent).toBeUndefined();
    const text = (res.content as any)[0].text as string;
    expect(text).toMatch(/^Approved: purchase of \$195\.00 at Staples\. card ready ••••4242/);
    expect(text).not.toContain(PAN);
    expect(mock.calls.map((c) => c.url.pathname)).toEqual(['/clients/cards/intents']);
    expect(mock.calls[0]!.body).toEqual({ cardId: CARD, type: 'PURCHASE', merchantName: 'Staples', amountCents: 19_500, reason: 'Paper' });
  });

  it('check_payment_request waits a bounded time; refused requests are text, key problems are tool errors', async () => {
    const { client, mock } = await setup({ checkWaitSeconds: 0 });
    const check = await client.callTool({ name: 'check_payment_request', arguments: { requestId: REQ } });
    expect((check.content as any)[0].text).toMatch(/It is still waiting: call check_payment_request again with the same request id\./);
    expect(mock.calls[0]!.body).toEqual({ id: REQ });
    const cancel = await client.callTool({ name: 'cancel_payment_request', arguments: { requestId: REQ } });
    expect(cancel.isError).toBe(false);
    expect((cancel.content as any)[0].text).toBe("Couldn't cancel a payment request: This request has already been used.");
    const balance = await client.callTool({ name: 'card_balance', arguments: { cardId: CARD } });
    expect(balance.isError).toBe(true);
    expect((balance.content as any)[0].text).toMatch(/^This card isn't bound to this key\. \(.*Agent Cards/);
  });
});
