import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { parseArgs } from 'node:util';
import { createAgentToolsServer, startHttpServer, type ToolSource } from './index';

const HELP = `autessa-mcp-tools: an MCP server for your Autessa agent tools.

Usage:
  autessa-mcp-tools [--transport stdio|http] [--port 3333] [--host 127.0.0.1]
                    [--include builtin,tenant,agents,synth,cards] [--allow a,b] [--deny c]
                    [--card-id <id>] [--allow-env-key]

--include picks the tool sources. Default builtin,tenant. Add agents (talk to your
deployed agents), synth (make synthetic data) and cards (Agent Cards: ask to pay)
to opt in to those tools. --card-id picks the card the cards tools pay with when
the key has more than one.

stdio (default): uses AUTESSA_API_KEY from the environment.
http:            every request must send its own key in the Authorization header.
                 --allow-env-key lets keyless requests use AUTESSA_API_KEY instead.
`;

const SOURCES: ToolSource[] = ['builtin', 'tenant', 'agents', 'synth', 'cards'];

function list(v: string | undefined): string[] | undefined {
  return v ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      transport: { type: 'string', default: 'stdio' },
      port: { type: 'string', default: '3333' },
      host: { type: 'string', default: '127.0.0.1' },
      include: { type: 'string' },
      allow: { type: 'string' },
      deny: { type: 'string' },
      'card-id': { type: 'string' },
      'allow-env-key': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  const include = list(values.include) as ToolSource[] | undefined;
  const bad = include?.filter((s) => !SOURCES.includes(s));
  if (bad?.length) throw new Error(`Unknown --include value "${bad.join(',')}". Use ${SOURCES.join(', ')}.`);
  const common = {
    ...(include ? { include } : {}),
    ...(list(values.allow) ? { allow: list(values.allow)! } : {}),
    ...(list(values.deny) ? { deny: list(values.deny)! } : {}),
    ...(values['card-id'] ? { cardId: values['card-id'] } : {}),
  };

  if (values.transport === 'http') {
    const port = Number(values.port);
    await startHttpServer({ ...common, port, host: values.host!, allowEnvKey: values['allow-env-key']! });
    // stderr, so it never mixes with protocol output.
    process.stderr.write(`autessa-mcp-tools listening on http://${values.host}:${port}/mcp\n`);
    return;
  }
  if (values.transport !== 'stdio') throw new Error(`Unknown transport "${values.transport}". Use stdio or http.`);
  if (!process.env['AUTESSA_API_KEY']) {
    throw new Error('AUTESSA_API_KEY is not set. Add it to the env block of your MCP client config.');
  }
  const server = createAgentToolsServer(common);
  await server.connect(new StdioServerTransport());
  process.stderr.write('autessa-mcp-tools running on stdio\n');
}

main().catch((err) => {
  process.stderr.write(`autessa-mcp-tools: ${(err as Error)?.message ?? err}\n`);
  process.exit(1);
});
