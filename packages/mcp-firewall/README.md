# @autessa/mcp-firewall

Part of [autessa-mcp](https://github.com/Autessa-Inc/autessa-mcp), the official Autessa packages for the Model Context Protocol, connected to the Autessa enterprise AI agent platform. Needs an Autessa API key: see [the quickstart](https://github.com/Autessa-Inc/autessa-mcp#quickstart).

**What the proxy checks.** It sits between an MCP client and one MCP server, so it sees tools and nothing else.

| Point | Checked | When it is stopped |
|---|---|---|
| `TOOL_DEFINITIONS` | Yes, the whole list, when it is new, when it changed, or when the agent's settings did | The withheld tools are left out (or the whole list fails: see [Tool definitions](#tool-definitions)) |
| `TOOL_CALL` | Yes, every call | The call never reaches the server, or only with the arguments it may have |
| `TOOL_RESULT` | Yes, every result (`content` and `structuredContent`), with the arguments the tool ran with | The result is held back |
| `USER_INPUT` | **No.** The proxy never sees the person's messages | |
| `FINAL_RESPONSE` | **No.** The proxy never sees the model's reply | |
| `VOICE` | **No** | |
| Resources and prompts | **No.** Passed through unchanged | |

To check user messages and replies too, use an adapter for your chat framework, or call the firewall from your app.

**What takes more than one line.** Wrapping a server is one command. These need more:

| Feature | What it needs |
|---|---|
| Which agent, fail-open, time limit, verdict log | One flag each: `--firewall-id`, `--fail-open`, `--timeout`, `--log-verdicts` |
| Who the person is | `--subject-id`, or `subjectId` in code. Verifying them needs it (see [Conversations and people](#conversations-and-people)) |
| Your own conversation id | `--session-id`, or `sessionId` in code (stdio). Over HTTP the MCP session id is used |
| Verifying the person (word of the day, passphrase, authenticator code) | Your own app asks them; the proxy tells you when (see [Calls and results](#calls-and-results)) |
| Settings per tool, your own signing secret | Code only: `toolSettings`, `sessions`. The signing secret can also be set with `AUTESSA_SESSION_SECRET` |

For anyone connecting MCP servers they don't fully control to Claude Code, Claude Desktop, Cursor, VS Code or their own agents: a poisoned tool description or a hijacked result can steer your model or leak your data. Put the Autessa AI Application Firewall in front of any MCP server.

Needs Node.js 20 or later. Tested with `@modelcontextprotocol/sdk` 1.32.2. The proxy sits between your MCP client and the server and checks three things:

- **Tool definitions**: before the client gets the tools, the firewall looks for poisoned descriptions, hidden instructions and excessive permissions. The tools it withholds are hidden.
- **Tool calls:** each call is checked before it reaches the server. Blocked calls never run, and what may not leave (a key, for example) is taken out of the arguments first.
- **Tool results:** each result is checked before your model sees it, both its `content` and its `structuredContent`. Blocked results are held back.

## Quickstart

**1. Install**

```bash
npm install -g @autessa/mcp-firewall
```

Or skip the install: wherever this page says `npx -y @autessa/mcp-firewall`, `npx` fetches it on first run.

**2. Set your key** (an Autessa API key allowed to use the firewall, with the `AAF_INSPECT` permission, and `AAF_SESSION_START` too unless you set `AUTESSA_SESSION_SECRET`):

```bash
export AUTESSA_API_KEY="<keyId>:<secret>"
```

On Windows (PowerShell):

```powershell
$env:AUTESSA_API_KEY = "<keyId>:<secret>"
```

**3. Say which agent this is.** In Autessa, create an external agent under **AI Application Firewall**. You get its `firewallId`. Its firewall config says what happens with what is found. To make one that blocks prompt injection with the Autessa CLI: `autessa agent-firewall create-config --config '{"name": "Support agent", "userInputs": {"promptInjection": "BLOCK"}}'`. On Windows, put that JSON in a file and pass `--config '@agent.json'`.

```bash
export AUTESSA_FIREWALL_ID="fw_..."
```

**4. Wrap a server.** Put the firewall command first and the server you already use after `--`.

Claude Code:

```bash
claude mcp add notes --env AUTESSA_API_KEY="$AUTESSA_API_KEY" --env AUTESSA_FIREWALL_ID="$AUTESSA_FIREWALL_ID" -- \
  npx -y @autessa/mcp-firewall -- npx -y your-notes-mcp-server
```

On Windows (PowerShell):

```powershell
# Quote '--': unquoted, PowerShell can drop it before claude sees it.
claude mcp add notes --env AUTESSA_API_KEY="$env:AUTESSA_API_KEY" --env AUTESSA_FIREWALL_ID="$env:AUTESSA_FIREWALL_ID" '--' `
  npx -y @autessa/mcp-firewall '--' npx -y your-notes-mcp-server
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "notes": {
      "command": "npx",
      "args": ["-y", "@autessa/mcp-firewall", "--", "npx", "-y", "your-notes-mcp-server"],
      "env": { "AUTESSA_API_KEY": "<keyId>:<secret>", "AUTESSA_FIREWALL_ID": "fw_..." }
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
      "env": { "AUTESSA_API_KEY": "${env:AUTESSA_API_KEY}", "AUTESSA_FIREWALL_ID": "${env:AUTESSA_FIREWALL_ID}" }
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
      "env": { "AUTESSA_API_KEY": "${input:autessa-api-key}", "AUTESSA_FIREWALL_ID": "fw_..." }
    }
  }
}
```

**Expected result:** the server works as before, minus anything unsafe. It gets the environment variables you set for it, in the same `env` block or with another `--env`, but not the `AUTESSA_` ones: those are the proxy's own. With `BLOCK` chosen in the agent's firewall config, a tool whose description tells the model to do something it shouldn't is missing from the list, and a call to it returns:

```
This can't be done.
```

A blocked call returns the same text. What was found shows up in Autessa under Firewall → Events. A new config only records, so nothing is hidden or blocked until you choose what should be.

## Reference

### Command line

```
autessa-mcp-firewall [options] -- <command> [args...]   # wrap a local (stdio) server
autessa-mcp-firewall [options] --upstream-url <url>     # wrap a remote (HTTP) server
```

| Option | What it does |
|---|---|
| `--firewall-id <id>` | Which external agent this is: its firewall config decides. Default: `AUTESSA_FIREWALL_ID`. Without one the proxy doesn't start. |
| `--session-id <id>` | Your own id for this conversation, at least 8 bytes. Not for `--transport http`, where each MCP session is its own conversation. Default: a random id per run. |
| `--subject-id <id>` | Your own id for the person using the proxy, from your sign-in. Without it nobody can verify. With `--transport http` it applies to every client. |
| `--call-id <id>` | On a phone call to an Autessa number: the call's id. Not for `--transport http`. |
| `--voice` | The person speaks their answers. |
| `--on-tool-definitions hide\|block` | Leave withheld tools out of the list, or fail the whole list. Default `hide`. |
| `--fail-open` | If Autessa can't be reached, doesn't answer in time or fails, let traffic through. It never counts for a refusal, or for a call or a result that was held. Default: block. |
| `--timeout <ms>` | Longest one check may take, retries included. Default: the client's own timeout (30 s). A check with an AI review can take about 20 seconds, so with less than 25,000 you can miss an answer. Running out of time counts as a failed check. |
| `--upstream-name <name>` | The server's name in the firewall config, sent with its tools, calls and results. Default: the server's own name. |
| `--transport stdio\|http` | How your client connects to the proxy. Default `stdio`. |
| `--port`, `--host` | For `--transport http`. Default `3334`, `127.0.0.1`. |
| `--auth-key <key>` | For `--transport http`: every request must send `Authorization: Bearer <key>` (compared in constant time; anything else gets 401). At least 16 characters. **Required on any host other than loopback** (`127.0.0.1`, `::1`, `localhost`): without one the proxy refuses to start there, because anyone who could reach it could use your Autessa key and the wrapped server's tools. Optional on loopback, which works without a key as before. Env: `AUTESSA_MCP_FIREWALL_AUTH_KEY` (preferred: a command-line flag is visible to other users of the machine). |
| `--allowed-origins <a,b>` | For `--transport http`: browser origins allowed to call the proxy besides localhost, comma-separated (`https://app.example.com`). A request whose `Origin` header is anything else gets 403, so a web page can't reach the proxy through the user's browser (DNS-rebinding protection, as the MCP transport spec asks). Requests with no `Origin` (non-browser MCP clients) and from `localhost`, `127.0.0.1` or `[::1]` are always allowed. Env: `AUTESSA_MCP_ALLOWED_ORIGINS`. The proxy sends no CORS headers, so this doesn't let a page on another origin call it from the browser; it only helps when the page and the proxy share an origin (for example behind a reverse proxy). |
| `--log-verdicts [stderr\|<file>]` | Log every verdict as one JSON line: time, phase, server, tool, action, `enforced`, reasons, finding kinds, withheld tools, event id, and the challenge id when the person has to verify. Goes to stderr (the default; stdout is the MCP channel) or is appended to a file. Off by default. Env: `AUTESSA_MCP_LOG_VERDICTS`. |
| `--log-payloads` | Also log tool arguments and results. Off by default, because they can hold personal data. Env: `AUTESSA_MCP_LOG_PAYLOADS=1`. |

### Conversations and people

- **Conversation id.** Over HTTP it is the MCP session id, so each MCP session is its own conversation. On stdio it is a random id for as long as the proxy runs, or your own with `--session-id` (`sessionId`). Take your own id from your server's records, never from the end user, and use one per conversation. A placeholder such as `demo`, and an id under 8 or over 1,024 bytes, is refused at start.
- **Person.** `--subject-id` (`subjectId`) is your own id for the signed-in person, the same one for the whole conversation. **It comes from your server's sign-in, never from the client or the model**, because Autessa can't check that it is the right person. Without it nobody can verify, and limits for each person can't count. `--transport http` and `startHttpProxy` use one for every client, so run one proxy per person if you need it. When the person changes, start a new conversation.
- **Sessions.** The proxy turns the conversation id into a signed session id. By default Autessa signs it, and your key needs the `AAF_SESSION_START` permission. To sign it yourself, set `AUTESSA_SESSION_SECRET` (from AI Firewall > Session signing), or pass `sessions: { secret }` from code.

### Tool definitions

The proxy reads every page of the server's tool list and sends it to the firewall's `TOOL_DEFINITIONS` check (name, description, input schema, server name) when it is new for the conversation, when it changed, or when the agent's settings did. Your client gets the tools in one page. Findings have a `kind`: `TOOL_POISONING`, `HIDDEN_INSTRUCTIONS` or `EXCESSIVE_PERMISSION`.

| Mode | Result |
|---|---|
| `hide` | Tools the firewall withholds are left out of the list, and calls to them don't run, even from a client that never listed tools. When the definitions are stopped and no tool is named, every tool is left out. A refused call is not sent to the firewall: it is reported to `onVerdict` as a `TOOL_CALL` BLOCK with reason `TOOL_WITHHELD`. A withheld tool stays refused for the session until a later check is sent its definition and lets it through, even if a later listing leaves it out. |
| `block` | The whole list fails with a message naming the withheld tools. |

A tool that stays in the list but has findings (something that is only recorded) carries them in `_meta["autessa/firewall"]`.

When the server's tools change (it sends `notifications/tools/list_changed`), the proxy re-checks the new definitions, then forwards the notification so your client lists the tools again. The proxy declares `tools.listChanged`.

### Calls and results

The proxy follows the instructions the firewall sends with each verdict. This is what they come to:

| Verdict | Tool call | Tool result |
|---|---|---|
| `ALLOW`, `MONITOR` | forwarded | returned |
| `REDACT` | forwarded **with the changed arguments**: the server never gets the original | held back (a result is never changed) |
| `VERIFY_FIRST` | not run: the model is told that the person has to verify first | kept, and the model is told the same |
| `BLOCK`, and anything else | not run: `This can't be done.` | held back: `Result removed by policy.` |

The text comes from the firewall, so it can differ. The client gets it as a tool result with `isError: true`, which MCP clients show to the model. The reasons are in the verdict log and `onVerdict`.

**Verifying the person.** MCP gives the proxy no way to ask the person, so it tells the model to, and your app does it. `onVerification` gives you `{ phase, server, sessionId, toolName, challenge?, cantVerify?, until? }`, and the verdict log has the `challengeId`. Show `challenge.prompt` in your own masked input, and send the answer with `proxy.firewall.handleChallenge(challenge.challengeId, answer)` (or from another process, with [`@autessa/firewall`](https://github.com/Autessa-Inc/autessa-js/tree/main/packages/firewall) and the same key). The answer is a secret: never put it in the chat or your logs. When they passed, let the model make the same call again. It is always checked again first. It needs your own conversation id and the person's id (`--session-id` and `--subject-id`).

**Results that wait.** A result over a limit on sensitive records waits until the person has verified. The proxy keeps it in memory, for an hour at most, up to 10 for a conversation and 200 in all. The same call made again gets it, without running the tool a second time. After a restart it runs again, so a tool that changes something should be safe to repeat.

**A server's error** (a refused argument, for example) is checked like a result before the client sees it.

**Tool settings.** From code, `toolSettings` says what you know about a tool: `{ send_report: { toolGated: true, toolDisclosure: { sensitive: true }, toolType: 'SEND_EMAIL' } }` (it needs a verified person, returns sensitive records, and is of that type). They can only add protection: what the agent's config says about the tool comes first.

**Alerts.** To react in your own system when the firewall alerts your team, poll `events()` from a separate job with its own `AAF_MONITOR` key. See [Alerts](https://github.com/Autessa-Inc/autessa-js/tree/main/packages/firewall#alerts).

**`redactedText` is only advice.** The proxy never puts it in place of a result.

### Limitations

- **The client's own history keeps the original of a changed call.** The server never gets it, but the proxy can't change what the client already has.
- **It can't ask the person to verify.** Your app has to.
- **It sees tools only.** It never sees the person's messages, the model's replies or voice, so settings for those can't work with the proxy alone. Resources and prompts pass through unchanged.

### What is only recorded

When something is only recorded (`MONITOR`, or `enforced: false`), the proxy withholds and changes nothing: every tool is listed (ones with findings carry them in `_meta["autessa/firewall"]`), every call runs and every result is returned. The verdict log and `onVerdict` still show it. A new config only records, until you choose what should be stopped.

### When a check can't be made

When a check can't be made, the proxy stops traffic: the tool list fails, a call doesn't run, and a result is held back (and kept, so the same call can get it later), each with a plain message. A call to a tool whose definition hasn't been checked is refused too. When retrying won't help (a rejected key, a `firewallId` Autessa doesn't know, a refused session id, an answer that isn't a verdict), the message says what is wrong.

`--fail-open` (`failOpen: true`) lets traffic through only when Autessa can't be reached, doesn't answer in time or fails. It never counts for a refusal, an answer that isn't a verdict, or a call or result that was held. `--timeout <ms>` (`timeout`) caps how long a check may take.

### Use it from code

```ts
import { createFirewallProxy, createVerdictLogger } from '@autessa/mcp-firewall';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const proxy = await createFirewallProxy({
  upstream: { command: 'npx', args: ['-y', 'your-notes-mcp-server'] },
  firewallId: 'fw_...', // or env AUTESSA_FIREWALL_ID
  sessionId: `support-chat-${chat.id}`, // your own conversation id
  subjectId: user.id, // the person this proxy serves, from your own sign-in
  onToolDefinitions: 'hide',
  onVerdict: createVerdictLogger({ destination: 'stderr' }), // or your own (event) => { ... }
  onVerification: ({ challenge }) => challenge && showMaskedField(chat.id, challenge), // your UI
});
await proxy.server.connect(new StdioServerTransport());
```

Other options: `callId`, `voice` and `origin` (`{ ip, country, userAgent }`), sent with every check. `proxy.firewall` is the `Firewall`, for `handleChallenge`.

`onVerdict` receives `{ phase, server, toolName?, verdict?, withheld?, payload?, error? }`. `createVerdictLogger({ destination, includePayloads })` leaves `payload` (tool arguments and results) out unless `includePayloads` is true.

`upstream` can also be `{ url, headers? }` for an HTTP server, or `{ client }` for an MCP `Client` you already connected. `startHttpProxy(options)` serves the proxy over streamable HTTP; each MCP session is its own conversation. Pass `authKey` to require `Authorization: Bearer <authKey>` on every request; it is required (the call throws without it) when `host` is not a loopback address. It checks the `Origin` header of every request: no header and localhost origins are allowed, other origins only when listed in `allowedOrigins` (403 otherwise). The proxy sends no CORS headers and doesn't answer a browser's preflight (`OPTIONS`) request, so a page on another origin, even a listed one or a localhost page on another port, still can't call it from the browser. `allowedOrigins` only helps when the page and the proxy share an origin, for example behind a reverse proxy that serves both the page and `/mcp`.

## License

Apache-2.0
