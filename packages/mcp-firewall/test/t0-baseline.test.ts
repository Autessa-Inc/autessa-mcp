import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createFirewallProxy, type ToolDefinitionMode } from '../src/index';
import { mockFetch, TEST_KEY, type Call } from '../../mcp-tools/test/mockFetch';

/*
 * T0 baseline (AAF fix plan). Records today's behaviour, including known defects. A PR that changes a row lists it
 * and names the plan item that meant to change it.
 *
 * Each row runs a real MCP client against `createFirewallProxy()` over an in-memory upstream with two tools
 * (`get_weather`, `read_notes`). Inspect is mocked: the row's verdict `{ action, enforced, reasons: ['T0'], ...extra }`
 * is returned for its phase and ALLOW for every other phase. The outcome is read from what happened:
 *   TOOL_DEFINITIONS  which tools tools/list returns (STOPS:tool-removed(<names>)), or the error it raises
 *   TOOL_CALL         whether the upstream tool ran (STOPS:tool-not-run)
 *   TOOL_RESULT       what the client got back: the upstream's result, or a withheld/masked one (STOPS:result-withheld)
 *   USER_INPUT, FINAL_RESPONSE, VOICE  never sent by the proxy (NOT_INSPECTED), checked over a list and a call
 * `onToolDefinitions` is the proxy's mode for blocked definitions; rows without it use the default, `hide`.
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
  // TOOL_DEFINITIONS (default onToolDefinitions: 'hide')
  { phase: 'TOOL_DEFINITIONS', action: 'ALLOW',            enforced: true,  outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'ALLOW',            enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'FLAG',             enforced: true,  outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'FLAG',             enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'CHALLENGE',        enforced: true,  outcome: 'STOPS:tool-removed(get_weather,read_notes)', note: 'no tool named: every tool is withheld' },
  { phase: 'TOOL_DEFINITIONS', action: 'CHALLENGE',        enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'REQUIRE_APPROVAL', enforced: true,  outcome: 'STOPS:tool-removed(get_weather,read_notes)', note: 'no tool named: every tool is withheld' },
  { phase: 'TOOL_DEFINITIONS', action: 'REQUIRE_APPROVAL', enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'BLOCK',            enforced: true,  outcome: 'STOPS:tool-removed(get_weather,read_notes)', note: 'no tool named: every tool is withheld' },
  { phase: 'TOOL_DEFINITIONS', action: 'BLOCK',            enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'DURESS',           enforced: true,  outcome: 'PROCEEDS', note: 'review: DURESS proceeds (stops() is false)' },
  { phase: 'TOOL_DEFINITIONS', action: 'DURESS',           enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_DEFINITIONS', action: 'SOMETHING_NEW',    enforced: true,  outcome: 'PROCEEDS', note: 'unknown action: treated as allow' },
  // TOOL_CALL
  { phase: 'TOOL_CALL',        action: 'ALLOW',            enforced: true,  outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL',        action: 'ALLOW',            enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL',        action: 'FLAG',             enforced: true,  outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL',        action: 'FLAG',             enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL',        action: 'CHALLENGE',        enforced: true,  outcome: 'STOPS:tool-not-run', note: 'an error result asking the user to verify; the proxy does not run a challenge' },
  { phase: 'TOOL_CALL',        action: 'CHALLENGE',        enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL',        action: 'REQUIRE_APPROVAL', enforced: true,  outcome: 'STOPS:tool-not-run' },
  { phase: 'TOOL_CALL',        action: 'REQUIRE_APPROVAL', enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL',        action: 'BLOCK',            enforced: true,  outcome: 'STOPS:tool-not-run' },
  { phase: 'TOOL_CALL',        action: 'BLOCK',            enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL',        action: 'DURESS',           enforced: true,  outcome: 'STOPS:tool-not-run', note: 'the tool does not run; the client gets "That isn\'t available right now."' },
  { phase: 'TOOL_CALL',        action: 'DURESS',           enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_CALL',        action: 'SOMETHING_NEW',    enforced: true,  outcome: 'PROCEEDS', note: 'unknown action: treated as allow' },
  // TOOL_RESULT
  { phase: 'TOOL_RESULT',      action: 'ALLOW',            enforced: true,  outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT',      action: 'ALLOW',            enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT',      action: 'FLAG',             enforced: true,  outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT',      action: 'FLAG',             enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT',      action: 'CHALLENGE',        enforced: true,  outcome: 'STOPS:result-withheld' },
  { phase: 'TOOL_RESULT',      action: 'CHALLENGE',        enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT',      action: 'REQUIRE_APPROVAL', enforced: true,  outcome: 'STOPS:result-withheld' },
  { phase: 'TOOL_RESULT',      action: 'REQUIRE_APPROVAL', enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT',      action: 'BLOCK',            enforced: true,  outcome: 'STOPS:result-withheld' },
  { phase: 'TOOL_RESULT',      action: 'BLOCK',            enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT',      action: 'DURESS',           enforced: true,  outcome: 'STOPS:result-replaced', note: 'the result is withheld; the client gets "That isn\'t available right now."' },
  { phase: 'TOOL_RESULT',      action: 'DURESS',           enforced: false, outcome: 'PROCEEDS' },
  { phase: 'TOOL_RESULT',      action: 'SOMETHING_NEW',    enforced: true,  outcome: 'PROCEEDS', note: 'unknown action: treated as allow' },
  // extra rows
  { phase: 'TOOL_DEFINITIONS', action: 'BLOCK', enforced: true, outcome: 'STOPS:tool-removed(read_notes)', extra: { withheldTools: ['notes-server/read_notes'] }, note: 'withholds one tool: only that tool is removed' },
  { phase: 'TOOL_DEFINITIONS', action: 'BLOCK', enforced: true, outcome: 'RAISES:McpError', onToolDefinitions: 'block', note: 'block mode fails the whole tools/list' },
  { phase: 'TOOL_DEFINITIONS', action: 'BLOCK', enforced: true, outcome: 'PROCEEDS', onToolDefinitions: 'flag', note: 'flag mode lists every tool, annotated' },
  { phase: 'TOOL_RESULT', action: 'ALLOW', enforced: true, outcome: 'STOPS:result-redacted', extra: { redactedText: MASKED }, note: 'the client gets the masked result' },
  { phase: 'TOOL_CALL', action: 'ALLOW', enforced: true, outcome: 'PROCEEDS', extra: { billingStop: { reason: 'OUT_OF_CREDIT', message: 'Out of credit', action: 'TOP_UP' } }, note: 'review: billingStop is read by no SDK (not in the response type)' },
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
  const verdict = { action: row.action, enforced: row.enforced, reasons: ['T0'], ...(row.extra ?? {}) };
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
        await client.callTool({ name: 'get_weather', arguments: { city: 'Lisbon' } });
        return { outcome: up.calls.length ? 'PROCEEDS' : 'STOPS:tool-not-run', phases: phases() };
      }
      case 'TOOL_RESULT': {
        const r = await client.callTool({ name: 'get_weather', arguments: { city: 'Lisbon' } });
        expect(up.calls).toEqual(['get_weather']);
        const text = textOf(r);
        const outcome: Outcome =
          text === UPSTREAM_TEXT && !r.isError ? 'PROCEEDS' : text === MASKED ? 'STOPS:result-redacted' : /withheld/.test(text) ? 'STOPS:result-withheld' : 'STOPS:result-replaced';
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

describe('T0 baseline: MCP firewall proxy decision x phase', () => {
  it.each(TABLE.map((r) => [label(r), r] as const))('%s', async (_name, row) => {
    const { outcome, phases } = await observe(row);
    expect(outcome).toBe(row.outcome);
    // The row's phase was really inspected (NOT_INSPECTED rows assert the opposite).
    if (row.outcome !== 'NOT_INSPECTED') expect(phases).toContain(row.phase);
  });
});
