# @autessa/mcp-firewall

> Early release (0.x): APIs may change before 1.0.

**What the proxy checks.** It sits between an MCP client and one MCP server, so it sees tools and nothing else.

| Point | Checked | When the policy stops it |
|---|---|---|
| `TOOL_DEFINITIONS` (preview) | Yes, on every `tools/list` | The unsafe tools are hidden (or the whole list fails, or they're only annotated: see [Tool definitions](#tool-definitions-preview)) |
| `TOOL_CALL` | Yes, every call | The call never reaches the server |
| `TOOL_RESULT` | Yes, every result (`content` and `structuredContent`) | The result is withheld |
| `USER_INPUT` | **No.** The proxy never sees the person's messages | |
| `FINAL_RESPONSE` | **No.** The proxy never sees the model's reply | |
| `VOICE` | **No** | |
| Resources and prompts | **No.** Passed through unchanged | |

To check user messages and replies too, use an adapter for your chat framework, or call the firewall from your app.

**What takes more than one line.** Wrapping a server is one command. These need more:

| Feature | What it needs |
|---|---|
| Policy, profile, fail-open, time limit, verdict log | One flag each: `--policy`, `--profile`, `--fail-open`, `--timeout`, `--log-verdicts` |
| Per-person checks (who the user is) | Code only: `createFirewallProxy({ subjectId })`. There's no command-line flag. `startHttpProxy` uses one `subjectId` for every session, so run one proxy per person if you need it |
| Your own conversation id | Code only: `createFirewallProxy({ sessionId })`. Otherwise each proxy (stdio) or each MCP session (HTTP) gets a random one. Make the id on your server; never take it from the end user |
| Verification (Ask to verify, word of the day, duress word) | Your app. The proxy doesn't run a challenge: a call that needs one returns an error with the question. Your app asks the person and calls `/clients/aaf/challenge/start` and `/verify` with the firewall session id; then the call can be made again. That needs code: use `createFirewallProxy` and give it your own `sessionId` (or read `proxy.sessionId`). The command-line proxy never shows its session id, and `startHttpProxy` gives each MCP session a random id it doesn't expose, so a challenge can't be completed from either |
| Wait for approval | Not supported. The call is refused with a message that it needs a person's approval; the proxy can't wait for or use an approval |

For anyone connecting MCP servers they don't fully control to Claude Code, Claude Desktop, Cursor, VS Code or their own agents: a poisoned tool description or a hijacked result can steer your model or leak your data. Put the Autessa AI Application Firewall in front of any MCP server.

Needs Node.js 20 or later. Tested with `@modelcontextprotocol/sdk` 1.32.2. The proxy sits between your MCP client and the server and checks three things:

- **Tool definitions** (preview): every time the client lists tools, the firewall looks for poisoned descriptions, hidden instructions, excessive permissions, and definitions that changed since it first saw them. Unsafe tools are hidden.
- **Tool calls:** each call is checked before it reaches the server. Blocked calls never run.
- **Tool results:** each result is checked before your model sees it, both its `content` and its `structuredContent`. Blocked results are withheld.

## Quickstart

**1. Install**

Today, nothing is on npm yet, so build from a clone. The repos are private for now, so you need read access to them. Sign in first: `gh auth login`, then `gh auth setup-git`.

```bash
git clone https://github.com/Autessa-Inc/autessa-mcp
cd autessa-mcp
npm ci
npm run build
```

Wherever this page says `npx -y @autessa/mcp-firewall`, use `node /full/path/to/autessa-mcp/packages/mcp-firewall/dist/cli.js` for now.

After release: `npm install -g @autessa/mcp-firewall`, or let `npx` fetch it on first run.

**2. Set your key** (an Autessa API key allowed to use the firewall):

```bash
export AUTESSA_API_KEY="<keyId>:<secret>"
```

On Windows (PowerShell):

```powershell
$env:AUTESSA_API_KEY = "<keyId>:<secret>"
```

**3. Wrap a server.** Put the firewall command first and the server you already use after `--`.

Claude Code:

```bash
claude mcp add notes --env AUTESSA_API_KEY="$AUTESSA_API_KEY" -- \
  npx -y @autessa/mcp-firewall -- npx -y your-notes-mcp-server
```

On Windows (PowerShell):

```powershell
# Quote '--': unquoted, PowerShell can drop it before claude sees it.
claude mcp add notes --env AUTESSA_API_KEY="$env:AUTESSA_API_KEY" '--' `
  npx -y @autessa/mcp-firewall '--' npx -y your-notes-mcp-server
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "notes": {
      "command": "npx",
      "args": ["-y", "@autessa/mcp-firewall", "--", "npx", "-y", "your-notes-mcp-server"],
      "env": { "AUTESSA_API_KEY": "<keyId>:<secret>" }
    }
  }
}
```

Cursor (`.cursor/mcp.json` in your project, or `~/.cursor/mcp.json` for every project):

```json
{
  "mcpServers": {
    "notes": {
      "command": "npx",
      "args": ["-y", "@autessa/mcp-firewall", "--", "npx", "-y", "your-notes-mcp-server"],
      "env": { "AUTESSA_API_KEY": "${env:AUTESSA_API_KEY}" }
    }
  }
}
```

VS Code (`.vscode/mcp.json`; VS Code asks for the key once and stores it securely, so it is never written to the file):

```json
{
  "inputs": [{ "type": "promptString", "id": "autessa-api-key", "description": "Autessa API key", "password": true }],
  "servers": {
    "notes": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@autessa/mcp-firewall", "--", "npx", "-y", "your-notes-mcp-server"],
      "env": { "AUTESSA_API_KEY": "${input:autessa-api-key}" }
    }
  }
}
```

**Expected result:** the server works as before, minus anything unsafe. When your policy enforces, a tool whose description tells the model to do something it shouldn't is missing from the list, and a call to it returns:

```
The tool "read_notes" was withheld by the Autessa firewall because its definition looked unsafe. Reason: TOOL_WITHHELD. A company admin can review it in the firewall's tool definitions.
```

A blocked call returns `The Autessa firewall blocked this call to "get_weather". Reason: PROMPT_INJECTION.` Every check shows up in Autessa under Firewall → Events. Under a new account's default policy (monitor mode) nothing is hidden or blocked: the unsafe tool is listed with its findings in `_meta["autessa/firewall"]` (see [Monitor mode](#monitor-mode) below).

## Reference

### Command line

```
autessa-mcp-firewall [options] -- <command> [args...]   # wrap a local (stdio) server
autessa-mcp-firewall [options] --upstream-url <url>     # wrap a remote (HTTP) server
```

| Option | What it does |
|---|---|
| `--policy <name>` | The firewall policy to apply. Default: your company's default policy. |
| `--profile fast\|balanced\|thorough` | Which detection layers run (preview). |
| `--on-tool-definitions hide\|block\|flag` | What to do with unsafe tool definitions. Default `hide`. |
| `--fail-open` | If a check can't run (the firewall is unreachable, errors or times out), let traffic through. Default: block. |
| `--timeout <ms>` | Longest one check may take, retries included. Default: the client's own timeout (30 s per attempt). Running out of time counts as a failed check. |
| `--upstream-name <name>` | Name used to pin tool definitions. Default: the server's own name. |
| `--transport stdio\|http` | How your client connects to the proxy. Default `stdio`. |
| `--port`, `--host` | For `--transport http`. Default `3334`, `127.0.0.1`. |
| `--auth-key <key>` | For `--transport http`: every request must send `Authorization: Bearer <key>` (compared in constant time; anything else gets 401). At least 16 characters. **Required on any host other than loopback** (`127.0.0.1`, `::1`, `localhost`): without one the proxy refuses to start there, because anyone who could reach it could use your Autessa key and the wrapped server's tools. Optional on loopback, which works without a key as before. Env: `AUTESSA_MCP_FIREWALL_AUTH_KEY` (preferred: a command-line flag is visible to other users of the machine). |
| `--allowed-origins <a,b>` | For `--transport http`: browser origins allowed to call the proxy besides localhost, comma-separated (`https://app.example.com`). A request whose `Origin` header is anything else gets 403, so a web page can't reach the proxy through the user's browser (DNS-rebinding protection, as the MCP transport spec asks). Requests with no `Origin` (non-browser MCP clients) and from `localhost`, `127.0.0.1` or `[::1]` are always allowed. Env: `AUTESSA_MCP_ALLOWED_ORIGINS`. The proxy sends no CORS headers, so this doesn't let a page on another origin call it from the browser; it only helps when the page and the proxy share an origin (for example behind a reverse proxy). |
| `--log-verdicts [stderr\|<file>]` | Log every verdict as one JSON line: time, phase, server, tool, action, `enforced`, reasons, finding kinds, withheld tools and event id. Goes to stderr (the default; stdout is the MCP channel) or is appended to a file. Off by default. Env: `AUTESSA_MCP_LOG_VERDICTS`. |
| `--log-payloads` | Also log tool arguments and results. Off by default, because they can hold personal data. Env: `AUTESSA_MCP_LOG_PAYLOADS=1`. |

### Tool definitions (preview)

On every upstream `tools/list` the proxy sends all definitions (name, description, input schema, server name) to the firewall's `TOOL_DEFINITIONS` check. Findings have a `kind`: `TOOL_POISONING`, `DEFINITION_CHANGED`, `HIDDEN_INSTRUCTIONS` or `EXCESSIVE_PERMISSION`. The firewall remembers each definition per (server, name) the first time it sees it, so a server that quietly changes a tool later is caught.

| Mode | Result |
|---|---|
| `hide` | Unsafe tools are left out of the list, and calls to them are refused, even from a client that never listed tools. Only the tools the verdict names (`withheldTools`, or findings with a `toolName`) are left out. A refused call is not sent to the firewall; it is reported to `onVerdict` as a `TOOL_CALL` BLOCK with reason `TOOL_WITHHELD`. A withheld tool stays refused for the session until a later check is sent its definition and lets it through, even if a later listing leaves it out. |
| `block` | The whole list fails with a message naming the unsafe tools. |
| `flag` | Every tool is listed; flagged ones carry the findings in `_meta["autessa/firewall"]`. |

When the server's tools change (it sends `notifications/tools/list_changed`), the proxy re-checks the new definitions, then forwards the notification so your client lists the tools again. The proxy declares `tools.listChanged`.

A changed definition stays withheld until a company admin approves it. That happens signed in to Autessa, in the firewall's tool definitions: an API key can list pins but never approve one.

### Calls and results

| Verdict | Tool call | Tool result |
|---|---|---|
| `ALLOW`, `FLAG` | forwarded | returned |
| `BLOCK` | not run; error result with the reason | withheld; error result with the reason |
| `CHALLENGE` | not run; the message includes the challenge prompt | withheld; error result with the reason |
| `REQUIRE_APPROVAL` | not run; the message says it needs approval | withheld; error result with the reason |
| `DURESS` | not run; an ordinary result that says only `That isn't available right now.` | withheld; the same ordinary result |

**Duress.** When the person uses their duress word, the decision is `DURESS`. At a tool call the tool doesn't run, and at a tool result the result is withheld; the model is told only "That isn't available right now." — the same answer an Autessa agent gives. Never show `DURESS` to the person.

The proxy returns that sentence as a normal tool result (not an error), with no code or reason, and ignores the policy's `safeReply` for it. `onVerdict` and the verdict log still record `DURESS` for you; keep them out of anything the person can see. In monitor mode (`enforced: false`) the tool runs, as with every other verdict.

**Masked results.** When a result may go on but the verdict carries `redactedText` (the result with personal data and secrets masked), the client gets the masked version, never the original: `content` and `structuredContent` are each replaced by their masked form. If the masked text can't be matched back to them, the client gets it as a single text block. For a tool that declares an `outputSchema`, masked data that no longer fits the schema (a card number stored as a JSON number, say) can't be sent as `structuredContent`, so the client gets the masked text as an error result instead of a schema error. In monitor mode (`enforced: false`) the result is returned unchanged. The server sends `redactedText` for results only, so tool-call arguments are forwarded as the client sent them.

### Limitations

The proxy checks tools only. Resources and prompts from the upstream server are passed through unchanged.

### Monitor mode

When the policy sends its own reply (`safeReply`) with a blocked call or result, the proxy returns that text as the tool error instead of its built-in message.

When your policy is in monitor mode, verdicts come back with `enforced: false`. The proxy then withholds and blocks nothing: every tool is listed (flagged ones carry their findings in `_meta["autessa/firewall"]`), every call runs and every result is returned. The verdict log and `onVerdict` still show what the policy would have done.

### When the firewall is unreachable

By default the proxy fails closed: tools are withheld and calls do not run, with a plain message saying why. A call to a tool whose definition the firewall has never checked (because the check failed, or the tool was not in the last listing) is refused too. Pass `--fail-open` (`failOpen: true`) to let traffic through instead, and `--timeout <ms>` (`timeout`) to cap how long a check may take.

### Use it from code

```ts
import { createFirewallProxy, createVerdictLogger } from '@autessa/mcp-firewall';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const proxy = await createFirewallProxy({
  upstream: { command: 'npx', args: ['-y', 'your-notes-mcp-server'] },
  policyName: 'default',
  subjectId: user.id, // the person this proxy serves, from your own sign-in
  onToolDefinitions: 'hide',
  onVerdict: createVerdictLogger({ destination: 'stderr' }), // or your own (event) => { ... }
});
await proxy.server.connect(new StdioServerTransport());
```

`onVerdict` receives `{ phase, server, toolName?, verdict?, withheld?, payload?, error? }`. `createVerdictLogger({ destination, includePayloads })` leaves `payload` (tool arguments and results) out unless `includePayloads` is true.

`upstream` can also be `{ url, headers? }` for an HTTP server, or `{ client }` for an MCP `Client` you already connected. `startHttpProxy(options)` serves the proxy over streamable HTTP; each MCP session gets its own firewall session id. Pass `authKey` to require `Authorization: Bearer <authKey>` on every request; it is required (the call throws without it) when `host` is not a loopback address. It checks the `Origin` header of every request: no header and localhost origins are allowed, other origins only when listed in `allowedOrigins` (403 otherwise). The proxy sends no CORS headers and doesn't answer a browser's preflight (`OPTIONS`) request, so a page on another origin, even a listed one or a localhost page on another port, still can't call it from the browser. `allowedOrigins` only helps when the page and the proxy share an origin, for example behind a reverse proxy that serves both the page and `/mcp`. Leave `sessionId` out to get a new random id per proxy, or pass one your server made for the conversation; don't use a fixed id or one the end user sends.

## License

Apache-2.0
