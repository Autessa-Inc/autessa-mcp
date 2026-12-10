# @autessa/mcp-tools

> Early release (0.x): APIs may change before 1.0.

For anyone who wants their AI assistant or agent to work with the data and actions they already keep in Autessa, without writing an integration. An MCP server that gives any MCP client (Claude Desktop, Claude Code, Cursor, VS Code, your own agent) the Autessa tools your key may run: search AutessaDB tables and Drive, read Drive files, send SMS and email, ask a person for approval, and your company's own tools. Opt in to talk to your deployed Autessa agents, to make synthetic data, and to let your assistant ask to pay with Agent Cards.

## Quickstart

**1. Install**

Today, nothing is on npm yet, so build from a clone. The repos are private for now, so you need read access to them. Sign in first: `gh auth login`, then `gh auth setup-git`.

```bash
git clone https://github.com/Autessa-Inc/autessa-mcp
cd autessa-mcp
npm ci
npm run build
```

Wherever this page says `npx -y @autessa/mcp-tools`, use `node /full/path/to/autessa-mcp/packages/mcp-tools/dist/cli.js` for now.

After release: `npm install -g @autessa/mcp-tools`, or let `npx` fetch it on first run.

**2. Set your key.** Create an API key in Autessa (Settings → API keys) and allow it the tools you want to share.

```bash
export AUTESSA_API_KEY="<keyId>:<secret>"
```

On Windows (PowerShell):

```powershell
$env:AUTESSA_API_KEY = "<keyId>:<secret>"
```

**3. Add it to your MCP client.**

Claude Code:

```bash
claude mcp add autessa-tools --env AUTESSA_API_KEY="$AUTESSA_API_KEY" -- npx -y @autessa/mcp-tools
```

On Windows (PowerShell):

```powershell
# Quote '--': unquoted, PowerShell can drop it before claude sees it.
claude mcp add autessa-tools --env AUTESSA_API_KEY="$env:AUTESSA_API_KEY" '--' npx -y @autessa/mcp-tools
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "autessa-tools": {
      "command": "npx",
      "args": ["-y", "@autessa/mcp-tools"],
      "env": { "AUTESSA_API_KEY": "<keyId>:<secret>" }
    }
  }
}
```

Cursor (`.cursor/mcp.json` in your project, or `~/.cursor/mcp.json` for every project):

```json
{
  "mcpServers": {
    "autessa-tools": {
      "command": "npx",
      "args": ["-y", "@autessa/mcp-tools"],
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
    "autessa-tools": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@autessa/mcp-tools"],
      "env": { "AUTESSA_API_KEY": "${input:autessa-api-key}" }
    }
  }
}
```

Needs Node.js 20 or later. Tested with `@modelcontextprotocol/sdk` 1.32.2.

**Expected result:** your client shows the server as connected and lists its tools, for example:

```
autessa-tools: connected
  autessadb_search   Search an AutessaDB table
  drive_search       Search files in a Drive
  drive_read         Read a Drive file
  send_sms           Send a text message
  send_email         Send an email
  request_approval   Ask a person to approve an action
  get_approval       Check an approval
```

Ask your assistant something like "Search the FAQ table for our refund policy" and it calls `autessadb_search`.

### Agents and synthetic data (opt-in)

Add `agents`, `synth` or both to `--include`:

```bash
claude mcp add autessa-tools --env AUTESSA_API_KEY="$AUTESSA_API_KEY" --   npx -y @autessa/mcp-tools --include builtin,tenant,agents,synth
```

On Windows (PowerShell):

```powershell
claude mcp add autessa-tools --env AUTESSA_API_KEY="$env:AUTESSA_API_KEY" '--' npx -y @autessa/mcp-tools --include "builtin,tenant,agents,synth"
```

Then ask "Ask agent ag_123 where order 1042 is" or "Make 20 sample support tickets for a bike shop".

| Tool | What it does |
|---|---|
| `agent_start_conversation` | Start a conversation with a deployed agent (`agentId`, `message`). Returns `conversationId` and `reply`. |
| `agent_send_message` | Send the next message (`agentId`, `conversationId`, `message`). Returns `reply`. |
| `agent_conversation_status` | `IN_PROGRESS`, `CLOSED` or `NOT_FOUND`. |
| `agent_close_conversation` | End a conversation. |
| `synth_propose_schema` | Suggest columns for data you describe. |
| `synth_generate` | Generate a small set of rows and return them right away. |
| `synth_create_job` | Start a background job for a larger set (into a table, or a file). Returns `jobId`. |
| `synth_job_status` | A job's status and progress. |
| `synth_preview` | Rows of one batch, as staged for review. |
| `synth_export` | A download link for a finished file job. |

They are off by default, so adding the server never starts agent conversations or spends credit on data generation unless you ask for it. The key must be allowed to use the agent (agent tools) or synthetic data (synth tools). The agent's own firewall policy applies on the server.

### Agent Cards (opt-in)

Let your assistant pay for things without ever seeing a card number. Add `cards` to `--include`, with a key a company admin created with "Pay with Agent Cards" and a card bound to it:

```bash
claude mcp add autessa-cards --env AUTESSA_API_KEY="$AUTESSA_CARDS_KEY" -- npx -y @autessa/mcp-tools --include cards
```

On Windows (PowerShell):

```powershell
claude mcp add autessa-cards --env AUTESSA_API_KEY="$env:AUTESSA_CARDS_KEY" '--' npx -y @autessa/mcp-tools --include cards
```

Then ask "Order 10 reams of copy paper from Staples" or "Pay the November invoice from Acme Cleaning". Autessa checks each request against the card's limits and your payment rules, and a person approves it from a push notification when your rules say so.

| Tool | What it does |
|---|---|
| `request_purchase` | Ask to buy something once (`merchant`, `amountCents`, `reason`, `items`). If approved, a single-use card locked to the merchant and amount is ready for checkout. |
| `request_subscription` | Ask to start a recurring payment (`merchant`, `amountPerCycleCents`, `cadence`, `reason`). |
| `pay_bill` | Ask to pay a vendor's invoice by bank transfer (`vendorId`, `amountCents`, `invoiceRef`). |
| `check_payment_request` | Wait up to 45 s for the decision; if it is still pending, it says to call again. |
| `cancel_payment_request` | Withdraw a request, or end a subscription. |
| `list_payment_cards`, `card_balance` | The cards and their limits; what a card can pay right now. |
| `list_vendors`, `propose_vendor` | Bill-pay vendors (bank details show only the last 4 digits); suggest a new one. |

Every answer is short text built from masked summaries (`card ready ••••4242, $195 limit, Staples`). No tool returns a card number or security code: code you write reads the approved card with `cardDetails()` from [`@autessa/cards`](https://github.com/Autessa-Inc/autessa-js/tree/main/packages/cards) to fill a checkout. When the key has more than one card, pass `--card-id`, or the assistant names the card. Off by default, so adding the server never asks to spend money unless you opt in.

## Reference

### Command line

```
autessa-mcp-tools [--transport stdio|http] [--port 3333] [--host 127.0.0.1]
                  [--include builtin,tenant,agents,synth,cards] [--allow a,b] [--deny c]
                  [--card-id <id>] [--allow-env-key]
```

| Option | What it does |
|---|---|
| `--transport stdio` | Default. For clients that start the server themselves. Uses `AUTESSA_API_KEY`. |
| `--transport http` | Streamable HTTP at `http://<host>:<port>/mcp`. |
| `--include` | Which tools: `builtin` (Autessa feature tools), `tenant` (your company's tools), `agents` (talk to your agents), `synth` (synthetic data), `cards` (Agent Cards). Default `builtin,tenant`. |
| `--card-id` | The card the Agent Cards tools pay with when the assistant doesn't name one. Default: the key's only card. |
| `--allow` / `--deny` | Show only, or never show, these tool names. |
| `--host` | Address to listen on. Default `127.0.0.1` (this machine only). |
| `--allow-env-key` | HTTP only: let requests without a key use `AUTESSA_API_KEY`. Off by default. |

Set `AUTESSA_BASE_URL` to point at a different Autessa API.

### HTTP mode and keys

In HTTP mode every request must send the caller's own Autessa key in the `Authorization` header (no `Bearer` prefix needed; one is stripped if present) or in `X-Autessa-Api-Key`. The key is used for that request only. It is never stored or logged. A request without a key gets HTTP 401 with a JSON-RPC error.

```bash
autessa-mcp-tools --transport http --port 3333
claude mcp add --transport http autessa-tools http://127.0.0.1:3333/mcp --header "Authorization: $AUTESSA_API_KEY"
```

On Windows (PowerShell):

```powershell
autessa-mcp-tools --transport http --port 3333
claude mcp add --transport http autessa-tools http://127.0.0.1:3333/mcp --header "Authorization: $env:AUTESSA_API_KEY"
```

### What each call does

| MCP request | Autessa call |
|---|---|
| `tools/list` | `GET /clients/agent-tools?include=builtin,tenant` |
| `tools/call` | `POST /clients/agent-tools/{name}/invoke` |
| `tools/call` on an `agent_*` tool | `/clients/agents/*` (start, send, status, close) |
| `tools/call` on a `synth_*` tool | `/clients/synthetic-data/*` |
| `tools/call` on an Agent Cards tool | `/clients/cards/*` |

If one of your company's tools has the same name as an `agent_*`, `synth_*` or Agent Cards tool you opted in to, the server's own tool is the one listed and run.

A tool's output comes back as JSON text, plus `structuredContent` when it is an object. Agent Cards tools answer in plain text. When a tool reports an error, or the key may not run it, the result has `isError: true` and a plain-language message. If your company's firewall policy checks tool calls, it applies here too.

### Use it from code

```ts
import { createAgentToolsServer } from '@autessa/mcp-tools';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const server = createAgentToolsServer({ include: ['builtin', 'agents', 'synth'], deny: ['send_email'] });
await server.connect(new StdioServerTransport());
```

Also exported: `startHttpServer(options)`, `createHttpHandler(options)` (plug into your own Node HTTP server), `toMcpTool`, `toCallToolResult`, `AGENT_TOOLS`, `SYNTH_TOOLS`, `CARD_TOOLS`. Agent Cards options for `createAgentToolsServer`: `cardId` and `checkWaitSeconds` (default 45).

## License

Apache-2.0
