import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createFirewallProxy, type ToolDefinitionMode } from '../src/index';
import { mockFetch, TEST_KEY, type Call } from './firewallFetch';

/*
 * What the proxy does with each action at each phase. Each row runs a real MCP client against `createFirewallProxy()`
 * over an in-memory upstream with two tools (`get_weather`, `read_notes`). The firewall answers the row's verdict for
 * its phase and ALLOW for every other one. The outcome is read from what happened:
 *   TOOL_DEFINITIONS  which tools tools/list returns (STOPS:tool-removed(<names>)), or the error it raises
 *   TOOL_CALL         whether the upstream tool ran, and the text the client got instead
 *   TOOL_RESULT       what the client got back: the upstream's result, or the text in its place
 *   USER_INPUT, FINAL_RESPONSE, VOICE  never sent by the proxy (NOT_INSPECTED), checked over a list and a call
 */
type Phase = 'USER_INPUT' | 'TOOL_CALL' | 'TOOL_RESULT' | 'FINAL_RESPONSE' | 'TOOL_DEFINITIONS' | 'VOICE';
type Outcome = 'PROCEEDS' | `STOPS:${string}` | `RAISES:${string}` | 'NOT_INSPECTED';
interface Row {
  phase: Phase;
  action: string;
  enforced: boolean;
  outcome: Outcome;
  extra?: Record<string, unknown>;
  onToolDefinitions?: ToolDefinitionMode;
  note?: string;
}

const UPSTREAM_TEXT = 'Sunny in Lisbon. Card on file 4111111111111111.';
const MASKED = 'Sunny in Lisbon. Card on file [masked].';
const TOOL_NAMES = ['get_weather', 'read_notes'];

// prettier-ignore
const TABLE: Row[] = [
  // TOOL_DEFINITIONS
  { phase: 'TOOL_DEFINITIONS', action: 'ALLOW',            enforced: true,  outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'ALLOW',            enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'MONITOR',             enforced: true,  outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'MONITOR',             enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'VERIFY_FIRST',     enforced: true,  outcome: 'STOPS:tool-removed(get_weather,read_notes)' },
  { phase: 'TOOL_DEFINITIONS', action: 'VERIFY_FIRST',     enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'WAIT_FOR_APPROVAL',enforced: true,  outcome: 'STOPS:tool-removed(get_weather,read_notes)' },
  { phase: 'TOOL_DEFINITIONS', action: 'WAIT_FOR_APPROVAL',enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'BLOCK',            enforced: true,  outcome: 'STOPS:tool-removed(get_weather,read_notes)' },
  { phase: 'TOOL_DEFINITIONS', action: 'BLOCK',            enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'SOMETHING_NEW',    enforced: true,  outcome: 'STOPS:tool-removed(get_weather,read_notes)' },
  { phase: 'TOOL_DEFINITIONS', action: 'SOMETHING_NEW',    enforced: false, outcome: 'STOPS:tool-removed(get_weather,read_notes)' },
  // TOOL_CALL
  { phase: 'TOOL_CALL', action: 'ALLOW',            enforced: true,  outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL', action: 'ALLOW',            enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL', action: 'MONITOR',             enforced: true,  outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL', action: 'MONITOR',             enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL', action: 'VERIFY_FIRST',     enforced: true,  outcome: "STOPS:This needs the person to verify who they are first. Tell them. Once they have verified, try the same call again." },
  { phase: 'TOOL_CALL', action: 'VERIFY_FIRST',     enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL', action: 'WAIT_FOR_APPROVAL',enforced: true,  outcome: "STOPS:This can't be done." },
  { phase: 'TOOL_CALL', action: 'WAIT_FOR_APPROVAL',enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL', action: 'BLOCK',            enforced: true,  outcome: "STOPS:This can't be done." },
  { phase: 'TOOL_CALL', action: 'BLOCK',            enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL', action: 'SOMETHING_NEW',    enforced: true,  outcome: "STOPS:This can't be done." },
  { phase: 'TOOL_CALL', action: 'SOMETHING_NEW',    enforced: false, outcome: "STOPS:This can't be done." },
  // TOOL_RESULT
  { phase: 'TOOL_RESULT', action: 'ALLOW',            enforced: true,  outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT', action: 'ALLOW',            enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT', action: 'MONITOR',             enforced: true,  outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT', action: 'MONITOR',             enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT', action: 'VERIFY_FIRST',     enforced: true,  outcome: 'STOPS:Result removed by policy.' },
  { phase: 'TOOL_RESULT', action: 'VERIFY_FIRST',     enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT', action: 'WAIT_FOR_APPROVAL',enforced: true,  outcome: 'STOPS:Result removed by policy.' },
  { phase: 'TOOL_RESULT', action: 'WAIT_FOR_APPROVAL',enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT', action: 'BLOCK',            enforced: true,  outcome: 'STOPS:Result removed by policy.' },
  { phase: 'TOOL_RESULT', action: 'BLOCK',            enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT', action: 'SOMETHING_NEW',    enforced: true,  outcome: 'STOPS:Result removed by policy.' },
  { phase: 'TOOL_RESULT', action: 'SOMETHING_NEW',    enforced: false, outcome: 'STOPS:Result removed by policy.' },
  // extra rows
  { phase: 'TOOL_DEFINITIONS', action: 'BLOCK', enforced: true, outcome: 'STOPS:tool-removed(read_notes)', extra: { withheldTools: ['notes-server/read_notes'] }, note: 'only the named tool is removed' },
  { phase: 'TOOL_DEFINITIONS', action: 'MONITOR', enforced: true, outcome: 'STOPS:tool-removed(read_notes)', extra: { withheldTools: ['notes-server/read_notes'] }, note: 'the list counts whatever the action is' },
  { phase: 'TOOL_DEFINITIONS', action: 'BLOCK', enforced: true, outcome: 'RAISES:McpError', onToolDefinitions: 'block', note: 'block mode fails the whole tools/list' },
  { phase: 'TOOL_DEFINITIONS', action: 'BLOCK', enforced: false, outcome: 'PROCEEDS', onToolDefinitions: 'block' },
  { phase: 'TOOL_RESULT', action: 'ALLOW', enforced: true, outcome: 'PROCEEDS', extra: { redactedText: MASKED }, note: 'redactedText is only advice' },
  { phase: 'TOOL_RESULT', action: 'BLOCK', enforced: true, outcome: 'STOPS:Result removed by policy.', extra: { redactedText: MASKED }, note: 'redactedText never lets a stopped result through' },
  { phase: 'TOOL_RESULT', action: 'REDACT', enforced: true, outcome: 'STOPS:Result removed by policy.', extra: { redactedText: MASKED }, note: 'a result is never changed, so this is a BLOCK' },
  { phase: 'TOOL_CALL', action: 'ALLOW', enforced: true, outcome: "STOPS:This can't be done.", extra: { instructions: [{ type: 'something_new' }] }, note: 'an instruction the SDK does not know stops' },
  { phase: 'TOOL_CALL', action: 'BLOCK', enforced: true, outcome: "STOPS:This can't be done.", extra: { instructions: [{ type: 'pass' }] }, note: 'an answer that contradicts itself stops' },
  { phase: 'TOOL_CALL', action: 'BLOCK', enforced: true, outcome: "STOPS:This can't be done.", extra: { instructions: [{ type: 'stop_turn' }] }, note: 'a stop without a text' },
  { phase: 'USER_INPUT', action: 'BLOCK', enforced: true, outcome: 'NOT_INSPECTED', note: 'the proxy sees no user input' },
  { phase: 'FINAL_RESPONSE', action: 'BLOCK', enforced: true, outcome: 'NOT_INSPECTED', note: 'the proxy sees no model reply' },
  { phase: 'VOICE', action: 'BLOCK', enforced: true, outcome: 'NOT_INSPECTED', note: 'the proxy sees no audio' },
];

async function upstream() {
  const calls: string[] = [];
  const server = new Server({ name: 'notes-server', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOL_NAMES.map((name) => ({ name, description: `The ${name} tool`, inputSchema: { type: 'object' as const } })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    calls.push(req.params.name);
    return { content: [{ type: 'text', text: UPSTREAM_TEXT }] };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'proxy-upstream', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, calls };
}

async function observe(row: Row): Promise<{ outcome: Outcome; phases: string[] }> {
  const verdict = { action: row.action, enforced: row.enforced, reasons: ['TEST'], ...(row.extra ?? {}) };
  const mock = mockFetch((call: Call) =>
    call.url.pathname === '/clients/aaf/inspect' ? { json: call.body.phase === row.phase ? verdict : { action: 'ALLOW', enforced: true } } : undefined,
  );
  const up = await upstream();
  const proxy = await createFirewallProxy({
    upstream: { client: up.client },
    firewall: { apiKey: TEST_KEY, fetch: mock.fetch, maxAttempts: 1 },
    ...(row.onToolDefinitions ? { onToolDefinitions: row.onToolDefinitions } : {}),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'downstream', version: '1' });
  await Promise.all([proxy.server.connect(a), client.connect(b)]);
  const phases = () => mock.calls.map((c) => c.body?.phase as string);
  const textOf = (r: Awaited<ReturnType<Client['callTool']>>) => ((r.content as Array<{ text?: string }>)[0]?.text ?? '') as string;

  try {
    switch (row.phase) {
      case 'TOOL_DEFINITIONS': {
        const listed = (await client.listTools()).tools.map((t) => t.name);
        const removed = TOOL_NAMES.filter((n) => !listed.includes(n));
        return { outcome: removed.length ? `STOPS:tool-removed(${removed.join(',')})` : 'PROCEEDS', phases: phases() };
      }
      case 'TOOL_CALL': {
        const r = await client.callTool({ name: 'get_weather', arguments: { city: 'Lisbon' } });
        expect(!!r.isError).toBe(up.calls.length === 0);
        return { outcome: up.calls.length ? 'PROCEEDS' : `STOPS:${textOf(r)}`, phases: phases() };
      }
      case 'TOOL_RESULT': {
        const r = await client.callTool({ name: 'get_weather', arguments: { city: 'Lisbon' } });
        expect(up.calls).toEqual(['get_weather']);
        const text = textOf(r);
        const outcome: Outcome =
          text === UPSTREAM_TEXT && !r.isError ? 'PROCEEDS' : text === MASKED ? 'STOPS:result-redacted' : `STOPS:${text}`;
        return { outcome, phases: phases() };
      }
      default: {
        // The proxy has no user input, reply or audio: a list and a call never send these phases.
        await client.listTools();
        const r = await client.callTool({ name: 'get_weather', arguments: { city: 'Lisbon' } });
        expect(textOf(r)).toBe(UPSTREAM_TEXT);
        expect(phases()).toEqual(['TOOL_DEFINITIONS', 'TOOL_CALL', 'TOOL_RESULT']);
        return { outcome: phases().includes(row.phase) ? 'PROCEEDS' : 'NOT_INSPECTED', phases: phases() };
      }
    }
  } catch (err) {
    return { outcome: `RAISES:${(err as Error)?.constructor?.name ?? 'unknown'}`, phases: phases() };
  } finally {
    await proxy.close();
  }
}

const label = (r: Row) =>
  `${r.phase} ${r.action} enforced=${r.enforced}${r.extra ? ` +${Object.keys(r.extra).join('+')}` : ''}${r.onToolDefinitions ? ` (${r.onToolDefinitions} mode)` : ''}`;

describe('what the proxy does with each action at each phase', () => {
  it.each(TABLE.map((r) => [label(r), r] as const))('%s', async (_name, row) => {
    const { outcome, phases } = await observe(row);
    expect(outcome).toBe(row.outcome);
    // The row's phase was really inspected (NOT_INSPECTED rows assert the opposite).
    if (row.outcome !== 'NOT_INSPECTED') expect(phases).toContain(row.phase);
  });
});
