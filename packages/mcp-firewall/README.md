# @autessa/mcp-firewall

Part of [autessa-mcp](https://github.com/Autessa-Inc/autessa-mcp), the official Autessa packages for the Model Context Protocol, connected to the Autessa enterprise AI agent platform. Needs an Autessa API key: see [the quickstart](https://github.com/Autessa-Inc/autessa-mcp#quickstart).

**What the proxy checks.** It sits between an MCP client and one MCP server, so it sees tools and nothing else.

| Point | Checked | When the policy stops it |
|---|---|---|
| `TOOL_DEFINITIONS` | Yes, on every `tools/list` | The withheld tools are left out (or the whole list fails: see [Tool definitions](#tool-definitions)) |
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
| Who the person is | `--subject-id`, or `subjectId` in code. Approvals need it (see [Conversations and people](#conversations-and-people)) |
| Your own conversation id | `--session-id`, or `sessionId` in code (stdio). Over HTTP the MCP session id is used |
| Approvals | Nothing more: a held call waits, and the same call made again runs once an admin approved it (see [Calls and results](#calls-and-results)) |
| Verification (word of the day, authenticator code) | Your own app. The proxy can't ask the person, so a call that needs it is blocked (see [Calls and results](#calls-and-results)) |
| Settings per tool, your own signing secret | Code only: `toolSettings`, `sessions`. The signing secret can also be set with `AUTESSA_SESSION_SECRET` |

For anyone connecting MCP servers they don't fully control to Claude Code, Claude Desktop, Cursor, VS Code or their own agents: a poisoned tool description or a hijacked result can steer your model or leak your data. Put the Autessa AI Application Firewall in front of any MCP server.

Needs Node.js 20 or later. Tested with `@modelcontextprotocol/sdk` 1.32.2. The proxy sits between your MCP client and the server and checks three things:

- **Tool definitions**: every time the client lists tools, the firewall looks for poisoned descriptions, hidden instructions, excessive permissions, and definitions that changed since it first saw them. The tools it withholds are hidden.
- **Tool calls:** each call is checked before it reaches the server. Blocked calls never run.
- **Tool results:** each result is checked before your model sees it, both its `content` and its `structuredContent`. Blocked results are withheld.

## Quickstart

**1. Install**

```bash
npm install -g @autessa/mcp-firewall
```

Or skip the install: wherever this page says `npx -y @autessa/mcp-firewall`, `npx` fetches it on first run.

**2. Set your key** (an Autessa API key allowed to use the firewall, with the `AAF_SESSION_START` permission unless you set `AUTESSA_SESSION_SECRET`):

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
This can't be done.
```

A blocked call returns the same text. Every check shows up in Autessa under Firewall → Events. Until your company has a policy, nothing is checked: every action is `ALLOW`, and `warnings` on the verdict says so (it is also printed once to stderr). With a policy in monitor mode nothing is hidden or blocked either (see [Monitor mode](#monitor-mode) below).

## Reference

### Command line

```
autessa-mcp-firewall [options] -- <command> [args...]   # wrap a local (stdio) server
autessa-mcp-firewall [options] --upstream-url <url>     # wrap a remote (HTTP) server
```

| Option | What it does |
|---|---|
| `--policy <name>` | The firewall policy to apply. Default: your company's default policy. |
| `--profile fast\|balanced\|thorough` | Which detection layers run. |
| `--session-id <id>` | Your own id for this conversation, at least 8 bytes. Not for `--transport http`, where each MCP session is its own conversation. Default: a random id per run. |
| `--subject-id <id>` | Your id for the person using the proxy. Approvals need it. With `--transport http` it applies to every client. |
| `--on-tool-definitions hide\|block` | Leave withheld tools out of the list, or fail the whole list. Default `hide`. |
| `--fail-open` | If Autessa can't be reached, times out, is overloaded or fails, let traffic through. Default: block. |
| `--timeout <ms>` | Longest one check may take, retries included. Default: the client's own timeout (30 s per attempt). Running out of time counts as a failed check. |
| `--upstream-name <name>` | Name used to pin tool definitions. Default: the server's own name. |
| `--transport stdio\|http` | How your client connects to the proxy. Default `stdio`. |
| `--port`, `--host` | For `--transport http`. Default `3334`, `127.0.0.1`. |
| `--auth-key <key>` | For `--transport http`: every request must send `Authorization: Bearer <key>` (compared in constant time; anything else gets 401). At least 16 characters. **Required on any host other than loopback** (`127.0.0.1`, `::1`, `localhost`): without one the proxy refuses to start there, because anyone who could reach it could use your Autessa key and the wrapped server's tools. Optional on loopback, which works without a key as before. Env: `AUTESSA_MCP_FIREWALL_AUTH_KEY` (preferred: a command-line flag is visible to other users of the machine). |
| `--allowed-origins <a,b>` | For `--transport http`: browser origins allowed to call the proxy besides localhost, comma-separated (`https://app.example.com`). A request whose `Origin` header is anything else gets 403, so a web page can't reach the proxy through the user's browser (DNS-rebinding protection, as the MCP transport spec asks). Requests with no `Origin` (non-browser MCP clients) and from `localhost`, `127.0.0.1` or `[::1]` are always allowed. Env: `AUTESSA_MCP_ALLOWED_ORIGINS`. The proxy sends no CORS headers, so this doesn't let a page on another origin call it from the browser; it only helps when the page and the proxy share an origin (for example behind a reverse proxy). |
| `--log-verdicts [stderr\|<file>]` | Log every verdict as one JSON line: time, phase, server, tool, action, `enforced`, reasons, finding kinds, withheld tools and event id. Goes to stderr (the default; stdout is the MCP channel) or is appended to a file. Off by default. Env: `AUTESSA_MCP_LOG_VERDICTS`. |
| `--log-payloads` | Also log tool arguments and results. Off by default, because they can hold personal data. Env: `AUTESSA_MCP_LOG_PAYLOADS=1`. |

### Conversations and people

- **Conversation id.** Over HTTP it is the MCP session id, so each MCP session is its own conversation. On stdio it is a random id for as long as the proxy runs, or your own with `--session-id` (`sessionId`). Take your own id from your server's records, never from the end user, and use one per conversation. A placeholder such as `demo`, and an id under 8 or over 1,024 bytes, is refused at start.
- **Person.** `--subject-id` (`subjectId`) is your id for the signed-in person. It is sent with every check. `--transport http` and `startHttpProxy` use one for every client, so run one proxy per person if you need it. When the person changes, start a new conversation.
- **Sessions.** The proxy turns the conversation id into a signed session id. By default Autessa signs it, and your key needs the `AAF_SESSION_START` permission. To sign it yourself, set `AUTESSA_SESSION_SECRET` (from AI Firewall > Session signing), or pass `sessions: { secret }` from code.

### Tool definitions

On every upstream `tools/list` the proxy sends all definitions (name, description, input schema, server name) to the firewall's `TOOL_DEFINITIONS` check. Findings have a `kind`: `TOOL_POISONING`, `DEFINITION_CHANGED`, `HIDDEN_INSTRUCTIONS` or `EXCESSIVE_PERMISSION`. The firewall remembers each definition per (server, name) the first time it sees it, so a server that quietly changes a tool later is caught.

| Mode | Result |
|---|---|
| `hide` | Tools the firewall withholds are left out of the list, and calls to them don't run, even from a client that never listed tools. When the definitions are stopped and no tool is named, every tool is left out. A refused call is not sent to the firewall: it is reported to `onVerdict` as a `TOOL_CALL` BLOCK with reason `TOOL_WITHHELD`. A withheld tool stays refused for the session until a later check is sent its definition and lets it through, even if a later listing leaves it out. |
| `block` | The whole list fails with a message naming the withheld tools. |

A tool that stays in the list but has findings (a `FLAG`, or a policy in monitor mode) carries them in `_meta["autessa/firewall"]`.

When the server's tools change (it sends `notifications/tools/list_changed`), the proxy re-checks the new definitions, then forwards the notification so your client lists the tools again. The proxy declares `tools.listChanged`.

A changed definition stays withheld until a company admin approves it. That happens signed in to Autessa, in the firewall's tool definitions: an API key can list pins but never approve one.

### Calls and results

The proxy follows the instructions the firewall sends with each verdict. This is what they come to:

| Verdict | Tool call | Tool result |
|---|---|---|
| `ALLOW`, `FLAG` | forwarded | returned |
| `BLOCK` | not run: `This can't be done.` | withheld: `Result removed by policy.` |
| `CHALLENGE` | not run: `This can't be done.` | withheld: `Result removed by policy.` |
| `REQUIRE_APPROVAL` | waits: `This is waiting for approval. Try the same call again once it's approved.` | withheld: `Result removed by policy.` |
| anything else | not run: `This can't be done.` | withheld: `Result removed by policy.` |

The text comes from the firewall, so it can differ. The client gets it as a tool result with `isError: true`, which MCP clients show to the model. It never says why: the reasons are in the verdict log and `onVerdict`.

**Approvals.** A call that needs approval doesn't run. The model gets the waiting text, and an admin approves or rejects the call in Autessa. Once approved, the same call (same tool and arguments) made again in the same conversation runs. Approvals need the person's id (`--subject-id`, `subjectId`): nobody can approve a call from an anonymous conversation. A stdio proxy gets a new random conversation id each time it starts, so set `--session-id` if an approval must outlive a restart.

**Verification.** MCP gives the proxy no way to ask the person a question, so a call that needs verification is blocked. An app that gives the proxy its own conversation id and person id can verify the person itself, with [`@autessa/firewall`](https://github.com/Autessa-Inc/autessa-js/tree/main/packages/firewall) and the same two ids. The call can then be made again, and is checked again.

**Tool settings.** From code, `toolSettings` says what you know about a tool: `{ send_report: { toolGated: true, toolDisclosure: { sensitive: true }, toolType: 'SEND_EMAIL' } }` (it needs a verified person, returns sensitive records, and is of that type). They can only add protection: when the policy has a setting for the tool, the policy's is used.

**Alerts.** To react in your own system when the firewall alerts your team, poll `events()` from a separate job with its own `AAF_MONITOR` key. See [Alerts](https://github.com/Autessa-Inc/autessa-js/tree/main/packages/firewall#alerts).

**Masked results.** When a result may go on but the verdict carries `redactedText` (the result with personal data and secrets masked), the client gets the masked version, never the original: `content` and `structuredContent` are each replaced by their masked form. If the masked text can't be matched back to them, the client gets it as a single text block. For a tool that declares an `outputSchema`, masked data that no longer fits the schema (a card number stored as a JSON number, say) can't be sent as `structuredContent`, so the client gets the masked text as an error result instead of a schema error. In monitor mode (`enforced: false`) the result is returned unchanged. The server sends `redactedText` for results only, so tool-call arguments are forwarded as the client sent them.

### Limitations

The proxy checks tools only. Resources and prompts from the upstream server are passed through unchanged.

### Monitor mode

When your policy is in monitor mode, verdicts come back with `enforced: false`. The proxy then withholds and blocks nothing: every tool is listed (flagged ones carry their findings in `_meta["autessa/firewall"]`), every call runs and every result is returned. The verdict log and `onVerdict` still show what the policy would have done.

### When a check can't be made

When a check can't be made, the proxy stops traffic: the tool list fails, a call doesn't run, and a result is withheld, each with a plain message. A call to a tool whose definition hasn't been checked (because the check failed, or the tool was not in the last listing) is refused too. When retrying won't help (a rejected key, a policy that doesn't exist, a refused session id, an answer that isn't a verdict), the message says what is wrong; otherwise it says to try again shortly.

`--fail-open` (`failOpen: true`) lets traffic through only when Autessa can't be reached, times out, is overloaded or fails. Any other failed check still stops the step. `--timeout <ms>` (`timeout`) caps how long a check may take.

### Use it from code

```ts
import { createFirewallProxy, createVerdictLogger } from '@autessa/mcp-firewall';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const proxy = await createFirewallProxy({
  upstream: { command: 'npx', args: ['-y', 'your-notes-mcp-server'] },
  policyName: 'default',
  sessionId: `support-chat-${chat.id}`, // your own conversation id
  subjectId: user.id, // the person this proxy serves, from your own sign-in
  onToolDefinitions: 'hide',
  onVerdict: createVerdictLogger({ destination: 'stderr' }), // or your own (event) => { ... }
});
await proxy.server.connect(new StdioServerTransport());
```

`onVerdict` receives `{ phase, server, toolName?, verdict?, withheld?, payload?, error? }`. `createVerdictLogger({ destination, includePayloads })` leaves `payload` (tool arguments and results) out unless `includePayloads` is true.

`upstream` can also be `{ url, headers? }` for an HTTP server, or `{ client }` for an MCP `Client` you already connected. `startHttpProxy(options)` serves the proxy over streamable HTTP; each MCP session is its own conversation. Pass `authKey` to require `Authorization: Bearer <authKey>` on every request; it is required (the call throws without it) when `host` is not a loopback address. It checks the `Origin` header of every request: no header and localhost origins are allowed, other origins only when listed in `allowedOrigins` (403 otherwise). The proxy sends no CORS headers and doesn't answer a browser's preflight (`OPTIONS`) request, so a page on another origin, even a listed one or a localhost page on another port, still can't call it from the browser. `allowedOrigins` only helps when the page and the proxy share an origin, for example behind a reverse proxy that serves both the page and `/mcp`.

## License

Apache-2.0
