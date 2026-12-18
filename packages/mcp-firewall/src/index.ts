import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  isInitializeRequest,
  type CallToolResult,
  type ListToolsRequest,
  type ListToolsResult,
  ToolListChangedNotificationSchema,
  type ServerCapabilities,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { AutessaError, type AutessaClient, type AutessaClientOptions } from '@autessa/core';
import {
  checkConversationId,
  decide,
  failModeApplies,
  Firewall,
  isSignedSessionId,
  withheldToolNames,
  type FirewallProfile,
  type FirewallSessionOptions,
  type InspectRequest,
  type InspectResponse,
} from '@autessa/firewall';
import type { VerdictEvent } from './verdict';

export { createVerdictLogger, type VerdictEvent, type VerdictLogOptions } from './verdict';
/** Re-exported from `@autessa/firewall`, so the verdict helpers are the same functions everywhere. */
export { decide, stops, withheldToolNames } from '@autessa/firewall';

export const PROXY_NAME = 'autessa-mcp-firewall';
export const PROXY_VERSION = '0.3.0';

/** What to do when the firewall withholds tools: leave them out of the list, or fail the whole list. */
export type ToolDefinitionMode = 'hide' | 'block';

/**
 * What you know about a tool: it needs a verified person (`toolGated`), it returns sensitive records
 * (`toolDisclosure: { sensitive: true }`), or its kind (`toolType`, for example `SEND_EMAIL`). These can only add
 * protection: when the policy has a setting for the tool, the policy's is used.
 */
export type ToolSettings = Pick<InspectRequest, 'toolGated' | 'toolDisclosure' | 'toolType'>;

/** Where the upstream MCP server is. */
export type UpstreamSpec =
  | { client: Client; name?: string }
  | { url: string; headers?: Record<string, string>; name?: string }
  | { command: string; args?: string[]; env?: Record<string, string>; cwd?: string; name?: string };

export interface FirewallProxyOptions {
  upstream: UpstreamSpec;
  /** A Firewall, an Autessa client, or client options. Defaults to env AUTESSA_API_KEY. */
  firewall?: Firewall | AutessaClient | AutessaClientOptions;
  /** How conversation ids are signed (`secret`, `environment`). Not used when `firewall` is a `Firewall`: give it there. */
  sessions?: FirewallSessionOptions;
  policyName?: string;
  /** Which detection layers run. */
  profile?: FirewallProfile;
  /** Your id for the signed-in person, from your own sign-in. Approvals need it. */
  subjectId?: string;
  /** Settings per tool, by tool name. Sent with the tool's calls and results. */
  toolSettings?: Record<string, ToolSettings>;
  /** Tool-definition handling on every tools/list. Default `hide`. */
  onToolDefinitions?: ToolDefinitionMode;
  /**
   * If Autessa can't be reached, times out, is overloaded or fails, let traffic through. Default false: the tools are
   * withheld, the call is refused, or the result is withheld. Any other failed check (a refused key or session id, an
   * answer that isn't a verdict) stops the step whatever this says.
   */
  failOpen?: boolean;
  /**
   * Longest a single check may take, in milliseconds, retries included. Default: the client's own timeout
   * (30 s per attempt). A check that runs out of time counts as a failure (see `failOpen`).
   */
  timeout?: number;
  /**
   * Your own conversation id, from your server's records. Default: a random UUID for this proxy's life. A placeholder
   * such as `demo`, and an id under 8 or over 1,024 bytes, throws.
   */
  sessionId?: string;
  /**
   * Called with every verdict, for logging. Never receives your key. `createVerdictLogger()` gives a ready
   * logger that leaves tool arguments and results out by default.
   */
  onVerdict?: (event: VerdictEvent) => void;
}

export interface FirewallProxy {
  /** The downstream MCP server. Connect it to a transport. */
  server: Server;
  /** The connected upstream client. */
  upstream: Client;
  /** The conversation id of every check. */
  sessionId: string;
  /**
   * Tools withheld in this session: hidden from tools/list and refused (reason `TOOL_WITHHELD`) if called. A tool
   * is forgotten when a later check is sent its definition and lets it through.
   */
  readonly hiddenTools: ReadonlySet<string>;
  /** Closes the downstream server, and the upstream if this proxy opened it. */
  close(): Promise<void>;
}

function toFirewall(options: Pick<FirewallProxyOptions, 'firewall' | 'sessions'>): Firewall {
  const f = options.firewall;
  return f instanceof Firewall ? f : new Firewall(f, options.sessions ? { sessions: options.sessions } : {});
}

/** Opens a client connection to the upstream server. */
export async function connectUpstream(spec: UpstreamSpec): Promise<{ client: Client; name: string; owned: boolean }> {
  if ('client' in spec) {
    return { client: spec.client, name: spec.name ?? spec.client.getServerVersion()?.name ?? 'upstream', owned: false };
  }
  const client = new Client({ name: PROXY_NAME, version: PROXY_VERSION });
  if ('url' in spec) {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(spec.url), spec.headers ? { requestInit: { headers: spec.headers } } : undefined),
    );
    return { client, name: spec.name ?? client.getServerVersion()?.name ?? new URL(spec.url).host, owned: true };
  }
  await client.connect(
    new StdioClientTransport({
      command: spec.command,
      args: spec.args ?? [],
      ...(spec.env ? { env: spec.env } : {}),
      ...(spec.cwd ? { cwd: spec.cwd } : {}),
      stderr: 'inherit',
    }),
  );
  const base = spec.command.split(/[\\/]/).pop() ?? spec.command;
  return { client, name: spec.name ?? client.getServerVersion()?.name ?? base, owned: true };
}

function reasonsText(v: InspectResponse | undefined): string {
  const reasons = [...(v?.reasons ?? []), ...(v?.findings ?? []).map((f) => f.kind ?? f.code).filter((x): x is string => !!x)];
  const unique = [...new Set(reasons)];
  return unique.length ? ` Reason: ${unique.join(', ')}.` : '';
}

/**
 * Why a check failed, when retrying won't help: for example the key is wrong or may not use the firewall, the policy
 * doesn't exist, the session id was refused, or the answer wasn't a verdict. Undefined for failures that may pass on
 * a retry (Autessa unreachable, a timeout, rate limiting or a server error).
 */
export function permanentFailure(err: unknown): string | undefined {
  if (!(err instanceof AutessaError) || failModeApplies(err)) return undefined;
  const msg = err.message.trim().replace(/\.?$/, '.');
  return `${msg}${err.hint ? ` ${err.hint}` : ''}${err.requestId ? ` (request id ${err.requestId})` : ''}`;
}

/** `prefix`, then what is wrong (a permanent failure) or `transient` (for one that may pass on a retry). */
function failureText(err: unknown, prefix: string, transient: string): string {
  const why = permanentFailure(err);
  return why ? `${prefix}: ${why}` : `${prefix}.${transient ? ` ${transient}` : ''}`;
}

/**
 * A tool result with only a text. `isError` is needed: MCP clients give the model an error's text, and refuse a
 * result without `structuredContent` from a tool that declares an `outputSchema` unless it is an error.
 */
function errorText(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/**
 * The verdict reported (through `onVerdict`) for a call to a tool withheld at TOOL_DEFINITIONS in this session. Made
 * by the proxy, without asking the server: the same reason the server gives for such a call.
 */
export const TOOL_WITHHELD_VERDICT: InspectResponse = Object.freeze({
  action: 'BLOCK',
  enforced: true,
  reasons: ['TOOL_WITHHELD'],
}) as InspectResponse;
/** The text for a step that stopped without one. */
const blockedText = (phase: 'TOOL_CALL' | 'TOOL_RESULT'): string => decide({ action: 'BLOCK' }, { phase }).toolResult!;

/**
 * What the TOOL_RESULT check reads. A result can carry `structuredContent` and `content` side by side, and
 * clients often give the model `content`, so both are checked: an unsafe `content` can't hide behind a harmless
 * `structuredContent`.
 */
function resultPayload(result: CallToolResult): unknown {
  const content = result.content?.length ? result.content : undefined;
  if (result.structuredContent && content) return { structuredContent: result.structuredContent, content };
  return result.structuredContent ?? content ?? null;
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * The result with the firewall's masking applied, when an enforced TOOL_RESULT verdict carries `redactedText`
 * (the checked result with personal data and secrets masked). The proxy sends the result as JSON (see
 * `resultPayload`), so `redactedText` is that JSON, masked: each part is put back where it came from. If it isn't
 * JSON of the same shape, the client gets the masked text as one text block instead, never the original.
 * A tool that declares an `outputSchema` must give the client `structuredContent` that fits it, or the client
 * throws. So for such a tool, masked JSON that doesn't fit the schema (a card number stored as a JSON number
 * becomes `[REDACTED ...]`, which isn't a number) is not sent as structured data: the client gets the masked text
 * as an error result, which clients accept without a schema check.
 * Undefined when there is nothing to mask, or the policy only monitors (monitor mode changes nothing).
 */
function redactedResult(result: CallToolResult, v: InspectResponse, outputSchema?: Record<string, unknown>): CallToolResult | undefined {
  const masked = v.enforced === false ? undefined : v.redactedText;
  if (typeof masked !== 'string' || !masked) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(masked);
  } catch {
    parsed = undefined;
  }
  // Everything but the checked parts stays as the upstream sent it (isError, _meta).
  const { content: _content, structuredContent: _structured, ...rest } = result;
  const fits = (value: unknown): boolean => {
    if (!outputSchema) return true;
    try {
      return new AjvJsonSchemaValidator().getValidator(outputSchema as never)(value).valid;
    } catch {
      return false;
    }
  };
  const content = result.content?.length ? result.content : undefined;
  const structured = result.structuredContent;
  if (structured && content) {
    if (isRecord(parsed) && Array.isArray(parsed.content) && isRecord(parsed.structuredContent)) {
      if (fits(parsed.structuredContent)) {
        return { ...rest, content: parsed.content as CallToolResult['content'], structuredContent: parsed.structuredContent };
      }
    }
  } else if (structured) {
    if (isRecord(parsed) && fits(parsed)) return { ...rest, content: [], structuredContent: parsed };
  } else if (Array.isArray(parsed)) {
    return { ...rest, content: parsed as CallToolResult['content'] };
  }
  // The masked text only. For a tool with an outputSchema this can't carry structuredContent, so it is an error result.
  return { ...rest, content: [{ type: 'text', text: masked }], ...(outputSchema ? { isError: true } : {}) };
}

/** One `notifications/tools/list_changed` handler per upstream client, fanned out to every proxy that shares it. */
const toolListListeners = new WeakMap<Client, Set<() => void>>();

function onToolListChanged(client: Client, listener: () => void): () => void {
  let listeners = toolListListeners.get(client);
  if (!listeners) {
    const set = new Set<() => void>();
    listeners = set;
    toolListListeners.set(client, set);
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      for (const l of [...set]) l();
    });
  }
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Wraps an upstream MCP server with the Autessa firewall. Every tools/list is checked as
 * TOOL_DEFINITIONS, every call as TOOL_CALL, and every result as TOOL_RESULT.
 *
 *   const proxy = await createFirewallProxy({ upstream: { command: 'npx', args: ['some-mcp-server'] } });
 *   await proxy.server.connect(new StdioServerTransport());
 */
export async function createFirewallProxy(options: FirewallProxyOptions): Promise<FirewallProxy> {
  const firewall = toFirewall(options);
  const sessionId = options.sessionId ?? randomUUID();
  if (!isSignedSessionId(sessionId)) checkConversationId(sessionId);
  const { client: upstream, name: upstreamName, owned } = await connectUpstream(options.upstream);
  const mode = options.onToolDefinitions ?? 'hide';
  const failOpen = options.failOpen ?? false;
  const hidden = new Set<string>();
  /** The `outputSchema` of each listed tool that declares one: its results must keep fitting it. */
  const outputSchemas = new Map<string, Record<string, unknown>>();
  /** Tools that may be called: the latest check of their definitions was made, or failed and `failOpen` applied. */
  const callable = new Set<string>();
  /** Why the latest tool-definitions check failed, until one succeeds. */
  let definitionsError: unknown;
  const common = {
    ...(options.policyName ? { policyName: options.policyName } : {}),
    ...(options.profile ? { profile: options.profile } : {}),
    ...(options.subjectId ? { subjectId: options.subjectId } : {}),
    sessionId,
  };
  const check = (fields: Omit<InspectRequest, 'sessionId'>): Promise<InspectResponse> => {
    const req = { ...common, ...fields };
    return firewall.inspect(req, options.timeout ? { signal: AbortSignal.timeout(options.timeout) } : {});
  };
  const aboutTool = (toolName: string) => ({ ...options.toolSettings?.[toolName], toolName, toolServer: upstreamName });
  const passesUnchecked = (err: unknown): boolean => failOpen && failModeApplies(err);
  const onVerdict = options.onVerdict;
  const report = (event: VerdictEvent): void => {
    try {
      onVerdict?.({ server: upstreamName, ...event });
    } catch {
      // A logging callback never breaks the proxy.
    }
  };

  const upCaps = upstream.getServerCapabilities() ?? {};
  // listChanged: when the upstream's tools change, the proxy re-checks them and tells the client.
  const capabilities: ServerCapabilities = { tools: { listChanged: true } };
  if (upCaps.resources) capabilities.resources = {};
  if (upCaps.prompts) capabilities.prompts = {};

  const server = new Server(
    { name: PROXY_NAME, version: PROXY_VERSION },
    { capabilities, instructions: upstream.getInstructions() ?? undefined },
  );

  let screened = false;
  const screen = async (params: ListToolsRequest['params']): Promise<ListToolsResult> => {
    const listed = await upstream.listTools(params);
    const tools = listed.tools;
    for (const t of tools) {
      if (t.outputSchema) outputSchemas.set(t.name, t.outputSchema as Record<string, unknown>);
      else outputSchemas.delete(t.name);
    }
    const defs = tools.map((t) => ({
      name: t.name,
      ...(t.description ? { description: t.description } : {}),
      inputSchema: t.inputSchema as Record<string, unknown>,
      server: upstreamName,
    }));
    let verdict: InspectResponse;
    try {
      verdict = await check({ phase: 'TOOL_DEFINITIONS', tools: defs });
    } catch (err) {
      definitionsError = err;
      report({ phase: 'TOOL_DEFINITIONS', error: err });
      screened = false;
      const open = passesUnchecked(err);
      for (const t of tools) {
        if (open) callable.add(t.name);
        else callable.delete(t.name);
      }
      if (open) return { ...listed, tools: tools.filter((t) => !hidden.has(t.name)) };
      throw new McpError(
        ErrorCode.InternalError,
        failureText(err, 'The Autessa firewall could not check this server\'s tools, so they are withheld', 'Try again shortly.'),
      );
    }
    definitionsError = undefined;

    const withheld = withheldToolNames(verdict, defs);
    report({ phase: 'TOOL_DEFINITIONS', verdict, withheld: [...withheld] });
    if (!params?.cursor) callable.clear();
    // Withheld tools are remembered for the session: a tool is forgotten only when this check was sent its
    // definition and let it through (as the server does). A later page adds to what earlier pages withheld.
    for (const t of tools) {
      callable.add(t.name);
      hidden.delete(t.name);
    }
    for (const n of withheld) hidden.add(n);
    screened = true;
    if (mode === 'block' && withheld.size > 0) {
      throw new McpError(
        ErrorCode.InvalidRequest,
        `The Autessa firewall blocked this server's tools: ${[...withheld].join(', ')}.${reasonsText(verdict)}`,
      );
    }
    // A tool that stays but has findings (a flag, or monitor mode) carries them in its _meta.
    const annotated = (t: Tool): Tool => {
      const findings = (verdict.findings ?? []).filter((f) => f.toolName === t.name);
      return findings.length ? { ...t, _meta: { ...t._meta, 'autessa/firewall': { action: verdict.action, findings } } } : t;
    };
    return { ...listed, tools: tools.filter((t) => !withheld.has(t.name)).map(annotated) };
  };

  /** A client can call a tool it never listed: every page is checked first, so a withheld tool is never run. */
  const screenAll = async (): Promise<void> => {
    let cursor: string | undefined;
    do {
      cursor = (await screen(cursor ? { cursor } : undefined)).nextCursor;
    } while (cursor);
  };

  server.setRequestHandler(ListToolsRequestSchema, (req) => screen(req.params));

  // The upstream's tools changed: forget what was checked, check the new definitions, then tell the client so
  // it lists them again. Until the new check succeeds, fail-closed calls are refused (see below).
  let rescreen: Promise<void> | undefined;
  const offToolListChanged = onToolListChanged(upstream, () => {
    screened = false;
    callable.clear();
    rescreen = screenAll()
      .catch(() => {
        // `block` mode has named what it stopped; an unreachable firewall is retried on the next list or call.
      })
      .then(() => server.sendToolListChanged())
      .catch(() => {
        // The client may already be gone.
      });
  });

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const toolName = req.params.name;
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    if (rescreen) await rescreen;
    if (!screened) {
      try {
        await screenAll();
      } catch {
        // `block` mode has named what it stopped. A firewall that can't be reached is handled just below.
      }
    }
    if (hidden.has(toolName)) {
      // Refused here, without a TOOL_CALL check, and reported the way a BLOCK is.
      report({ phase: 'TOOL_CALL', toolName, verdict: TOOL_WITHHELD_VERDICT, payload: args });
      return errorText(blockedText('TOOL_CALL'));
    }
    if (!callable.has(toolName)) {
      const why = definitionsError === undefined ? undefined : permanentFailure(definitionsError);
      return errorText(
        why
          ? `The Autessa firewall could not check the definition of "${toolName}", so it did not run: ${why}`
          : `The Autessa firewall has not been able to check the definition of "${toolName}", so it did not run. Try again shortly.`,
      );
    }

    try {
      const v = await check({ phase: 'TOOL_CALL', ...aboutTool(toolName), args });
      report({ phase: 'TOOL_CALL', toolName, verdict: v, payload: args });
      // Approval can wait: the client can make the same call again in this conversation. The proxy can't ask the
      // person to verify, so that counts as a block.
      const d = decide(v, { canApprove: true });
      if (!d.proceed) return errorText(d.toolResult ?? blockedText('TOOL_CALL'));
    } catch (err) {
      report({ phase: 'TOOL_CALL', toolName, error: err });
      if (!passesUnchecked(err)) return errorText(failureText(err, `The Autessa firewall could not check this call, so "${toolName}" did not run`, 'Try again shortly.'));
    }

    const result = (await upstream.callTool(req.params)) as CallToolResult;

    try {
      const payload = resultPayload(result);
      const v = await check({ phase: 'TOOL_RESULT', ...aboutTool(toolName), result: payload as never });
      report({ phase: 'TOOL_RESULT', toolName, verdict: v, payload });
      const d = decide(v);
      if (!d.proceed) return errorText(d.toolResult ?? blockedText('TOOL_RESULT'));
      // A result that may go on, but with personal data or secrets masked: the client gets the masked version.
      const masked = redactedResult(result, v, outputSchemas.get(toolName));
      if (masked) return masked;
    } catch (err) {
      report({ phase: 'TOOL_RESULT', toolName, error: err });
      if (!passesUnchecked(err)) return errorText(failureText(err, `The Autessa firewall could not check the result of "${toolName}", so it was withheld`, ''));
    }
    return result;
  });

  if (upCaps.resources) {
    server.setRequestHandler(ListResourcesRequestSchema, (req) => upstream.listResources(req.params));
    server.setRequestHandler(ListResourceTemplatesRequestSchema, (req) => upstream.listResourceTemplates(req.params));
    server.setRequestHandler(ReadResourceRequestSchema, (req) => upstream.readResource(req.params));
  }
  if (upCaps.prompts) {
    server.setRequestHandler(ListPromptsRequestSchema, (req) => upstream.listPrompts(req.params));
    server.setRequestHandler(GetPromptRequestSchema, (req) => upstream.getPrompt(req.params));
  }

  return {
    server,
    upstream,
    sessionId,
    hiddenTools: hidden,
    async close() {
      offToolListChanged();
      await server.close();
      if (owned) await upstream.close();
    },
  };
}

export interface HttpProxyOptions extends Omit<FirewallProxyOptions, 'upstream' | 'sessionId'> {
  upstream: UpstreamSpec;
  /** Default 3334. */
  port?: number;
  /** Default 127.0.0.1. */
  host?: string;
  /** Default `/mcp`. */
  path?: string;
  /**
   * The bearer key every request must send (`Authorization: Bearer <key>`), compared in constant time.
   * Required when `host` is not a loopback address; optional on loopback (127.0.0.1, ::1, localhost).
   * At least 16 characters.
   */
  authKey?: string;
  /**
   * Browser origins allowed to call the proxy, besides localhost (`http://localhost:5173`, `https://app.example.com`).
   * A request with any other `Origin` header gets 403 (DNS-rebinding protection, as the MCP transport spec asks).
   * Requests without an `Origin` header (non-browser clients) and from localhost origins are always allowed.
   * The CLI reads `--allowed-origins` or env `AUTESSA_MCP_ALLOWED_ORIGINS` (comma-separated).
   */
  allowedOrigins?: string[];
}

/** The environment variable the CLI reads the HTTP bearer key from. */
export const AUTH_KEY_ENV = 'AUTESSA_MCP_FIREWALL_AUTH_KEY';
/** The shortest bearer key the HTTP proxy accepts. */
export const MIN_AUTH_KEY_LENGTH = 16;

/** True for an address only this machine can reach: 127.0.0.0/8, ::1 (also IPv4-mapped) and `localhost`. */
export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  const v4 = h.startsWith('::ffff:') ? h.slice('::ffff:'.length) : h;
  return isIP(v4) === 4 && v4.split('.')[0] === '127';
}

/** Constant-time check of an `Authorization` header against the key (SHA-256 digests, so lengths don't leak). */
export function bearerMatches(header: string | string[] | undefined, key: string): boolean {
  const value = typeof header === 'string' ? header : '';
  const m = /^Bearer[ \t]+(.+)$/i.exec(value.trim());
  const sent = m ? m[1]!.trim() : '';
  const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();
  const same = timingSafeEqual(digest(sent), digest(key));
  return same && m !== null;
}

/** The environment variable the CLI reads extra allowed origins from (comma-separated). */
export const ALLOWED_ORIGINS_ENV = 'AUTESSA_MCP_ALLOWED_ORIGINS';

/** `scheme://host[:port]` in lower case without a default port, or undefined for something that isn't an origin. */
function normalizeOrigin(value: string): string | undefined {
  const v = value.trim();
  if (v.toLowerCase() === 'null') return 'null';
  try {
    const u = new URL(v);
    if (u.origin === 'null' || u.pathname.replace(/\/$/, '') !== '' || u.search || u.hash || u.username || u.password) return undefined;
    return u.origin.toLowerCase();
  } catch {
    return undefined;
  }
}

/** True for a page served from this machine: `localhost` (and `*.localhost`), 127.0.0.0/8 and `[::1]`. */
function isLocalOrigin(origin: string): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]') return true;
  return /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * Builds the HTTP proxy's Origin check (DNS-rebinding protection). No `Origin` header (a non-browser client) and a
 * localhost origin are allowed; any other origin must be in `extra`. Throws on an entry of `extra` that isn't an
 * origin (`scheme://host[:port]`), so a typo doesn't silently allow nothing.
 */
export function originCheck(extra: ReadonlyArray<string> = []): (origin: string | string[] | undefined) => boolean {
  const allowed = new Set<string>();
  for (const e of extra) {
    if (!e.trim()) continue;
    const n = normalizeOrigin(e);
    if (!n) throw new Error(`Not an origin: "${e}". Use scheme://host[:port], for example https://app.example.com.`);
    allowed.add(n);
  }
  return (origin) => {
    if (origin === undefined) return true;
    if (typeof origin !== 'string') return false; // repeated Origin headers
    const n = normalizeOrigin(origin);
    if (!n) return false;
    return allowed.has(n) || (n !== 'null' && isLocalOrigin(n));
  };
}

/**
 * Serves the proxy over streamable HTTP. Each MCP session is its own conversation: its MCP session id is the
 * conversation id. All sessions share one upstream connection, and one `subjectId` when you set it.
 *
 * With `authKey`, every request needs `Authorization: Bearer <authKey>` (401 otherwise). Without one, the
 * proxy only starts on a loopback host: anyone who could reach it on a network address could use your
 * Autessa key and every tool of the wrapped server.
 */
export async function startHttpProxy(options: HttpProxyOptions): Promise<{ http: HttpServer; close(): Promise<void> }> {
  const originAllowed = originCheck(options.allowedOrigins);
  const bindHost = options.host ?? '127.0.0.1';
  const authKey = options.authKey === undefined ? undefined : options.authKey.trim();
  if (authKey !== undefined && authKey.length < MIN_AUTH_KEY_LENGTH) {
    throw new Error(`The HTTP auth key must be at least ${MIN_AUTH_KEY_LENGTH} characters.`);
  }
  if (!authKey && !isLoopbackHost(bindHost)) {
    throw new Error(`Refusing to serve HTTP on ${bindHost} without an auth key: anyone who can reach it could use your Autessa key and the wrapped server's tools. Set ${AUTH_KEY_ENV} (or pass --auth-key), or listen on 127.0.0.1.`);
  }
  const firewall = toFirewall(options);
  const up = await connectUpstream(options.upstream);
  const path = options.path ?? '/mcp';
  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; proxy: FirewallProxy }>();
  const { upstream: _ignored, port, host: _h, path: _p, authKey: _k, allowedOrigins: _o, ...rest } = options;

  const send = (res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
  };

  const readJson = async (req: IncomingMessage): Promise<unknown> => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    return text ? JSON.parse(text) : undefined;
  };

  const http = createHttpServer((req, res) => {
    void (async () => {
      // Before anything else (sessions included): a web page on another site must not reach the proxy through
      // the user's browser, for example after rebinding its own domain name to 127.0.0.1.
      if (!originAllowed(req.headers.origin)) {
        return send(res, 403, `Forbidden: this Origin is not allowed. Add it to ${ALLOWED_ORIGINS_ENV} (or --allowed-origins) if it should be.`);
      }
      // Before anything else (sessions included), so an unauthenticated caller learns nothing.
      if (authKey && !bearerMatches(req.headers.authorization, authKey)) {
        return send(res, 401, 'Unauthorized: send Authorization: Bearer <key>.', { 'WWW-Authenticate': 'Bearer' });
      }
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== path) return send(res, 404, `Not found. The MCP endpoint is ${path}.`);
      const sid = req.headers['mcp-session-id'];
      const existing = typeof sid === 'string' ? sessions.get(sid) : undefined;
      if (existing) return existing.transport.handleRequest(req, res);
      if (req.method !== 'POST') return send(res, 400, 'No valid session. Start with an initialize request.');
      const body = await readJson(req);
      if (!isInitializeRequest(body)) return send(res, 400, 'No valid session. Start with an initialize request.');
      const sessionId = randomUUID();
      const proxy = await createFirewallProxy({ ...rest, firewall, sessionId, upstream: { client: up.client, name: up.name } });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => sessionId,
        onsessioninitialized: (id) => void sessions.set(id, { transport, proxy }),
      });
      transport.onclose = () => {
        if (transport.sessionId) sessions.delete(transport.sessionId);
        void proxy.close(); // also drops its tools/list_changed listener; the shared upstream stays open
      };
      await proxy.server.connect(transport);
      await transport.handleRequest(req, res, body);
    })().catch((err) => {
      if (!res.headersSent) send(res, 500, (err as Error)?.message ?? 'Internal error');
    });
  });

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(port ?? 3334, bindHost, () => resolve());
  });
  return {
    http,
    async close() {
      for (const { transport } of sessions.values()) await transport.close();
      await new Promise<void>((r) => http.close(() => r()));
      if (up.owned) await up.client.close();
    },
  };
}
