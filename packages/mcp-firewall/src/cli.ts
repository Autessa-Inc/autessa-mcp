import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { parseArgs } from 'node:util';
import { ALLOWED_ORIGINS_ENV, AUTH_KEY_ENV, createFirewallProxy, createVerdictLogger, NO_FIREWALL_ID, startHttpProxy, type ToolDefinitionMode, type UpstreamSpec } from './index';

const HELP = `autessa-mcp-firewall: put the Autessa firewall in front of any MCP server.

Usage:
  autessa-mcp-firewall [options] -- <command> [args...]      wrap a local (stdio) server
  autessa-mcp-firewall [options] --upstream-url <url>        wrap a remote (HTTP) server

Options:
  --firewall-id <id>              which external agent this is: its firewall config in Autessa decides
                                  (default: AUTESSA_FIREWALL_ID)
  --session-id <id>               your own id for this conversation, at least 8 bytes (default: a random one per
                                  run). Not for --transport http: there each MCP session is its own conversation
  --subject-id <id>               your own id for the person using this proxy, from your sign-in. Without it nobody can
                                  verify. With --transport http it applies to every client, so run one per person
  --call-id <id>                  on a phone call to an Autessa number: the call's id. Not for --transport http
  --voice                         the person speaks their answers
  --on-tool-definitions hide|block   leave withheld tools out of the list, or fail the whole list (default hide)
  --fail-open                     let traffic through if Autessa can't be reached or fails (default: block)
  --timeout <ms>                  longest one check may take, retries included (default: 30 s)
  --upstream-name <name>          the server's name in the firewall config (default: its own name)
  --transport stdio|http          how your MCP client connects to this proxy (default stdio)
  --port <n> --host <addr>        for --transport http (default 3334, 127.0.0.1)
  --auth-key <key>                for --transport http: every request must send Authorization: Bearer <key>
                                  (at least 16 characters). Required on any host but loopback. Prefer the
                                  env var, which other users of this machine can't see: AUTESSA_MCP_FIREWALL_AUTH_KEY
  --allowed-origins <a,b>         for --transport http: browser origins allowed besides localhost, comma-separated
                                  (e.g. https://app.example.com). Any other Origin header gets 403; requests with
                                  no Origin (non-browser clients) are allowed. Also: AUTESSA_MCP_ALLOWED_ORIGINS
  --log-verdicts [stderr|<file>]  log every verdict as a JSON line (action, enforced, phase, tool, reasons,
                                  event id, challenge id) to stderr (default) or append to a file. Off by default.
                                  Also: AUTESSA_MCP_LOG_VERDICTS=stderr|<file>
  --log-payloads                  include tool arguments and results in the verdict log (off by default:
                                  they can hold personal data). Also: AUTESSA_MCP_LOG_PAYLOADS=1

Needs AUTESSA_API_KEY and AUTESSA_FIREWALL_ID in the environment. A local server gets the rest of the environment,
without the AUTESSA_ variables.
`;

/** Lets `--log-verdicts` stand alone (meaning stderr) as well as take a value. */
function normalizeLogFlag(argv: string[]): string[] {
  const out = [...argv];
  const dash = out.indexOf('--');
  const end = dash >= 0 ? dash : out.length;
  for (let i = 0; i < end; i++) {
    if (out[i] === '--log-verdicts') {
      const next = out[i + 1];
      if (next === undefined || i + 1 >= end || next.startsWith('--')) out.splice(i + 1, 0, 'stderr');
    }
  }
  return out;
}

async function main(): Promise<void> {
  const argv = normalizeLogFlag(process.argv.slice(2));
  const dash = argv.indexOf('--');
  const own = dash >= 0 ? argv.slice(0, dash) : argv;
  const upstreamCmd = dash >= 0 ? argv.slice(dash + 1) : [];
  const { values } = parseArgs({
    args: own,
    options: {
      'firewall-id': { type: 'string' },
      'session-id': { type: 'string' },
      'subject-id': { type: 'string' },
      'call-id': { type: 'string' },
      voice: { type: 'boolean', default: false },
      'on-tool-definitions': { type: 'string', default: 'hide' },
      'fail-open': { type: 'boolean', default: false },
      timeout: { type: 'string' },
      'upstream-url': { type: 'string' },
      'upstream-name': { type: 'string' },
      transport: { type: 'string', default: 'stdio' },
      port: { type: 'string', default: '3334' },
      host: { type: 'string', default: '127.0.0.1' },
      'auth-key': { type: 'string' },
      'allowed-origins': { type: 'string' },
      'log-verdicts': { type: 'string' },
      'log-payloads': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  if (!process.env['AUTESSA_API_KEY']) throw new Error('AUTESSA_API_KEY is not set.');
  const firewallId = (values['firewall-id'] ?? process.env['AUTESSA_FIREWALL_ID'])?.trim();
  if (!firewallId) throw new Error(NO_FIREWALL_ID);
  const mode = values['on-tool-definitions'] as ToolDefinitionMode;
  if (!['hide', 'block'].includes(mode)) throw new Error('--on-tool-definitions must be hide or block.');
  const sessionId = values['session-id'];
  if (sessionId !== undefined && values.transport === 'http') {
    throw new Error("--session-id can't be used with --transport http: each MCP session is its own conversation there.");
  }
  const callId = values['call-id'];
  if (callId !== undefined && values.transport === 'http') throw new Error("--call-id can't be used with --transport http: run one proxy per call.");
  const timeout = values.timeout !== undefined ? Number(values.timeout) : undefined;
  if (timeout !== undefined && !(Number.isFinite(timeout) && timeout > 0)) throw new Error('--timeout must be a number of milliseconds.');
  const name = values['upstream-name'];
  let upstream: UpstreamSpec;
  if (values['upstream-url']) upstream = { url: values['upstream-url'], ...(name ? { name } : {}) };
  else if (upstreamCmd.length) upstream = { command: upstreamCmd[0]!, args: upstreamCmd.slice(1), ...(name ? { name } : {}) };
  else throw new Error('Say which server to wrap: --upstream-url <url> or -- <command> [args...]. See --help.');

  const logTo = values['log-verdicts'] ?? process.env['AUTESSA_MCP_LOG_VERDICTS'];
  const logPayloads = values['log-payloads'] || ['1', 'true', 'yes'].includes((process.env['AUTESSA_MCP_LOG_PAYLOADS'] ?? '').toLowerCase());
  const opts = {
    upstream,
    onToolDefinitions: mode,
    failOpen: values['fail-open']!,
    ...(timeout !== undefined ? { timeout } : {}),
    ...(logTo ? { onVerdict: createVerdictLogger({ destination: logTo, includePayloads: logPayloads }) } : {}),
    firewallId,
    ...(values.voice ? { voice: true } : {}),
    ...(values['subject-id'] ? { subjectId: values['subject-id'] } : {}),
  };

  if (values.transport === 'http') {
    const port = Number(values.port);
    const authKey = (values['auth-key'] ?? process.env[AUTH_KEY_ENV] ?? '').trim();
    const allowedOrigins = (values['allowed-origins'] ?? process.env[ALLOWED_ORIGINS_ENV] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    await startHttpProxy({ ...opts, port, host: values.host!, ...(authKey ? { authKey } : {}), ...(allowedOrigins.length ? { allowedOrigins } : {}) });
    process.stderr.write(`autessa-mcp-firewall listening on http://${values.host}:${port}/mcp${authKey ? ' (bearer key required)' : ''}\n`);
    return;
  }
  const proxy = await createFirewallProxy({ ...opts, ...(sessionId !== undefined ? { sessionId } : {}), ...(callId ? { callId } : {}) });
  await proxy.server.connect(new StdioServerTransport());
  process.stderr.write('autessa-mcp-firewall running on stdio\n');
}

main().catch((err) => {
  process.stderr.write(`autessa-mcp-firewall: ${(err as Error)?.message ?? err}\n`);
  process.exit(1);
});
