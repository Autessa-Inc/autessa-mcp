import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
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
  withheldToolNames,
  isSignedSessionId,
  UNCHECKED_CALL,
  type CheckOptions,
  type FirewallSessionOptions,
  type InspectRequest,
  type InspectResponse,
} from '@autessa/firewall';
import type { VerdictEvent, VerificationEvent } from './verdict';

export { createVerdictLogger, type VerdictEvent, type VerdictLogOptions, type VerificationEvent } from './verdict';
/** Re-exported from `@autessa/firewall`, so the verdict helpers are the same functions everywhere. */
export { decide, stops, withheldToolNames } from '@autessa/firewall';

export const PROXY_NAME = 'autessa-mcp-firewall';
export const PROXY_VERSION = '0.4.0';

/** What to do when the firewall withholds tools: leave them out of the list, or fail the whole list. */
export type ToolDefinitionMode = 'hide' | 'block';

/**
 * What you know about a tool: it needs a verified person (`toolGated`), it returns sensitive records
 * (`toolDisclosure: { sensitive: true }`), or its kind (`toolType`, for example `SEND_EMAIL`). These can only add
 * protection: what the agent's config says about the tool comes first.
 */
export type ToolSettings = Pick<InspectRequest, 'toolGated' | 'toolDisclosure' | 'toolType'>;

/** Where the upstream MCP server is. */
export type UpstreamSpec =
  | { client: Client; name?: string }
  | { url: string; headers?: Record<string, string>; name?: string }
  /** `env`: what the server gets. Default: everything this process has, except the `AUTESSA_` variables. */
  | { command: string; args?: string[]; env?: Record<string, string>; cwd?: string; name?: string };

export interface FirewallProxyOptions {
  upstream: UpstreamSpec;
  /** A Firewall, an Autessa client, or client options. Defaults to env AUTESSA_API_KEY. */
  firewall?: Firewall | AutessaClient | AutessaClientOptions;
  /** How conversation ids are signed (`secret`, `environment`). Not used when `firewall` is a `Firewall`: give it there. */
  sessions?: FirewallSessionOptions;
  /**
   * Which external agent this is: its firewall config in Autessa decides. Default: the `firewall`'s own, else env
   * `AUTESSA_FIREWALL_ID`. Without one the proxy doesn't start.
   */
  firewallId?: string;
  /**
   * Your own id for the signed-in person, the same one for the whole conversation. It comes from your server, never from
   * the client or the model, because Autessa can't check that it is the right person. Without it nobody can verify, and
   * limits for each person can't count.
   */
  subjectId?: string;
  /** On a phone call to an Autessa number: the `callId` your agent got when the call started. */
  callId?: string;
  /** True when the person speaks their answers. A verification is then worded for it. */
  voice?: boolean;
  /** Where the person is (`ip`, `country`, `userAgent`), to spot unusual behavior. */
  origin?: CheckOptions['origin'];
  /** Settings per tool, by tool name. Sent with the tool's calls and results. */
  toolSettings?: Record<string, ToolSettings>;
  /** Tool-definition handling on every tools/list. Default `hide`. */
  onToolDefinitions?: ToolDefinitionMode;
  /**
   * If Autessa can't be reached, doesn't answer in time or fails, let traffic through. Default false: the tools are
   * withheld, the call is refused, or the result is held back. It never counts for a refusal (of the key, the request or
   * the session id), an answer that isn't a verdict, or a result that waits.
   */
  failOpen?: boolean;
  /**
   * Longest a single check may take, in milliseconds, retries included. Default: the client's own timeout
   * (30 s). A check with an AI review can take about 20 seconds, so with less than 25 you can miss an answer.
   * A check that runs out of time counts as a failure (see `failOpen`).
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
  /**
   * Called when a call or a result waits for the person to verify, or when they can't. The proxy can't ask them: it tells
   * the model to. Your app asks, sends their answer with `firewall.handleChallenge(challenge.challengeId, answer)`, and the
   * model makes the same call again.
   */
  onVerification?: (event: VerificationEvent) => void;
}

export interface FirewallProxy {
  /** The downstream MCP server. Connect it to a transport. */
  server: Server;
  /** The connected upstream client. */
  upstream: Client;
  /** The conversation id of every check. */
  sessionId: string;
  /** The Firewall of this proxy. Its `handleChallenge` takes the person's answer. */
  firewall: Firewall;
  /**
   * Tools withheld in this session: hidden from tools/list and refused (reason `TOOL_WITHHELD`) if called. A tool
   * is forgotten when a later check is sent its definition and lets it through.
   */
  readonly hiddenTools: ReadonlySet<string>;
  /** Closes the downstream server, and the upstream if this proxy opened it. */
  close(): Promise<void>;
}

/** The Firewall to use. Throws when nobody said which agent it is for: every check would fail. */
function toFirewall(options: Pick<FirewallProxyOptions, 'firewall' | 'firewallId' | 'sessions'>): Firewall {
  const f = options.firewall;
  const firewall =
    f instanceof Firewall
      ? f
      : new Firewall(f, { ...(options.firewallId ? { firewallId: options.firewallId } : {}), ...(options.sessions ? { sessions: options.sessions } : {}) });
  if (!(options.firewallId ?? firewall.firewallId)?.trim()) throw new TypeError(NO_FIREWALL_ID);
  return firewall;
}

export const NO_FIREWALL_ID =
  "The Autessa firewall needs to know which external agent this is. Set AUTESSA_FIREWALL_ID, or pass a firewallId (--firewall-id). It is on the agent's page in Autessa.";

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
  const { env, leftOut } = serverEnvironment(process.env);
  try {
    await client.connect(
      new StdioClientTransport({
        command: spec.command,
        args: spec.args ?? [],
        env: spec.env ?? env,
        ...(spec.cwd ? { cwd: spec.cwd } : {}),
        stderr: 'inherit',
      }),
    );
  } catch (err) {
    const without = spec.env || leftOut.length === 0 ? '' : ` It doesn't get these variables of the proxy's own: ${leftOut.join(', ')}.`;
    throw new Error(`The server to wrap (${spec.command}) didn't start: ${(err as Error)?.message ?? err}.${without}`, { cause: err });
  }
  const base = spec.command.split(/[\\/]/).pop() ?? spec.command;
  return { client, name: spec.name ?? client.getServerVersion()?.name ?? base, owned: true };
}

/** What a wrapped server gets of this process's environment. The key and the other `AUTESSA_` variables are the proxy's own. */
function serverEnvironment(own: NodeJS.ProcessEnv): { env: Record<string, string>; leftOut: string[] } {
  const env: Record<string, string> = {};
  const leftOut: string[] = [];
  for (const [name, value] of Object.entries(own)) {
    if (/^AUTESSA_/i.test(name)) leftOut.push(name);
    else if (value !== undefined) env[name] = value;
  }
  return { env, leftOut: leftOut.sort() };
}

function reasonsText(verdicts: readonly InspectResponse[]): string {
  const reasons = verdicts.flatMap((v) => [...(v.reasons ?? []), ...(v.findings ?? []).map((f) => f.kind ?? f.code).filter((x): x is string => !!x)]);
  const unique = [...new Set(reasons)];
  return unique.length ? ` Reason: ${unique.join(', ')}.` : '';
}

/**
 * Why a check failed, when retrying won't help: for example the key is wrong or may not use the firewall, Autessa
 * doesn't know the `firewallId`, the session id was refused, or the answer wasn't a verdict. Undefined for failures that may pass on
 * a retry (Autessa unreachable, a timeout, too many requests or a server error).
 */
export function permanentFailure(err: unknown): string | undefined {
  if (!(err instanceof AutessaError) || failModeApplies(err) || err.status === 429) return undefined;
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
/**
 * What the TOOL_RESULT check reads. A result can carry `structuredContent` and `content` side by side, and
 * clients often give the model `content`, so both are checked: an unsafe `content` can't hide behind a harmless
 * `structuredContent`.
 */
function resultPayload(result: CallToolResult): unknown {
  const content = result.content?.length ? result.content : undefined;
  const payload = result.structuredContent && content ? { structuredContent: result.structuredContent, content } : (result.structuredContent ?? content ?? null);
  if (payload) wholeResults.set(payload, result);
  return payload;
}

/** The whole result (its `_meta` and `isError` too) of a payload that waits for the person, for as long as it is kept. */
const wholeResults = new WeakMap<object, CallToolResult>();

/** Most pages of an upstream's tool list that are read. */
const MAX_PAGES = 1000;

/** A result that waited, as the upstream gave it. */
function keptResult(payload: unknown): CallToolResult {
  const whole = isRecord(payload) || Array.isArray(payload) ? wholeResults.get(payload) : undefined;
  if (whole) return whole;
  return payload === null || payload === undefined ? { content: [] } : errorText(isRecord(payload) && typeof payload['error'] === 'string' ? payload['error'] : JSON.stringify(payload));
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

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
 * Wraps an upstream MCP server with the Autessa firewall. Its tool list is checked as TOOL_DEFINITIONS, every call as
 * TOOL_CALL, and every result as TOOL_RESULT. A call the firewall changes reaches the upstream with the arguments it may
 * have, and a result that waits for the person is kept, so the same call later gets it without running again.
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
  /** Tools that may be called: the latest check of their definitions was made, or failed and `failOpen` applied. */
  const callable = new Set<string>();
  /** The upstream's tools, all pages, as it last listed them. Undefined: ask it again. */
  let listed: Tool[] | undefined;
  /** What the latest check found about single tools. */
  let found: InspectResponse[] = [];
  /** Why the latest tool-definitions check failed, until one succeeds. */
  let definitionsError: unknown;
  const about = {
    ...(options.firewallId ? { firewallId: options.firewallId } : {}),
    ...(options.subjectId ? { subjectId: options.subjectId } : {}),
    ...(options.callId ? { callId: options.callId } : {}),
    ...(options.voice ? { voice: true } : {}),
    ...(options.origin ? { origin: options.origin } : {}),
  };
  const passesUnchecked = (err: unknown): boolean => failOpen && failModeApplies(err);
  /** A logging callback never breaks the proxy. */
  const tell = <E extends { server?: string }>(callback: ((event: E) => void) | undefined, event: E): void => {
    try {
      callback?.({ ...event, server: upstreamName });
    } catch {
      // The step goes on as the firewall said.
    }
  };
  const report = (event: VerdictEvent): void => tell(options.onVerdict, event);

  /** `opts` with the time one check may take. */
  const limited = <O extends CheckOptions>(opts: O | undefined): O & CheckOptions => {
    if (!options.timeout) return { ...opts } as O;
    const limit = AbortSignal.timeout(options.timeout);
    return { ...(opts as O), signal: opts?.signal ? AbortSignal.any([opts.signal, limit]) : limit };
  };
  /** Makes a check, and reports its verdict, or why it failed. */
  const reported = async (event: VerdictEvent, check: Promise<InspectResponse>): Promise<InspectResponse> => {
    try {
      const verdict = await check;
      report({ ...event, verdict });
      return verdict;
    } catch (err) {
      report({ ...event, error: err });
      throw err;
    }
  };
  /** The firewall, with the time limit and the reports on every check that `runTool` makes. */
  const watched = Object.create(firewall, {
    checkToolCall: {
      value: ((id, toolName, args, opts) =>
        reported({ phase: 'TOOL_CALL', toolName, payload: args }, firewall.checkToolCall(id, toolName, args, limited(opts)))) satisfies Firewall['checkToolCall'],
    },
    checkToolResult: {
      value: ((id, toolName, result, opts) =>
        reported({ phase: 'TOOL_RESULT', toolName, payload: result }, firewall.checkToolResult(id, toolName, result, limited(opts)))) satisfies Firewall['checkToolResult'],
    },
  }) as Firewall;

  const upCaps = upstream.getServerCapabilities() ?? {};
  // listChanged: when the upstream's tools change, the proxy re-checks them and tells the client.
  const capabilities: ServerCapabilities = { tools: { listChanged: true } };
  if (upCaps.resources) capabilities.resources = {};
  if (upCaps.prompts) capabilities.prompts = {};

  const server = new Server(
    { name: PROXY_NAME, version: PROXY_VERSION },
    { capabilities, instructions: upstream.getInstructions() ?? undefined },
  );

  /** All the upstream's tools. They are checked as one list, so a tool can't hide on a later page. */
  const listAll = async (): Promise<Tool[]> => {
    const tools: Tool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const { tools: more, nextCursor } = await upstream.listTools(cursor ? { cursor } : undefined);
      tools.push(...more);
      if (!nextCursor || nextCursor === cursor) break;
      cursor = nextCursor;
    }
    return tools;
  };

  /**
   * The tools the client may have. `toolsToOffer` sends the list only when it is new, changed, or when the agent's settings
   * changed, so this can be asked before every call. Throws when the list can't be checked, or in `block` mode.
   */
  const screen = async (again: boolean): Promise<Tool[]> => {
    if (again || !listed) listed = await listAll();
    const tools = listed;
    const before = found;
    found = [];
    const defs = tools.map((tool) => ({
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      inputSchema: tool.inputSchema as Record<string, unknown>,
      server: upstreamName,
      tool,
    }));
    let offered: typeof defs;
    try {
      offered = await firewall.toolsToOffer(sessionId, defs, {
        ...limited(about),
        onVerdict: (verdict, phase) => {
          found.push(verdict);
          report({ phase, verdict, withheld: [...withheldToolNames(verdict, defs)] });
        },
      });
    } catch (err) {
      report({ phase: 'TOOL_DEFINITIONS', error: err });
      definitionsError = err;
      const open = passesUnchecked(err);
      callable.clear();
      if (open) {
        for (const t of tools) callable.add(t.name);
        return tools.filter((t) => !hidden.has(t.name));
      }
      throw new McpError(
        ErrorCode.InternalError,
        failureText(err, 'The Autessa firewall could not check this server\'s tools, so they are withheld', 'Try again shortly.'),
      );
    }
    definitionsError = undefined;
    if (!found.length) found = before; // nothing was sent, so what was found still holds

    const names = new Set(offered.map((t) => t.name));
    const withheld = tools.map((t) => t.name).filter((n) => !names.has(n));
    // Withheld tools are remembered for the session: a tool is forgotten only when a check was sent its definition and let
    // it through (as the server does).
    callable.clear();
    for (const t of tools) {
      callable.add(t.name);
      hidden.delete(t.name);
    }
    for (const n of withheld) hidden.add(n);
    if (mode === 'block' && withheld.length > 0) {
      throw new McpError(ErrorCode.InvalidRequest, `The Autessa firewall blocked this server's tools: ${withheld.join(', ')}.${reasonsText(found)}`);
    }
    // A tool that stays but has findings (something that is only recorded) carries them in its _meta.
    return offered.map(({ tool }) => {
      const verdict = found.find((v) => v.findings?.some((f) => f.toolName === tool.name));
      const findings = verdict?.findings?.filter((f) => f.toolName === tool.name);
      return findings ? { ...tool, _meta: { ...tool._meta, 'autessa/firewall': { action: verdict!.action, findings } } } : tool;
    });
  };

  // One list at a time: they share what was found.
  let screening: Promise<unknown> = Promise.resolve();
  const screenNext = (again: boolean): Promise<Tool[]> => {
    const next = screening.then(() => screen(again));
    screening = next.catch(() => undefined);
    return next;
  };

  server.setRequestHandler(ListToolsRequestSchema, async (): Promise<ListToolsResult> => ({ tools: await screenNext(true) }));

  // The upstream's tools changed: forget what was checked, check the new definitions, then tell the client so
  // it lists them again. Until the new check succeeds, fail-closed calls are refused (see below).
  let rescreen: Promise<void> | undefined;
  const offToolListChanged = onToolListChanged(upstream, () => {
    listed = undefined;
    callable.clear();
    rescreen = screenNext(true)
      .then(() => undefined)
      .catch(() => {
        // `block` mode has named what it stopped; an unreachable firewall is retried on the next list or call.
      })
      .then(() => server.sendToolListChanged())
      .catch(() => {
        // The client may already be gone.
      });
  });

  server.setRequestHandler(CallToolRequestSchema, async (req, { signal }) => {
    const toolName = req.params.name;
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    if (rescreen) await rescreen;
    try {
      // A client can call a tool it never listed, and the settings can have changed since it did.
      await screenNext(false);
    } catch {
      // `block` mode has named what it stopped. A firewall that can't be reached is handled just below.
    }
    if (hidden.has(toolName)) {
      // Refused here, without a TOOL_CALL check, and reported the way a BLOCK is.
      report({ phase: 'TOOL_CALL', toolName, verdict: TOOL_WITHHELD_VERDICT, payload: args });
      return errorText(decide(TOOL_WITHHELD_VERDICT, { phase: 'TOOL_CALL' }).toolResult!);
    }
    if (!callable.has(toolName)) {
      const why = definitionsError === undefined ? undefined : permanentFailure(definitionsError);
      return errorText(
        why
          ? `The Autessa firewall could not check the definition of "${toolName}", so it did not run: ${why}`
          : `The Autessa firewall has not been able to check the definition of "${toolName}", so it did not run. Try again shortly.`,
      );
    }

    let output: CallToolResult | undefined;
    let failure: { error: unknown } | undefined;
    let last: { verdict: InspectResponse; phase: 'TOOL_CALL' | 'TOOL_RESULT' } | undefined;
    const run = await watched.runTool(
      sessionId,
      {
        name: toolName,
        args,
        run: async (allowed) => {
          signal.throwIfAborted(); // given up since the call was checked
          // Only the arguments the firewall let through. Everything else of the request stays as it is.
          const params = { ...req.params, ...(req.params.arguments || Object.keys(allowed).length ? { arguments: allowed } : {}) };
          try {
            output = (await upstream.callTool(params, undefined, { signal })) as CallToolResult;
          } catch (error) {
            // Clients give the model what an error says, so that is checked like a result.
            failure = { error };
            return { error: error instanceof Error ? error.message : String(error) };
          }
          return resultPayload(output);
        },
      },
      {
        ...about,
        ...options.toolSettings?.[toolName],
        toolServer: upstreamName,
        signal,
        ...(failOpen ? { failOpen: true } : {}),
        onVerdict: (verdict, phase) => void (last = { verdict, phase: phase as 'TOOL_CALL' | 'TOOL_RESULT' }),
      },
    );
    signal.throwIfAborted();
    if (run.ok) {
      if (failure) throw failure.error;
      return output ?? keptResult(run.result);
    }
    if (last && !run.error) {
      const { hold } = decide(last.verdict, { phase: last.phase, canVerify: true, canChangeArgs: true });
      if (run.cantVerify || hold?.kind === 'VERIFY') {
        tell(options.onVerification, {
          phase: last.phase,
          sessionId,
          toolName,
          ...(run.cantVerify ? { cantVerify: run.cantVerify } : {}),
          ...(run.cantVerify?.until ? { until: run.cantVerify.until } : {}),
          ...(hold?.kind === 'VERIFY' ? { challenge: { ...last.verdict.challenge, challengeId: hold.id } } : {}),
        });
      }
    }
    const why = run.error && permanentFailure(run.error);
    return errorText(`${run.text ?? UNCHECKED_CALL}${why ? ` (${why})` : ''}`);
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
    firewall,
    sessionId,
    hiddenTools: hidden,
    async close() {
      offToolListChanged();
      await server.close();
      if (owned) await upstream.close();
    },
  };
}

export interface HttpProxyOptions extends Omit<FirewallProxyOptions, 'upstream' | 'sessionId' | 'callId'> {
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
