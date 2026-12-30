import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import {
  AutessaClient,
  AutessaError,
  invokeAgentToolRaw,
  listAgentTools,
  type AgentTool,
  type AutessaClientOptions,
} from '@autessa/core';
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { AGENT_TOOLS, CARD_TOOLS, featureContext, SYNTH_TOOLS, type FeatureTool } from './featureTools';

export { AGENT_TOOLS, CARD_TOOLS, MCP_CHECK_WAIT_SECONDS, SYNTH_TOOLS, type FeatureTool } from './featureTools';

export const SERVER_NAME = 'autessa-agent-tools';
export const SERVER_VERSION = '0.4.0';

/**
 * Where tools come from:
 * - `builtin`: Autessa feature tools (search, Drive, SMS, email, approvals);
 * - `tenant`: your company's own tools;
 * - `agents`: talk to your deployed Autessa agents (opt-in);
 * - `synth`: make synthetic data (opt-in);
 * - `cards`: Agent Cards, ask to pay and check the decision (opt-in; needs a key with "Pay with Agent Cards").
 */
export type ToolSource = 'builtin' | 'tenant' | 'agents' | 'synth' | 'cards';

/** Sources exposed when `include` is not set. `agents`, `synth` and `cards` are opt-in. */
export const DEFAULT_INCLUDE: readonly ToolSource[] = ['builtin', 'tenant'];

export interface AgentToolsServerOptions {
  /** A ready client, or options for one. Defaults to env AUTESSA_API_KEY / AUTESSA_BASE_URL. */
  client?: AutessaClient | AutessaClientOptions;
  /** Which tools to expose. Default `builtin` and `tenant`; add `agents`, `synth` and `cards` to opt in. */
  include?: ToolSource[];
  /** Only expose these tool names. */
  allow?: string[];
  /** Never expose these tool names. */
  deny?: string[];
  /** Ties tool calls to a conversation, for history. */
  sessionId?: string;
  /** Agent Cards: the card to pay with when the model doesn't name one. Default: the key's only card. */
  cardId?: string;
  /** Agent Cards: how long `check_payment_request` waits for a decision before telling the model to check again. Default 45 s. */
  checkWaitSeconds?: number;
}

function toClient(c: AgentToolsServerOptions['client']): AutessaClient {
  if (c instanceof AutessaClient) return c.withFeature('mcp-tools');
  return new AutessaClient({ ...(c ?? {}), feature: 'mcp-tools' });
}

/** Converts an Autessa agent tool into an MCP tool definition. */
export function toMcpTool(t: AgentTool & { name: string }): Tool {
  const schema = (t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : {}) as Record<string, unknown>;
  return {
    name: t.name,
    ...(t.title ? { title: t.title } : {}),
    ...(t.description ? { description: t.description } : {}),
    inputSchema: { ...schema, type: 'object' } as Tool['inputSchema'],
    annotations: { ...(t.title ? { title: t.title } : {}) },
  };
}

/** Converts an agent-tool invoke response into an MCP tool result. */
export function toCallToolResult(output: unknown, isError: boolean | undefined): CallToolResult {
  const text = typeof output === 'string' ? output : JSON.stringify(output ?? null, null, 2);
  const result: CallToolResult = { content: [{ type: 'text', text }], isError: !!isError };
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    result.structuredContent = output as Record<string, unknown>;
  }
  return result;
}

function errorResult(err: unknown): CallToolResult {
  const e = err instanceof AutessaError ? err : undefined;
  const msg = e
    ? `${e.message}${e.hint ? ` (${e.hint})` : ''}${e.requestId ? ` [request ${e.requestId}]` : ''}`
    : (err as Error)?.message ?? String(err);
  return { content: [{ type: 'text', text: msg }], isError: true };
}

/**
 * Builds an MCP server (not yet connected) that exposes the Autessa agent tools this key
 * may run. Connect it to any transport:
 *
 *   const server = createAgentToolsServer();
 *   await server.connect(new StdioServerTransport());
 */
export function createAgentToolsServer(options: AgentToolsServerOptions = {}): Server {
  const client = toClient(options.client);
  const allow = options.allow ? new Set(options.allow) : undefined;
  const deny = new Set(options.deny ?? []);
  const visible = (name: string): boolean => (!allow || allow.has(name)) && !deny.has(name);
  const include = new Set<ToolSource>(options.include ?? DEFAULT_INCLUDE);
  const remoteInclude = (['builtin', 'tenant'] as const).filter((s) => include.has(s));
  const local = new Map<string, FeatureTool>();
  for (const t of [
    ...(include.has('agents') ? AGENT_TOOLS : []),
    ...(include.has('synth') ? SYNTH_TOOLS : []),
    ...(include.has('cards') ? CARD_TOOLS : []),
  ]) {
    local.set(t.definition.name, t);
  }
  const ctx = local.size
    ? featureContext(client, {
        ...(options.cardId ? { cardId: options.cardId } : {}),
        ...(options.checkWaitSeconds !== undefined ? { checkWaitSeconds: options.checkWaitSeconds } : {}),
      })
    : undefined;

  const server = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        'Tools from Autessa: search tables and Drive, send SMS and email, request human approval, and run your company tools' +
        (include.has('agents') ? '; talk to your deployed agents' : '') +
        (include.has('synth') ? '; make synthetic data' : '') +
        (include.has('cards') ? '; ask to pay with Agent Cards (you never see card numbers)' : '') +
        '.',
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const remote = remoteInclude.length ? await listAgentTools(client, { include: remoteInclude }) : [];
    // This server's own tools win a name clash, so a listed tool always runs what it describes.
    const tools = [...[...local.values()].map((t) => t.definition), ...remote.filter((t): t is AgentTool & { name: string } => !!t.name && !local.has(t.name)).map(toMcpTool)];
    return { tools: tools.filter((t) => visible(t.name)) };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name;
    if (!visible(name)) return errorResult(new Error(`Tool "${name}" is not available on this server.`));
    const own = local.get(name);
    if (own) {
      try {
        return toCallToolResult(await own.run((req.params.arguments ?? {}) as Record<string, unknown>, ctx!), false);
      } catch (err) {
        return errorResult(err);
      }
    }
    try {
      const res = await invokeAgentToolRaw(client, name, (req.params.arguments ?? {}) as Record<string, unknown>, {
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      });
      // A stopped call has no result, whatever else the answer says.
      return toCallToolResult(res.output, res.isError || !!res.stopped);
    } catch (err) {
      return errorResult(err);
    }
  });

  return server;
}

export interface HttpServerOptions extends Omit<AgentToolsServerOptions, 'client'> {
  /** Default 3333. */
  port?: number;
  /** Default 127.0.0.1 (local only). */
  host?: string;
  /** URL path. Default `/mcp`. */
  path?: string;
  /** Let requests without a key use env AUTESSA_API_KEY. Off by default. */
  allowEnvKey?: boolean;
  /** Base URL and other client options (the key always comes from the request). */
  clientOptions?: Omit<AutessaClientOptions, 'apiKey'>;
}

/** Reads the caller's Autessa key from `Authorization` or `X-Autessa-Api-Key`. */
export function keyFromRequest(headers: IncomingMessage['headers']): string | undefined {
  const raw = headers['x-autessa-api-key'] ?? headers['authorization'];
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (!v) return undefined;
  const trimmed = v.trim();
  // Some MCP clients insist on "Bearer"; Autessa keys never carry it, so strip it.
  return trimmed.replace(/^Bearer\s+/i, '') || undefined;
}

function jsonRpcError(res: ServerResponse, status: number, code: number, message: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
}

/**
 * A request handler for the streamable HTTP transport. Stateless: every request builds a
 * fresh server with the caller's own key, which is used for that request only and never
 * stored or logged.
 */
export function createHttpHandler(options: HttpServerOptions = {}) {
  const path = options.path ?? '/mcp';
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== path) return jsonRpcError(res, 404, -32601, `Not found. The MCP endpoint is ${path}.`);
    if (req.method !== 'POST') return jsonRpcError(res, 405, -32000, 'Method not allowed. This server is stateless; use POST.');
    let key = keyFromRequest(req.headers);
    if (!key && options.allowEnvKey) key = process.env['AUTESSA_API_KEY'] || undefined;
    if (!key) {
      res.setHeader('WWW-Authenticate', 'AutessaKey');
      return jsonRpcError(res, 401, -32001, 'Missing Autessa API key. Send it in the Authorization header (no Bearer prefix needed).');
    }
    const server = createAgentToolsServer({ ...options, client: { ...(options.clientOptions ?? {}), apiKey: key } });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      if (!res.headersSent) jsonRpcError(res, 500, -32603, (err as Error)?.message ?? 'Internal error');
    }
  };
}

/** Starts the streamable HTTP server. Resolves once it is listening. */
export function startHttpServer(options: HttpServerOptions = {}): Promise<HttpServer> {
  const handler = createHttpHandler(options);
  const server = createHttpServer((req, res) => void handler(req, res));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 3333, options.host ?? '127.0.0.1', () => resolve(server));
  });
}
