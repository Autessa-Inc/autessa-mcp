# autessa-mcp

The official Autessa packages for the Model Context Protocol (MCP): `@autessa/mcp-tools`, an MCP server that gives any MCP client your Autessa tools, and `@autessa/mcp-firewall`, a proxy that puts the Autessa AI Application Firewall in front of any MCP server. Use them with Claude Code, Claude Desktop, Cursor, VS Code or your own agents to search your tables and Drives, send messages, ask a person for approval and run your company's tools, and to stop a poisoned or hijacked MCP server from steering your model or leaking your data. Both connect to the Autessa platform with an Autessa API key and work with any model.

**Website:** https://autessa.com | **Site:** https://autessa-inc.github.io/autessa-mcp/ | **Docs:** https://docs.autessa.com | **Get an API key:** https://builder.autessa.com/get-api-key | See your credits and limits in [Usage & limits](https://builder.autessa.com/company/usage).

Needs Node.js 20 or later. Tested with `@modelcontextprotocol/sdk` 1.32.2.

## Contents

- [Quickstart](#quickstart)
- [Packages](#packages)
- [How Autessa works](#how-autessa-works)
- [The MCP packages and the Autessa features they use, in depth](#the-mcp-packages-and-the-autessa-features-they-use-in-depth)
- [The Autessa CDK in depth](#the-autessa-cdk-in-depth)
- [Connect your MCP client](#connect-your-mcp-client)
- [Use from code](#use-from-code)
- [Run the tools server in Docker](#run-the-tools-server-in-docker)
- [Troubleshooting](#troubleshooting)
- [Developing](#developing)
- [Glossary](#glossary)
- [Autessa open source](#autessa-open-source)
- [License](#license)

## Quickstart

**Install.** Nothing to install for the `npx` commands below: `npx` fetches each package on first run. To install one globally instead: `npm install -g @autessa/mcp-tools` or `npm install -g @autessa/mcp-firewall`.

**1. Get a key.** Use your free developer key, or an API key a company admin created in Autessa (Settings → API keys) and allowed the tools you want to share. The key decides which tools appear. See [Keys](#keys).

```bash
export AUTESSA_API_KEY="<keyId>:<secret>"
```

On Windows (PowerShell):

```powershell
$env:AUTESSA_API_KEY = "<keyId>:<secret>"
```

**2. Add the tools server to Claude Code:**

```bash
claude mcp add autessa-tools --env AUTESSA_API_KEY="$AUTESSA_API_KEY" -- npx -y @autessa/mcp-tools
```

On Windows (PowerShell):

```powershell
# Quote '--': unquoted, PowerShell can drop it before claude sees it.
claude mcp add autessa-tools --env AUTESSA_API_KEY="$env:AUTESSA_API_KEY" '--' npx -y @autessa/mcp-tools
```

**3. Or wrap a server you already use with the firewall:**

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

**Expected result:** `claude mcp list` shows each server you added as connected. The tools server lists tools such as `autessadb_search`, `send_sms` and `request_approval`; the wrapped server lists its usual tools, minus any the firewall withheld.

Claude Desktop, Cursor and VS Code config, HTTP mode and use from code are in [Connect your MCP client](#connect-your-mcp-client) and [Use from code](#use-from-code).

**Limitations:** the firewall proxy checks tools only (definitions, calls and results). It never sees the person's messages or the model's replies, so it doesn't check them. Resources and prompts from a wrapped server are passed through unchanged.

## Packages

| Package | Command | What it does |
|---|---|---|
| [`@autessa/mcp-tools`](packages/mcp-tools) | `autessa-mcp-tools` | An MCP server with your Autessa tools: table and Drive search, Drive reads, SMS, email, approvals, and your company's own tools. Opt in to agent tools (`agent_start_conversation`, `agent_send_message`, ...), synthetic data tools (`synth_generate`, `synth_create_job`, ...) and Agent Cards tools (`request_purchase`, `pay_bill`, ...; the model never sees a card number) with `--include builtin,tenant,agents,synth,cards`. |
| [`@autessa/mcp-firewall`](packages/mcp-firewall) | `autessa-mcp-firewall` | A proxy that puts the Autessa firewall in front of any MCP server: it checks tool definitions, tool calls and tool results. |

Both work with any MCP client and any model, over stdio or streamable HTTP.

The rest of this page is the full guide: how Autessa works, every feature in depth, and the Autessa CDK.

## How Autessa works

### What Autessa is

Autessa is an enterprise platform for building, securing and running AI agents in production. You build agents, tools, tables and apps in Autessa, or you keep your own agent and use Autessa's services around it: an AI firewall, PII redaction, retrieval, messaging, phone lines, approvals, evals, payments and synthetic data.

The two packages in this repo are thin clients for the live Autessa platform. The work happens on Autessa: the tools server sends each tool call to Autessa and hands the answer back to your MCP client; the firewall proxy sends each tool definition, call and result to Autessa's firewall and acts on the verdict. Both are published on npm under the Apache-2.0 license.

| Where | Address |
|---|---|
| The Autessa web app | https://builder.autessa.com |
| The API (base URL) | https://api.autessa.com (change it with `AUTESSA_BASE_URL`) |
| Docs | https://docs.autessa.com |
| Get a free developer key | https://builder.autessa.com/get-api-key |
| Credits and limits | https://builder.autessa.com/company/usage ("Usage & limits") |

### Companies, tenants and members

- **Company.** Everything in Autessa belongs to a company. When you sign up, you get a company of your own, and you are its **company admin**.
- **Tenant.** One company's space in Autessa, with its own resources: tables, Drives, tools, agents, apps, phone numbers, secrets, firewall policies and keys. The tools a key sees through `@autessa/mcp-tools` are the tools of the key's tenant.
- **Members, teams and company roles.** People are members of the company. They can be put in teams (also called groups) and given company roles such as `Developer`. Access to a table, Drive, agent or tool can be granted to a member, a team, a company role or the whole company.
- **Company admin.** A company admin creates API keys and deploy keys, binds Agent Cards to keys, and approves changed tool definitions in the firewall.

What a tenant holds, and which of it the MCP packages reach:

| Resource | What it is | Reached through |
|---|---|---|
| Tables (AutessaDB) | Typed data tables, with row security, masked columns and optional vector search | `autessadb_search` |
| Drives | File storage you can search and read | `drive_search`, `drive_read` |
| Tools | AutessaScript programs (`.as` files) and built-in tool types | Your company's tools (`tenant`) |
| Agents | AI agents with instructions, a model, tools and a firewall policy | `agent_*` tools (opt-in) |
| Firewall policies | The AI Application Firewall's rules | Every check the proxy makes |
| Agent Cards | Payment cards for agents, paid from the company's prepaid balance | Agent Cards tools (opt-in) |
| Keys | API keys (Settings → API keys) and deploy keys (Settings → Deploy keys) | `AUTESSA_API_KEY` |

### Keys

Every call to Autessa carries a key. There are three kinds.

| Key | Format | Who creates it, and where | What it reaches |
|---|---|---|---|
| **Developer key** | `<keyId>:<secret>` | You, on [Get a free API key](https://builder.autessa.com/get-api-key) | It acts as you. It reaches only what you can open (tables, Drives, agents). Older free keys don't reach tables and agents: create a new one |
| **API key** | `<keyId>:<secret>` | A company admin, in Settings → API keys, with the permissions it needs (for example "Pay with Agent Cards") | What its permissions and scopes allow |
| **Deploy key** | `autessa_deploy:<keyId>:<secret>` | A company admin, in Settings → Deploy keys | Only the CDK's deploy endpoints. Not used by these packages |

Which key each part of this repo takes:

| Part | Key |
|---|---|
| Tools server, built-in and company tools | A developer key, or an API key allowed the tools you want to share. The key decides which tools are listed and which run |
| Tools server, `agents` and `synth` groups | A key allowed to use the agent (agent tools) or synthetic data (synth tools). A developer key reaches only the agents you can open |
| Tools server, `cards` group | An API key a company admin created with "Pay with Agent Cards", and a card bound to that key |
| Firewall proxy | A key allowed to use the firewall. A developer key works |

How the packages read and send the key:

- On stdio, both read `AUTESSA_API_KEY` from the environment. Put it in the `env` block of your MCP client's config. The tools server stops with `AUTESSA_API_KEY is not set. Add it to the env block of your MCP client config.`; the proxy with `AUTESSA_API_KEY is not set.`
- In HTTP mode, the tools server takes the key from each request (see [HTTP mode](#http-mode-and-keys)). The proxy always uses its own `AUTESSA_API_KEY`.
- The key goes to Autessa in the `Authorization` header exactly as it is, with no `Bearer` prefix.
- When a key can't reach a feature, Autessa's error carries a `hint` that names the key that works. Both packages pass the hint on in their error text.

### How calls to Autessa behave

Both packages use the shared Autessa client (`@autessa/core`), so every call behaves the same way.

| Behavior | What happens |
|---|---|
| **Base URL** | `https://api.autessa.com`. Change it with `AUTESSA_BASE_URL` |
| **Timeout** | 30 seconds per attempt. The proxy's `--timeout` caps one whole check, retries included |
| **Retries** | 429 (busy), 502, 503, 504 and network errors are retried, up to 5 attempts in total, with backoff. A `Retry-After` header is honored |
| **Idempotency** | Every POST carries an `Idempotency-Key` header that stays the same across retries, so a retried action never runs twice |
| **Errors** | Every failure has a status, a code, a message, a request id and, when there is one, a hint. The tools server returns them to the client as `<message> (<hint>) [request <id>]` with `isError: true` |
| **Out of credit** | The API answers 402, and the error says the account is out of credit. A 402 is never retried |

### The calls each package makes

| Package | MCP request | Autessa call |
|---|---|---|
| Tools server | `tools/list` | `GET /clients/agent-tools?include=builtin,tenant` (only the groups you included) |
| Tools server | `tools/call` on a built-in or company tool | `POST /clients/agent-tools/{name}/invoke` |
| Tools server | `tools/call` on an `agent_*` tool | `/clients/agents/*` (start, send, status, close) |
| Tools server | `tools/call` on a `synth_*` tool | `/clients/synthetic-data/*` |
| Tools server | `tools/call` on an Agent Cards tool | `/clients/cards/*` |
| Firewall proxy | `tools/list`, `tools/call`, the call's result | `POST /clients/aaf/inspect` with phase `TOOL_DEFINITIONS`, `TOOL_CALL`, `TOOL_RESULT` |

## The MCP packages and the Autessa features they use, in depth

The Model Context Protocol (MCP) is the standard way AI assistants and agents (Claude Code, Claude Desktop, Cursor, VS Code, your own agents) connect to outside tools. An MCP **client** (the assistant) talks to an MCP **server** (a program that offers tools). Each server lists its tools (`tools/list`, each tool with a name, a description and an input schema) and runs them on request (`tools/call`). A client starts a local server as a child process and talks to it over **stdio**, or connects to a remote one over **streamable HTTP**.

This chapter covers the two packages first, then each group of tools and the Autessa feature behind it.

### The tools server (`@autessa/mcp-tools`)

#### What it is

An MCP server that gives any MCP client the Autessa tools your key may run: AutessaDB table search, Drive search and reads, SMS, email, approvals, and your company's own tools. Three opt-in groups add conversations with your deployed Autessa agents, synthetic data, and Agent Cards payments. It is for anyone who wants an assistant or agent to work with the data and actions they already keep in Autessa, with no integration code.

#### What you build with it

- Claude Code or Cursor that can search your FAQ table, read a contract in a Drive, text a customer or ask a manager for approval.
- An assistant that hands questions to your deployed Autessa agents, or makes sample data for a demo (`--include builtin,tenant,agents,synth`).
- An assistant that can ask to pay for things with Agent Cards and never sees a card number (`--include cards`).
- A shared HTTP tools server for a team, where each request carries its caller's own key.
- Your own agent built on the MCP SDK, with the Autessa tools wired in through `createAgentToolsServer`.

#### How it works

1. Your MCP client starts `npx -y @autessa/mcp-tools` with `AUTESSA_API_KEY` (stdio), or connects to it over streamable HTTP at `http://<host>:<port>/mcp`.
2. On `tools/list`, the server asks Autessa which built-in and company tools the key may run (`GET /clients/agent-tools`, with only the groups you included), adds the opt-in tools it answers itself, applies `--allow` and `--deny`, and returns the list. Each tool keeps the name, title, description and input schema Autessa gives it.
3. On `tools/call` of a built-in or company tool, it runs the tool on Autessa (`POST /clients/agent-tools/{name}/invoke`). Agent, synth and Agent Cards tools go through the agents, synth and cards packages to `/clients/agents/*`, `/clients/synthetic-data/*` and `/clients/cards/*`.
4. The answer comes back to the client as JSON text, plus `structuredContent` when it is an object. Agent Cards tools answer in plain text.
5. If your company's firewall policy checks tool calls, it applies here too, on the Autessa side.

The groups (`--include`):

| Group | What it adds | Default |
|---|---|---|
| `builtin` | Autessa's built-in feature tools: `autessadb_search`, `drive_search`, `drive_read`, `send_sms`, `send_email`, `request_approval`, `get_approval` | On |
| `tenant` | Your company's own tools that the key may run | On |
| `agents` | `agent_start_conversation`, `agent_send_message`, `agent_conversation_status`, `agent_close_conversation` | Off |
| `synth` | `synth_propose_schema`, `synth_generate`, `synth_create_job`, `synth_job_status`, `synth_preview`, `synth_export` | Off |
| `cards` | `request_purchase`, `request_subscription`, `pay_bill`, `check_payment_request`, `cancel_payment_request`, `list_payment_cards`, `card_balance`, `list_vendors`, `propose_vendor` | Off |

When `--include` names only opt-in groups (for example `--include cards`), the server doesn't ask Autessa for the agent-tools listing at all.

#### Main operations

The command line:

```
autessa-mcp-tools [--transport stdio|http] [--port 3333] [--host 127.0.0.1]
                  [--include builtin,tenant,agents,synth,cards] [--allow a,b] [--deny c]
                  [--card-id <id>] [--allow-env-key]
```

| Option | Default | What it does |
|---|---|---|
| `--transport stdio` | yes | For clients that start the server themselves. Uses `AUTESSA_API_KEY`, and stops if it is not set |
| `--transport http` | | Streamable HTTP at `http://<host>:<port>/mcp`. Each request sends its own key |
| `--port` | `3333` | HTTP port |
| `--host` | `127.0.0.1` | Address to listen on. The default is this machine only |
| `--include` | `builtin,tenant` | Which groups (comma-separated): `builtin`, `tenant`, `agents`, `synth`, `cards`. Any other value stops the server with `Unknown --include value "<value>". Use builtin, tenant, agents, synth, cards.` |
| `--allow` | all | Show and run only these tool names (comma-separated) |
| `--deny` | none | Never show or run these tool names. Wins over `--allow` |
| `--card-id` | the key's only card | The card the Agent Cards tools pay with when the assistant doesn't name one |
| `--allow-env-key` | off | HTTP only: let requests that send no key use `AUTESSA_API_KEY` |
| `--help`, `-h` | | Print the usage |

| Environment variable | What it does |
|---|---|
| `AUTESSA_API_KEY` | The key on stdio; in HTTP mode, only with `--allow-env-key` |
| `AUTESSA_BASE_URL` | A different Autessa API (default `https://api.autessa.com`) |

#### What you get back

- A tool's output as one text block: the output itself when it is a string, else the JSON, indented. When the output is a JSON object it is also sent as `structuredContent`, so clients that read structured results get the fields directly.
- Agent Cards tools: short plain text built from masked summaries (for example `card ready ••••4242, $195 limit, Staples`).
- An error as a result with `isError: true` and a plain-language message, never a protocol error, so the model can read it and adjust. This covers a tool that reports an error, a key that may not run the tool, bad arguments, and Autessa errors (with their hint and request id).
- A call to a tool that `--allow` or `--deny` hides: `Tool "<name>" is not available on this server.`

#### Key, permissions and limits

- A developer key or an API key, as in [Keys](#keys). The key decides the list: a tool the key may not run is not listed.
- `agents` needs a key that may use the agent; `synth` needs a key that may use synthetic data; `cards` needs an API key with "Pay with Agent Cards" and a card bound to it.
- In HTTP mode the key of each request is used for that request only, and is never stored or logged.

#### Good to know

- **Opt-in groups are off by default**, so adding the tools server never starts agent conversations, spends credit on data generation or asks to spend money unless you ask for it.
- **The server's own tools win a name clash.** If one of your company's tools has the same name as an `agent_*`, `synth_*` or Agent Cards tool you opted in to, the server's own tool is the one listed and run, so a listed tool always runs what it describes.
- **Narrow what an assistant can do** with `--allow` and `--deny`, for example `--deny send_email`, or a separate server entry with `--include cards` and its own key for payments.
- **Session id.** `createAgentToolsServer({ sessionId })` ties built-in and company tool calls to a conversation for firewall checks and history. There is no command-line flag for it.
- The server's MCP instructions tell the client what it offers, including the opt-in groups you turned on.

#### A complete example

From code, connected to an MCP client in the same process (the same pattern works with any transport):

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createAgentToolsServer } from '@autessa/mcp-tools';

// Reads AUTESSA_API_KEY (and AUTESSA_BASE_URL) from the environment.
const server = createAgentToolsServer({ include: ['builtin', 'tenant', 'agents'], deny: ['send_email'] });
const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: 'my-app', version: '1.0.0' });
await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

const { tools } = await client.listTools();
console.log(tools.map((t) => t.name));

const result = await client.callTool({
  name: 'agent_start_conversation',
  arguments: { agentId: 'ag_123', message: 'Where is order 1042?' },
});
console.log(result.structuredContent); // { agentId, conversationId, reply }
```

### The firewall proxy (`@autessa/mcp-firewall`)

#### What it is

A proxy that puts the Autessa AI Application Firewall in front of any MCP server. It sits between your MCP client and one MCP server (the **upstream**) and checks what passes between them: every tool definition the server lists, every tool call before it reaches the server, and every tool result before your model reads it. It is for anyone who connects MCP servers they don't fully control: a poisoned tool description or a hijacked result can steer your model or leak your data.

#### What you build with it

- Any third-party MCP server, wrapped with one command: unsafe tools hidden, blocked calls never run, results checked and masked.
- A remote MCP server (`--upstream-url`) wrapped and served to a team over HTTP, behind a bearer key.
- An audit trail of every tool definition, call and result an assistant used, as JSON lines (`--log-verdicts`) and as events in Autessa.
- A proxy that knows your own conversation and the person in it (`--session-id`, `--subject-id`), so a risky call can wait for an admin's approval and then run.

#### How it works

1. The proxy starts the real server from the command after `--` (stdio), or connects to `--upstream-url` (streamable HTTP). It copies the server's instructions, and passes its resources and prompts through unchanged when it has them.
2. **Tool definitions.** On every `tools/list` it sends all definitions (name, description, input schema and server name) to the firewall's `TOOL_DEFINITIONS` check. The firewall looks for poisoned descriptions, hidden instructions, excessive permissions and definitions that changed since it first saw them. The tools it withholds are hidden (`hide`, the default), or fail the whole list (`block`).
3. **Tool calls.** Every `tools/call` is checked (`TOOL_CALL`, with the tool name and arguments) before it reaches the server. A stopped call never runs.
4. **Tool results.** Every result is checked (`TOOL_RESULT`) before the client sees it: its `content` and its `structuredContent`, side by side, so an unsafe `content` can't hide behind a harmless `structuredContent`. A stopped result is withheld; a masked one reaches the client masked.
5. **Changed tools.** When the server says its tools changed (`notifications/tools/list_changed`), the proxy forgets what it checked, checks the new definitions, then forwards the notification so the client lists the tools again. The proxy declares `tools.listChanged`.
6. **Events.** Every check shows in Autessa under Firewall → Events, and through `onVerdict` and the verdict log.

What the proxy checks:

| Point | Checked | When the policy stops it |
|---|---|---|
| `TOOL_DEFINITIONS` | Yes, on every `tools/list` | The withheld tools are left out (or the whole list fails) |
| `TOOL_CALL` | Yes, every call | The call never reaches the server |
| `TOOL_RESULT` | Yes, every result (`content` and `structuredContent`) | The result is withheld |
| `USER_INPUT` | **No.** The proxy never sees the person's messages | |
| `FINAL_RESPONSE` | **No.** The proxy never sees the model's reply | |
| `VOICE` | **No** | |
| Resources and prompts | **No.** Passed through unchanged | |

To check user messages and replies too, use an adapter for your chat framework, or call the firewall from your app.

#### Main operations

The command line:

```
autessa-mcp-firewall [options] -- <command> [args...]   # wrap a local (stdio) server
autessa-mcp-firewall [options] --upstream-url <url>     # wrap a remote (HTTP) server
```

| Option | Default | What it does |
|---|---|---|
| `--policy <name>` | your company's default policy | The firewall policy to apply |
| `--profile fast\|balanced\|thorough` | the policy's setting | Which detection layers run. Any other value stops the proxy |
| `--session-id <id>` | a random id per run | Your own id for this conversation, at least 8 bytes. Not for `--transport http`, where each MCP session is its own conversation |
| `--subject-id <id>` | none | Your id for the person using the proxy. Approvals need it. With `--transport http` it applies to every client |
| `--on-tool-definitions hide\|block` | `hide` | Leave withheld tools out of the list, or fail the whole list (below) |
| `--fail-open` | off (fail closed) | If Autessa can't be reached, times out, is overloaded or fails, let traffic through instead of stopping it (below) |
| `--timeout <ms>` | the client's own timeout (30 s per attempt) | Longest one check may take, retries included. Running out of time counts as a failed check |
| `--upstream-url <url>` | | Wrap a remote server over streamable HTTP instead of a command |
| `--upstream-name <name>` | the server's own name | Name used to pin tool definitions and shown in events. Without one: the name the server reports, else the command's file name, else the URL's host |
| `--transport stdio\|http` | `stdio` | How your client connects to the proxy |
| `--port`, `--host` | `3334`, `127.0.0.1` | For `--transport http` |
| `--auth-key <key>` | none | For `--transport http`: every request must send `Authorization: Bearer <key>` (compared in constant time; anything else gets 401). At least 16 characters. **Required on any host other than loopback** (`127.0.0.1`, `::1`, `localhost`): without one the proxy refuses to start there, because anyone who could reach it could use your Autessa key and the wrapped server's tools |
| `--allowed-origins <a,b>` | none | For `--transport http`: browser origins allowed besides localhost, comma-separated (`https://app.example.com`). Any other `Origin` header gets 403 |
| `--log-verdicts [stderr\|<file>]` | off | Log every verdict as one JSON line, to stderr (the flag alone) or appended to a file |
| `--log-payloads` | off | Also log tool arguments and results. Off by default, because they can hold personal data |
| `--help`, `-h` | | Print the usage |

| Environment variable | What it does |
|---|---|
| `AUTESSA_API_KEY` | The key for the firewall checks. Required |
| `AUTESSA_SESSION_SECRET` | Your session signing secret, to sign session ids yourself instead of asking Autessa |
| `AUTESSA_BASE_URL` | A different Autessa API |
| `AUTESSA_MCP_FIREWALL_AUTH_KEY` | The HTTP bearer key, instead of `--auth-key`. Preferred: a command-line flag is visible to other users of the machine |
| `AUTESSA_MCP_ALLOWED_ORIGINS` | Extra allowed origins, instead of `--allowed-origins` |
| `AUTESSA_MCP_LOG_VERDICTS` | `stderr` or a file path, instead of `--log-verdicts` |
| `AUTESSA_MCP_LOG_PAYLOADS` | `1`, `true` or `yes`, instead of `--log-payloads` |

**Tool definitions.** Findings have a `kind`: `TOOL_POISONING`, `DEFINITION_CHANGED`, `HIDDEN_INSTRUCTIONS` or `EXCESSIVE_PERMISSION`. The firewall remembers each definition per server and name the first time it sees it (a **tool pin**), so a server that quietly changes a tool later is caught.

| Mode | Result |
|---|---|
| `hide` | Tools the firewall withholds are left out of the list, and calls to them don't run, even from a client that never listed tools. When the definitions are stopped and no tool is named, every tool is left out. A refused call is not sent to the firewall: it is reported to `onVerdict` as a `TOOL_CALL` BLOCK with reason `TOOL_WITHHELD`. A withheld tool stays refused for the session until a later check is sent its definition and lets it through, even if a later listing leaves it out |
| `block` | The whole list fails with `The Autessa firewall blocked this server's tools: <names>. Reason: <reasons>.` |

A tool that stays in the list but has findings (a `FLAG`, or a policy in monitor mode) carries them in `_meta["autessa/firewall"]`.

A client may call a tool it never listed. The proxy checks the server's tool list first (every page of it), so a withheld tool is never run.

**Calls and results.** The proxy follows the instructions the firewall sends with each verdict. This is what they come to:

| Verdict | Tool call | Tool result |
|---|---|---|
| `ALLOW`, `FLAG` | forwarded | returned |
| `BLOCK` | not run: `This can't be done.` | withheld: `Result removed by policy.` |
| `CHALLENGE` | not run: `This can't be done.` | withheld: `Result removed by policy.` |
| `REQUIRE_APPROVAL` | waits: `This is waiting for approval. Try the same call again once it's approved.` | withheld: `Result removed by policy.` |
| anything else | not run: `This can't be done.` | withheld: `Result removed by policy.` |

The text comes from the firewall, so it can differ. The client gets it as a tool result with `isError: true`, which MCP clients show to the model. It never says why: the reasons are in the verdict log and `onVerdict`.

#### What you get back

- The upstream server's tools, minus the withheld ones. Tools with findings that stay carry them in `_meta`.
- Each tool result as the server sent it, or masked, or replaced by one of the texts above.
- **Masked results.** When a result may go on but the verdict carries `redactedText` (the result with personal data and secrets masked), the client gets the masked version, never the original: `content` and `structuredContent` are each replaced by their masked form. If the masked text can't be matched back to them, the client gets it as a single text block. For a tool that declares an `outputSchema`, masked data that no longer fits the schema (a card number stored as a JSON number, say) can't be sent as `structuredContent`, so the client gets the masked text as an error result instead of a schema error. Tool-call arguments are forwarded as the client sent them: the server sends `redactedText` for results only.
- A verdict event per check, through `onVerdict` (from code) or the verdict log: `{ phase, server, toolName?, verdict?, withheld?, payload?, error? }`. A verdict log line holds the time (`ts`), `phase`, `server`, `toolName`, `action`, `enforced`, `reasons`, `findings` (the finding kinds), `eventId`, `withheld` and `error`, plus `payload` only with `--log-payloads`. It never holds your key.

#### Key, permissions and limits

- A key allowed to use the firewall (a developer key works), in `AUTESSA_API_KEY`. It needs the `AAF_SESSION_START` permission unless you set `AUTESSA_SESSION_SECRET`.
- Tool pins are read-only through the API: only a company admin, signed in to Autessa, approves a changed definition, in the firewall's tool definitions. An API key can list pins but never approve one.
- HTTP mode needs `--auth-key` (16 characters or more) on any non-loopback host.

#### Good to know

- **Monitor mode.** When your policy only monitors, verdicts come back with `enforced: false`. The proxy then withholds and blocks nothing: every tool is listed (flagged ones carry their findings in `_meta["autessa/firewall"]`), every call runs and every result is returned unmasked. The verdict log and `onVerdict` still show what the policy would have done. Set the policy to Enforce to stop anything.
- **No policy.** Until your company has a policy, nothing is checked: every action is `ALLOW`, and `warnings` on the verdict says so (it is also printed once to stderr).
- **Fail closed by default.** When a check can't be made, the proxy stops traffic: the tool list fails, a call doesn't run, and a result is withheld, each with a plain message. A call to a tool whose definition hasn't been checked (because the check failed, or the tool was not in the last listing) is refused too. When retrying won't help (a rejected key, a policy that doesn't exist, a refused session id, an answer that isn't a verdict), the message says what is wrong; otherwise it says to try again shortly.
- **Fail open.** `--fail-open` (`failOpen: true`) lets traffic through only when Autessa can't be reached, times out, is overloaded or fails. Any other failed check still stops the step. Watch the verdict log when you use it.
- **Alerts.** To react in your own system when the firewall alerts your team, poll `events()` from a separate job with its own `AAF_MONITOR` key. See [Alerts](https://github.com/Autessa-Inc/autessa-js/tree/main/packages/firewall#alerts).
- **Conversation id.** Over HTTP it is the MCP session id, so each MCP session is its own conversation. On stdio it is a random id for as long as the proxy runs, or your own with `--session-id` (`sessionId`). Take your own id from your server's records, never from the end user, and use one per conversation. A placeholder such as `demo`, and an id under 8 or over 1,024 bytes, is refused at start.
- **Person.** `--subject-id` (`subjectId`) is your id for the signed-in person. It is sent with every check. `--transport http` and `startHttpProxy` use one for every client, so run one proxy per person if you need it. When the person changes, start a new conversation.
- **Sessions.** The proxy turns the conversation id into a signed session id. By default Autessa signs it, and your key needs the `AAF_SESSION_START` permission. To sign it yourself, set `AUTESSA_SESSION_SECRET` (from AI Firewall > Session signing), or pass `sessions: { secret }` from code.
- **Tool settings.** From code, `toolSettings` says what you know about a tool: `{ send_report: { toolGated: true, toolDisclosure: { sensitive: true }, toolType: 'SEND_EMAIL' } }` (it needs a verified person, returns sensitive records, and is of that type). They can only add protection: when the policy has a setting for the tool, the policy's is used.
- **Approvals.** A call that needs approval doesn't run. The model gets the waiting text, and an admin approves or rejects the call in Autessa. Once approved, the same call (same tool and arguments) made again in the same conversation runs. Approvals need the person's id (`--subject-id`, `subjectId`): nobody can approve a call from an anonymous conversation. A stdio proxy gets a new random conversation id each time it starts, so set `--session-id` if an approval must outlive a restart.
- **Verification.** MCP gives the proxy no way to ask the person a question, so a call that needs verification is blocked. An app that gives the proxy its own conversation id and person id can verify the person itself, with [`@autessa/firewall`](https://github.com/Autessa-Inc/autessa-js/tree/main/packages/firewall) and the same two ids. The call can then be made again, and is checked again.
- **HTTP mode.** Each MCP session is its own conversation, and all sessions share one connection to the upstream server. A request with a disallowed `Origin` gets 403 before anything else (DNS-rebinding protection, as the MCP transport spec asks); then, with an auth key, a request without the right bearer key gets 401. Requests with no `Origin` (non-browser MCP clients) and from `localhost`, `127.0.0.1` or `[::1]` origins are always allowed. The proxy sends no CORS headers and doesn't answer a browser's preflight (`OPTIONS`) request, so `--allowed-origins` only helps when a page and the proxy share an origin, for example behind a reverse proxy.
- **The proxy sees tools only.** It never checks the person's messages, the model's replies or voice; resources and prompts pass through unchanged.

#### A complete example

Wrap a filesystem server, enforce a named policy, and log every verdict to a file:

```bash
claude mcp add files --env AUTESSA_API_KEY="$AUTESSA_API_KEY" -- \
  npx -y @autessa/mcp-firewall --policy mcp-strict --log-verdicts /tmp/mcp-verdicts.jsonl \
  -- npx -y @modelcontextprotocol/server-filesystem /data
```

From code, with your own conversation id, the person and your own logger:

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

Expected result when your policy enforces: a tool whose description tells the model to do something it shouldn't is missing from the list, and a call to it returns:

```
This can't be done.
```

### Search and Drive tools (retrieval)

**What it is.** Three built-in tools that let an assistant answer from your own data instead of the model's memory: `autessadb_search` searches an AutessaDB table, `drive_search` searches files in a Drive, and `drive_read` reads a Drive file. AutessaDB is Autessa's database (typed tables with row security and optional vector search); a Drive is Autessa file storage.

**What you build with it.** An assistant that answers "What is our refund policy?" from an FAQ table; one that finds the clause about late fees in a contract Drive and quotes it; one that reads a policy PDF a colleague points it to.

**How it works.** The tools are in the `builtin` group, on by default. Your client lists them with the input schema Autessa defines, and the model fills in the table or Drive and the query. Autessa searches as the key's owner: only tables and Drives that person can open. A table column is searchable when it is vectorized (in the CDK, `vectorize` on the `Table`).

**Main operations.**

| Tool | What it does |
|---|---|
| `autessadb_search` | Search an AutessaDB table |
| `drive_search` | Search files in a Drive |
| `drive_read` | Read a Drive file |

**What you get back.** The tool's answer as JSON text and `structuredContent`: the hits (or the file's text) as Autessa returns them.

**Key, permissions and limits.** A developer key reaches only the tables and Drives you can open: ask the owner to share one with you. Older free keys don't reach tables: create a new one.

**Good to know.** The exact arguments are in the tool definition your client receives from `tools/list`. The same searches are available in code from the retrieval package of each Autessa SDK.

**A complete example.** Add the server (see [Quickstart](#quickstart)), then ask: "Search the FAQ table for our refund policy." The assistant calls `autessadb_search` and answers from the hits.

### SMS and email tools (messaging)

**What it is.** `send_sms` and `send_email` send messages through your company's Autessa message tools: from the numbers and senders your company already set up in Autessa, with the same rules, history and logs as anything else sent from Autessa.

**What you build with it.** An assistant that texts a customer that their order shipped, or emails a summary at the end of a conversation.

**How it works.** Both are in the `builtin` group. The tools server runs them on Autessa (`POST /clients/agent-tools/send_sms/invoke`, `.../send_email/invoke`). In the Autessa SDKs, `send_sms` takes `to` (an E.164 number such as `+15555550123`), `body` and an optional `from` (without it, SMS goes from your company's default number); `send_email` takes `to` (one address or a list), `subject`, `body` and an `html` flag. Your client gets the exact schema from `tools/list`.

**Main operations.**

| Tool | What it does |
|---|---|
| `send_sms` | Send a text message |
| `send_email` | Send an email |

**What you get back.** The tool's answer, for example a message id and a status such as `QUEUED`.

**Key, permissions and limits.** A developer key works. A key that may not send gets an error result.

**Good to know.** When the message tool reports a problem (for example no SMS number is set up), the result has `isError: true` and the reason. Add `--deny send_email` (or `send_sms`) to keep an assistant from sending.

**A complete example.** Ask: "Text +15555550123 that order 1042 shipped." The assistant calls `send_sms`.

### Approval tools (approvals)

**What it is.** `request_approval` asks a person to approve an action (a refund, a wire, a record change), and `get_approval` checks the answer. Approvers decide in Autessa.

**What you build with it.** An assistant that asks a supervisor before it issues a refund, and only goes ahead on `APPROVED`.

**How it works.**

1. The model calls `request_approval` with a short title, optional details, who may approve (member emails or team names; by default your company's approvers) and how long the request stays open. In the Autessa SDKs these are `title`, `details`, `approvers` and `timeoutSec` (default 3600 seconds).
2. Autessa answers at once with an approval id.
3. The approvers decide in Autessa.
4. The model calls `get_approval` with the `approvalId` until the decision is no longer `PENDING`. If nobody decides before the request's timeout, the decision becomes `EXPIRED`.

**Main operations.**

| Tool | What it does |
|---|---|
| `request_approval` | Ask a person to approve an action |
| `get_approval` | Check an approval: `PENDING`, `APPROVED`, `DENIED` or `EXPIRED` |

**What you get back.** An approval id; then the decision, and who decided.

**Key, permissions and limits.** A developer key works.

**Good to know.** Treat anything but `APPROVED` as "don't do it". The firewall can also hold a single tool call for approval (`REQUIRE_APPROVAL`); that approval is tied to the exact call and is separate from these requests. With the firewall proxy, the same call made again runs once it is approved.

**A complete example.** Ask: "Ask finance to approve a $120 refund for order 1042, then tell me what they decide." The assistant calls `request_approval`, then `get_approval`.

### Your company's tools

**What it is.** The `tenant` group lists your company's own tools: AutessaScript programs (`.as` files) and built-in tool types that your company built in Autessa or deployed with the CDK. AutessaScript is the language of Autessa tools: modern JavaScript run in a sandbox on Autessa.

**What you build with it.** An assistant that can look up an order, open a ticket or run any other tool your company already built, with no new code.

**How it works.** On `tools/list` the server asks Autessa for the company's tools the key may run (`include=tenant`) and lists each with the name, title, description and input schema Autessa gives it. On `tools/call` it runs the tool on Autessa (`POST /clients/agent-tools/{name}/invoke`).

**Main operations.** Whatever tools your company has. Use `--allow` and `--deny` to pick them.

**What you get back.** The tool's output as JSON text, plus `structuredContent` for an object; `isError: true` when the tool reports an error.

**Key, permissions and limits.** The key decides which company tools appear: only the ones it may run.

**Good to know.** A company tool with the same name as an opt-in tool you turned on is hidden by the opt-in tool. Your company's firewall policy applies to these calls on the Autessa side when it checks tool calls.

**A complete example.** `npx -y @autessa/mcp-tools --include tenant --allow lookup_order` gives the assistant only your company's `lookup_order` tool.

### Agent tools (opt-in `agents`)

**What it is.** Four tools that let the assistant talk to the agents you deployed on Autessa. Each agent runs on Autessa with its own instructions, tools, model and firewall policy.

**What you build with it.** An assistant that hands billing questions to your deployed billing agent, or a test session in Claude Code that holds a short conversation with an agent and checks its replies.

**How it works.** Add `agents` to `--include`. The tools server answers these tools itself with the agents package, through `/clients/agents/*`.

1. `agent_start_conversation` opens a conversation and sends the first message.
2. `agent_send_message` sends each next turn with the conversation id.
3. `agent_conversation_status` checks whether it is still open; `agent_close_conversation` ends it.

**Main operations.**

| Tool | Arguments | Returns |
|---|---|---|
| `agent_start_conversation` | `agentId`, `message` (required), `externalId` (your own id for the conversation, optional; the agent's tools see it as the `externalId` environment variable) | `agentId`, `conversationId`, `reply`, and `agentName` when Autessa sends one |
| `agent_send_message` | `agentId`, `conversationId`, `message` (all required) | `conversationId`, `reply` |
| `agent_conversation_status` | `agentId`, `conversationId` | `conversationId`, `status`: `IN_PROGRESS`, `CLOSED` or `NOT_FOUND` |
| `agent_close_conversation` | `agentId`, `conversationId` | `conversationId`, `closed: true` |

**What you get back.** JSON text plus `structuredContent` with the fields above.

**Key, permissions and limits.** The key must be allowed to use the agent. A developer key reaches only the agents you can open: ask the owner to share one. Older free keys don't reach agents.

**Good to know.** The agent's own firewall policy applies on Autessa on every turn. A missing or empty required argument comes back as an error result (`"<name>" is required and must be a non-empty string.`).

**A complete example.** Run with `--include builtin,tenant,agents`, then ask: "Ask agent ag_123 where order 1042 is." The assistant calls `agent_start_conversation`.

### Synthetic data tools (opt-in `synth`)

**What it is.** Six tools that make realistic synthetic data from a plain-language description, so you can test, demo and evaluate without real customer data.

**What you build with it.** "Make 20 sample support tickets for a bike shop" in Claude Code; a background job that fills a table with sample rows, reviewed batch by batch; a CSV dataset to download.

**How it works.** Add `synth` to `--include`. The tools server answers these tools itself with the synth package, through `/clients/synthetic-data/*`.

1. Optionally, `synth_propose_schema` suggests columns for the data you describe.
2. For a small set, `synth_generate` returns rows right away. Without columns, they are proposed from the description.
3. For a large set, `synth_create_job` starts a background job that writes a dataset file (`DATASET_FILE`, the default) or into an existing table (`EXISTING_TABLE`). With `writeMode: "REVIEW"` each batch waits for review; `DIRECT` writes as it goes.
4. `synth_job_status` reads the job; `synth_preview` shows a batch as staged for review; `synth_export` gives a download link for a finished file job.

**Main operations.**

| Tool | Arguments | Returns |
|---|---|---|
| `synth_propose_schema` | `description` (required), `examples` | Suggested columns in `schema.columnDefinitions` |
| `synth_generate` | `description`, `columns`, `rowCount` (at least 1), `examples`; give a description, columns or both | The rows, with how many were made and dropped |
| `synth_create_job` | as `synth_generate`, plus `name`, `targetType` (`DATASET_FILE` or `EXISTING_TABLE`), `tableId`, `fileFormat` (`JSONL`, the default, or `CSV`), `writeMode` (`REVIEW` or `DIRECT`) | `jobId` |
| `synth_job_status` | `jobId` | The job: its status and progress |
| `synth_preview` | `jobId`, `batchIndex` (default: the next batch to review) | That batch's rows |
| `synth_export` | `jobId`, `format` (default: the job's own file format) | A download link |

**What you get back.** JSON text plus `structuredContent`, as the synth package returns it.

**Key, permissions and limits.** The key must be allowed to use synthetic data. Generating data spends credit, which is why the group is off by default.

**Good to know.** Pass `synth_propose_schema`'s `schema.columnDefinitions` as `columns` to `synth_generate` or `synth_create_job`. The MCP tools don't approve or discard a review job; do that with the synth package of an Autessa SDK. Bad arguments come back as error results that name the argument.

**A complete example.** Run with `--include builtin,tenant,synth`, then ask: "Make 20 sample support tickets for a bike shop." The assistant calls `synth_generate`.

### Agent Cards tools (opt-in `cards`)

**What it is.** Agent Cards let an assistant pay for things without ever seeing a card number. The model asks to pay (a one-time purchase, a subscription or a vendor bill); Autessa checks the request against the card's limits and your company's payment rules; and a person approves it from a push notification when your rules say so. Everything is paid from your company's prepaid balance.

**What you build with it.** An assistant that orders office supplies, starts a monthly software seat, or pays a vendor's invoice by bank transfer, with a person approving when the rules say so.

**How it works.**

1. A company admin creates an API key with "Pay with Agent Cards" in Settings → API keys, then picks that key on a card in Agent Cards.
2. Run the tools server with `--include cards` and that key, ideally as its own server entry.
3. The model asks to pay. Autessa answers with a status; while it is `PENDING_APPROVAL`, a person got a push notification.
4. The model calls `check_payment_request`, which waits up to 45 seconds for the decision and, if it is still pending, says to call again. (MCP clients commonly give a tool call about 60 seconds.)
5. On approval, a purchase gets a single-use card locked to the merchant and amount; a subscription gets a reusable card locked to the merchant; a bill payment is sent to the vendor by bank transfer.
6. Code you write (never the model) reads the approved card with `cardDetails()` from [`@autessa/cards`](https://github.com/Autessa-Inc/autessa-js/tree/main/packages/cards) to fill a checkout.

**Main operations.**

| Tool | Arguments (required in bold) | What it does |
|---|---|---|
| `request_purchase` | **`merchant`**, **`amountCents`**, **`reason`**, `items` (`name`, `quantity`, `unitPriceCents`), `merchantUrl`, `category`, `cardId` | Ask to buy something once. If approved, a single-use card locked to the merchant and amount is ready for checkout |
| `request_subscription` | **`merchant`**, **`amountPerCycleCents`**, **`cadence`** (`WEEKLY`, `MONTHLY`, `QUARTERLY`, `YEARLY`), **`reason`**, `merchantUrl`, `category`, `cardId` | Ask to start a recurring payment. Renewals at or under the approved price go through |
| `pay_bill` | **`vendorId`**, **`amountCents`**, **`invoiceRef`**, `reason`, `invoiceText`, `cardId` | Ask to pay a vendor's invoice by bank transfer. `invoiceRef` catches paying the same bill twice |
| `check_payment_request` | **`requestId`** | Wait up to 45 s for the decision; if it is still pending, it says to call again |
| `cancel_payment_request` | **`requestId`** | Withdraw a request, or end a subscription |
| `list_payment_cards` | | The cards this key may pay with, and their limits |
| `card_balance` | `cardId` | What a card can pay right now: the company balance, limited by the card's caps |
| `list_vendors` | | Bill-pay vendors (bank details show only the last 4 digits) |
| `propose_vendor` | **`name`** | Suggest a new vendor. A person adds its bank details, and its first payment always needs a person's approval |

Amounts are whole cents (1950 is $19.50).

**What you get back.** Short plain text built from masked summaries, for example `card ready ••••4242, $195 limit, Staples`, with the status in plain words, the amount, the merchant or vendor and any decline reason. Statuses: `PENDING_REVIEW`, `PENDING_APPROVAL`, `APPROVED`, `DECLINED`, `USED`, `EXPIRED`, `CANCELED`, `FAILED`.

**Key, permissions and limits.** An API key with "Pay with Agent Cards", made by a company admin, and a card bound to it. The card is the one the model names (`cardId`), else `--card-id`, else the key's only open card; a key with no card, or with several and none named, gets a message saying so.

**Good to know.** No tool returns a card number or security code, and anything that looks like a card number is removed from the text. A refused request (a bad argument, a declined payment, a request that can't change now) comes back as text, `Couldn't <do it>: <why>`, so the model can explain or adjust; key, permission and server problems come back as error results. From code, `createAgentToolsServer({ checkWaitSeconds })` changes the 45-second wait. Off by default, so adding the server never asks to spend money unless you opt in.

**A complete example.**

```bash
claude mcp add autessa-cards --env AUTESSA_API_KEY="$AUTESSA_CARDS_KEY" -- npx -y @autessa/mcp-tools --include cards
```

On Windows (PowerShell):

```powershell
claude mcp add autessa-cards --env AUTESSA_API_KEY="$env:AUTESSA_CARDS_KEY" '--' npx -y @autessa/mcp-tools --include cards
```

Then ask "Order 10 reams of copy paper from Staples" or "Pay the November invoice from Acme Cleaning".

### The AI Application Firewall

**What it is.** The Autessa AI Application Firewall checks each step of an AI agent's conversation before it goes ahead. It catches prompt injection, data leaks, risky tool calls, poisoned tool definitions and cloned voices. The firewall proxy uses three of its checks (phases): `TOOL_DEFINITIONS`, `TOOL_CALL` and `TOOL_RESULT`. Autessa agents run it on every turn by themselves, and the tools server's calls are checked on the Autessa side when your policy checks tool calls.

**What you build with it.** Through this repo: safe use of third-party MCP servers. With the SDKs and framework adapters: checks on user messages, replies and voice as well.

**How it works.**

1. Each check is one request (`POST /clients/aaf/inspect`) with a signed session id (the same for the whole conversation), the phase and the content, plus optional `subjectId`, `policyName` and `profile`.
2. Autessa runs its detection layers and applies a firewall policy: the company's default policy, or the named one.
3. Autessa returns a verdict: an action, the instructions to follow, whether the policy enforced it, reasons and findings.
4. The caller acts on it. The proxy does this for you, as in [the firewall proxy](#the-firewall-proxy-autessamcp-firewall).
5. Every check is logged as an event, under Firewall → Events in Autessa.

Configuration lives in the Autessa web app under **AI Application Firewall**: set the policy to **Enforce**, add rules (for example a BLOCK rule for prompt injection), create named policies (`--policy`), and review pinned tool definitions. A CDK project can set policies in code with `FirewallPolicy`.

**Main operations.** The proxy's checks (definitions, calls, results) and, from your own app, answering a challenge (`/clients/aaf/challenge/start` and `/clients/aaf/challenge/verify`).

**What you get back.** A verdict:

| Field | Meaning |
|---|---|
| `action` | `ALLOW` (go on), `FLAG` (go on; recorded for review), `CHALLENGE` (the person must verify first), `REQUIRE_APPROVAL` (a person must approve first), `BLOCK` (stop) |
| `instructions` | What to do with this step. The proxy follows these, not the action |
| `enforced` | `false` when the policy is in monitor mode: the action is only what the policy would do |
| `reasons` | Codes such as `PROMPT_INJECTION`, `TOOL_WITHHELD`. New codes are added over time |
| `findings` | Details. For tool definitions each has a `kind` (`TOOL_POISONING`, `DEFINITION_CHANGED`, `HIDDEN_INSTRUCTIONS`, `EXCESSIVE_PERMISSION`) and the tool's name |
| `eventId` | The logged event |
| `safeReply` | The policy's reply to show instead of a blocked message |
| `redactedText` | The checked content with personal data and secrets masked |
| `withheldTools` | Tools to hide, as `server/name` |
| `challenge` | The prompt to ask, the methods, the challenge id |

**Key, permissions and limits.** A developer key works. Only a company admin, signed in to Autessa, approves a changed tool definition.

**Good to know.** Until your company has a policy, nothing is checked: every action is `ALLOW`, and `warnings` on the verdict says so (it is also printed once to stderr). To stop anything, set the policy to Enforce and add a BLOCK rule. In monitor mode, nothing is blocked, rewritten or withheld. A changed tool definition stays withheld until a company admin approves it.

**A complete example.** See [the firewall proxy's example](#a-complete-example-1).

## The Autessa CDK in depth

The Autessa CDK (Cloud Development Kit) manages all your Autessa resources as code, across as many tenants as you run.

You describe your tables, AutessaScript tools, agents, firewall policies, apps, phone numbers and permissions in Python, TypeScript or Java (or YAML), test them offline, preview every change against a real tenant (`diff`), and deploy to one tenant or a whole group of them (`deploy`, with "fanout"). For this repo it matters in three ways: the company tools the tools server lists can be deployed with the CDK; the CDK's `FirewallPolicy` sets the policies the proxy applies (`--policy`); and its `McpServer` construct registers an outside MCP server (`url`, auth type, auth secret) that your Autessa agents can use.

Install it with `pip install autessa-cdk`, `npm install @autessa/cdk` or `com.autessa:autessa-cdk`, and see [the Autessa CDK in every language](#the-autessa-cdk-in-every-language) below for the commands and per-language docs. In CI, [autessa-deploy-action](https://github.com/Autessa-Inc/autessa-deploy-action) previews on every pull request and deploys on merge. A complete project to start from is [autessa-cdk-sample](https://github.com/Autessa-Inc/autessa-cdk-sample).

## Connect your MCP client

Each block below is complete. Replace `your-notes-mcp-server` with the server you want to wrap.

### Claude Code

```bash
# The tools server
claude mcp add autessa-tools --env AUTESSA_API_KEY="$AUTESSA_API_KEY" -- npx -y @autessa/mcp-tools
# With the opt-in groups
claude mcp add autessa-tools --env AUTESSA_API_KEY="$AUTESSA_API_KEY" -- npx -y @autessa/mcp-tools --include builtin,tenant,agents,synth
# A server wrapped by the firewall
claude mcp add notes --env AUTESSA_API_KEY="$AUTESSA_API_KEY" -- \
  npx -y @autessa/mcp-firewall -- npx -y your-notes-mcp-server
```

On Windows (PowerShell), quote `'--'` and the `--include` list:

```powershell
claude mcp add autessa-tools --env AUTESSA_API_KEY="$env:AUTESSA_API_KEY" '--' npx -y @autessa/mcp-tools --include "builtin,tenant,agents,synth"
claude mcp add notes --env AUTESSA_API_KEY="$env:AUTESSA_API_KEY" '--' `
  npx -y @autessa/mcp-firewall '--' npx -y your-notes-mcp-server
```

### Claude Desktop

In `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "autessa-tools": {
      "command": "npx",
      "args": ["-y", "@autessa/mcp-tools"],
      "env": { "AUTESSA_API_KEY": "<keyId>:<secret>" }
    },
    "notes": {
      "command": "npx",
      "args": ["-y", "@autessa/mcp-firewall", "--", "npx", "-y", "your-notes-mcp-server"],
      "env": { "AUTESSA_API_KEY": "<keyId>:<secret>" }
    }
  }
}
```

### Cursor

In `.cursor/mcp.json` in your project, or `~/.cursor/mcp.json` for every project:

```json
{
  "mcpServers": {
    "autessa-tools": {
      "command": "npx",
      "args": ["-y", "@autessa/mcp-tools"],
      "env": { "AUTESSA_API_KEY": "${env:AUTESSA_API_KEY}" }
    },
    "notes": {
      "command": "npx",
      "args": ["-y", "@autessa/mcp-firewall", "--", "npx", "-y", "your-notes-mcp-server"],
      "env": { "AUTESSA_API_KEY": "${env:AUTESSA_API_KEY}" }
    }
  }
}
```

### VS Code

In `.vscode/mcp.json`. VS Code asks for the key once and stores it securely, so it is never written to the file:

```json
{
  "inputs": [{ "type": "promptString", "id": "autessa-api-key", "description": "Autessa API key", "password": true }],
  "servers": {
    "autessa-tools": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@autessa/mcp-tools"],
      "env": { "AUTESSA_API_KEY": "${input:autessa-api-key}" }
    },
    "notes": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@autessa/mcp-firewall", "--", "npx", "-y", "your-notes-mcp-server"],
      "env": { "AUTESSA_API_KEY": "${input:autessa-api-key}" }
    }
  }
}
```

### HTTP mode and keys

**Tools server.** In HTTP mode every request must send the caller's own Autessa key, in `X-Autessa-Api-Key` or in the `Authorization` header (no `Bearer` prefix needed; one is stripped if present; `X-Autessa-Api-Key` wins when both are sent). The key is used for that request only. It is never stored or logged. The server is stateless: each request is a POST to `/mcp` and builds a fresh server with that key.

| Request | Answer |
|---|---|
| No key (and no `--allow-env-key`) | 401 with a JSON-RPC error: `Missing Autessa API key. Send it in the Authorization header (no Bearer prefix needed).` |
| Another path | 404 `Not found. The MCP endpoint is /mcp.` |
| Not a POST | 405 `Method not allowed. This server is stateless; use POST.` |

```bash
autessa-mcp-tools --transport http --port 3333
claude mcp add --transport http autessa-tools http://127.0.0.1:3333/mcp --header "Authorization: $AUTESSA_API_KEY"
```

On Windows (PowerShell):

```powershell
autessa-mcp-tools --transport http --port 3333
claude mcp add --transport http autessa-tools http://127.0.0.1:3333/mcp --header "Authorization: $env:AUTESSA_API_KEY"
```

**Firewall proxy.** The proxy always calls the firewall with its own `AUTESSA_API_KEY`. Clients connect to `http://<host>:3334/mcp`, start with an MCP initialize request, and keep the session the proxy gives them. On a non-loopback host, set a bearer key of 16 characters or more:

```bash
export AUTESSA_MCP_FIREWALL_AUTH_KEY="<a long random string>"
autessa-mcp-firewall --transport http --host 0.0.0.0 --port 3334 --upstream-url https://mcp.example.com/mcp
claude mcp add --transport http notes http://<proxy host>:3334/mcp --header "Authorization: Bearer $AUTESSA_MCP_FIREWALL_AUTH_KEY"
```

| Request | Answer |
|---|---|
| An `Origin` that is not allowed | 403 |
| With an auth key, a wrong or missing bearer key | 401 `Unauthorized: send Authorization: Bearer <key>.` |
| Another path | 404 |
| No session and not an initialize request | 400 `No valid session. Start with an initialize request.` |

## Use from code

Install the package you need (`npm install @autessa/mcp-tools` or `npm install @autessa/mcp-firewall`) with `@modelcontextprotocol/sdk`.

### `@autessa/mcp-tools`

```ts
import { createAgentToolsServer } from '@autessa/mcp-tools';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const server = createAgentToolsServer({ include: ['builtin', 'agents', 'synth'], deny: ['send_email'] });
await server.connect(new StdioServerTransport());
```

`createAgentToolsServer(options)` returns an MCP `Server`, not yet connected.

| Option | Default | What it does |
|---|---|---|
| `client` | env `AUTESSA_API_KEY` and `AUTESSA_BASE_URL` | An `AutessaClient`, or client options (`apiKey`, `baseUrl`, `timeoutMs`, `maxAttempts`, `headers`, ...) |
| `include` | `['builtin', 'tenant']` | The groups: `builtin`, `tenant`, `agents`, `synth`, `cards` |
| `allow` | all | Only these tool names |
| `deny` | none | Never these tool names |
| `sessionId` | none | Ties built-in and company tool calls to a conversation for firewall checks and history |
| `cardId` | the key's only card | Agent Cards: the card to pay with when the model doesn't name one |
| `checkWaitSeconds` | `45` | Agent Cards: how long `check_payment_request` waits for a decision |

`startHttpServer(options)` starts the streamable HTTP server and resolves once it is listening; `createHttpHandler(options)` gives the request handler, to plug into your own Node HTTP server. Their options are the ones above (except `client`) plus:

| Option | Default | What it does |
|---|---|---|
| `port` | `3333` | Port (`startHttpServer`) |
| `host` | `127.0.0.1` | Address (`startHttpServer`) |
| `path` | `/mcp` | URL path |
| `allowEnvKey` | `false` | Let requests without a key use env `AUTESSA_API_KEY` |
| `clientOptions` | none | Base URL and other client options; the key always comes from the request |

Also exported: `toMcpTool` (an Autessa agent tool to an MCP tool definition), `toCallToolResult` (an invoke response to an MCP result), `keyFromRequest` (reads the caller's key from the headers), `AGENT_TOOLS`, `SYNTH_TOOLS`, `CARD_TOOLS` (the opt-in tool definitions), `DEFAULT_INCLUDE`, `MCP_CHECK_WAIT_SECONDS` (45), `SERVER_NAME` and `SERVER_VERSION`.

### `@autessa/mcp-firewall`

`createFirewallProxy(options)` connects to the upstream server and returns `{ server, upstream, sessionId, hiddenTools, close() }`: connect `server` to a transport; `hiddenTools` is the set of tools withheld in this session; `close()` closes the proxy, and the upstream if the proxy opened it.

| Option | Default | What it does |
|---|---|---|
| `upstream` | required | `{ command, args?, env?, cwd?, name? }` for a local server, `{ url, headers?, name? }` for an HTTP server, or `{ client, name? }` for an MCP `Client` you already connected |
| `firewall` | env `AUTESSA_API_KEY` | A `Firewall`, an `AutessaClient`, or client options |
| `sessions` | env `AUTESSA_SESSION_SECRET`, else Autessa signs | `{ secret?, environment? }`: how session ids are signed. Not used when `firewall` is a `Firewall` |
| `policyName` | default policy | The policy to apply |
| `profile` | the policy's setting | `fast`, `balanced` or `thorough` |
| `subjectId` | none | The person this proxy serves, from your own sign-in. Approvals need it |
| `toolSettings` | none | Per tool name: `toolGated`, `toolDisclosure`, `toolType`. They can only add protection |
| `sessionId` | a random UUID per proxy | Your conversation id, from your server's records. Never take it from the end user, and use one per conversation. A placeholder, and an id under 8 or over 1,024 bytes, throws |
| `onToolDefinitions` | `hide` | `hide` or `block` |
| `failOpen` | `false` | Let traffic through when Autessa can't be reached, times out, is overloaded or fails |
| `timeout` | the client's timeout (30 s per attempt) | Longest one check may take, in milliseconds, retries included |
| `onVerdict` | none | Called with every verdict event. Never receives your key |

`startHttpProxy(options)` serves the proxy over streamable HTTP and returns `{ http, close() }`. It takes the options above except `sessionId` (each MCP session is its own conversation), plus `port` (3334), `host` (`127.0.0.1`), `path` (`/mcp`), `authKey` (required when `host` is not a loopback address; at least 16 characters; the call throws otherwise) and `allowedOrigins`.

`createVerdictLogger({ destination, includePayloads })` returns an `onVerdict` function that writes one JSON line per verdict to `stderr` (the default) or appends it to a file. It leaves `payload` (tool arguments and results) out unless `includePayloads` is true.

Also exported: `decide`, `stops` and `withheldToolNames` (the verdict helpers from `@autessa/firewall`), `connectUpstream`, `permanentFailure`, `originCheck`, `isLoopbackHost`, `bearerMatches`, `TOOL_WITHHELD_VERDICT`, `AUTH_KEY_ENV`, `ALLOWED_ORIGINS_ENV`, `MIN_AUTH_KEY_LENGTH`, `PROXY_NAME` and `PROXY_VERSION`.

A shared HTTP proxy for a team, in code:

```ts
import { startHttpProxy, createVerdictLogger } from '@autessa/mcp-firewall';

const { close } = await startHttpProxy({
  upstream: { url: 'https://mcp.example.com/mcp' },
  host: '0.0.0.0',
  port: 3334,
  authKey: process.env.AUTESSA_MCP_FIREWALL_AUTH_KEY, // 16 characters or more
  policyName: 'mcp-strict',
  onVerdict: createVerdictLogger({ destination: '/var/log/mcp-verdicts.jsonl' }),
});
```

## Run the tools server in Docker

The repo's `Dockerfile` builds the tools server (stdio) on Node 22. Build it from the repository root and pass the key in the environment:

```bash
docker build -t autessa-mcp-tools .
docker run -i --rm -e AUTESSA_API_KEY autessa-mcp-tools --include builtin,tenant
```

The image runs as the `node` user. Arguments after the image name go to `autessa-mcp-tools`.

## Troubleshooting

| You see | What it means | What to do |
|---|---|---|
| `AUTESSA_API_KEY is not set...` | The server or proxy started without a key | Add `AUTESSA_API_KEY` to the `env` block of your client config |
| The tools server lists fewer tools than you expect | The key may not run them, or `--allow`/`--deny` hides them, or the group isn't in `--include` | Check the key's permissions and the flags |
| `Tool "<name>" is not available on this server.` | `--allow` or `--deny` hides that tool | Change the flags |
| An error result with `(<hint>) [request <id>]` | Autessa refused the call | Follow the hint; quote the request id to support |
| `The Autessa firewall could not check this server's tools, so they are withheld.` | The proxy couldn't reach the firewall, or the key or policy is wrong | Read the reason in the message; check `--policy` and the key |
| `This API key can't start firewall sessions...` | The key lacks the `AAF_SESSION_START` permission | Add it to the key, or set `AUTESSA_SESSION_SECRET` |
| `... is a placeholder, not a conversation id.`, `The conversation id is too short...` | `--session-id` (or `sessionId`) can't stand for one conversation | Use your own id for the conversation, with a prefix if it is short: `support-chat-42` |
| A call keeps waiting for approval | No admin approved it, the arguments changed, the conversation changed, or there is no person id | Make the same call again in the same conversation, and set `--subject-id` |
| `...has not been able to check the definition of "<tool>", so it did not run.` | The last tool-definitions check failed, or the tool wasn't in the last listing | List the tools again |
| Nothing is ever hidden or blocked | Your company has no policy, or it is in monitor mode (`enforced: false`) | Create a policy in AI Application Firewall and set it to Enforce |
| A withheld tool you trust | A changed definition is withheld until approved | A company admin approves it in the firewall's tool definitions |
| `Refusing to serve HTTP on <host> without an auth key...` | HTTP proxy on a non-loopback host | Set `AUTESSA_MCP_FIREWALL_AUTH_KEY` (16+ characters) or listen on `127.0.0.1` |
| `Unknown --include value ...`, `--on-tool-definitions must be hide or block.`, `--profile must be fast, balanced or thorough.`, `--timeout must be a number of milliseconds.` | A bad flag value | Use one of the listed values |
| `Say which server to wrap: --upstream-url <url> or -- <command> [args...].` | The proxy has nothing to wrap | Add `-- <command>` or `--upstream-url` |

## Developing

```bash
npm install
npm run check   # typecheck, tests, build
```

The packages declare `@autessa/core`, `@autessa/cards`, `@autessa/firewall`, `@autessa/agents` and `@autessa/synth` as `^0.2.0` ranges, and they come from npm. Each package also has a `server.json` for the MCP registry (`io.github.Autessa-Inc/mcp-tools` and `io.github.Autessa-Inc/mcp-firewall`).

## Glossary

| Term | Meaning |
|---|---|
| **Agent** | An AI agent in Autessa: instructions, a model, tools and a firewall policy. It runs on Autessa; the `agent_*` tools talk to it. |
| **Agent Cards** | Payment cards for AI agents. The agent asks to pay; Autessa checks limits and rules, a person approves when needed, and a single-use card, a subscription card or a bill payment is paid from the company's prepaid balance. |
| **Agent tools** | Autessa's built-in tools (such as `send_sms`, `request_approval`, `drive_search`) plus your company's own, run through `/clients/agent-tools/{name}/invoke`. |
| **AI Application Firewall** | Autessa's firewall for AI agents. It checks user input, tool calls, tool results, replies, voice and tool definitions, and answers allow, flag, challenge, require approval or block. Also the name of its page in the web app. |
| **API key** | A key a company admin creates in Settings → API keys, with chosen permissions. Format `<keyId>:<secret>`. |
| **AutessaDB** | Autessa's database. Its tables hold rows with typed columns, row security and optional vector search. |
| **AutessaScript** | The language of Autessa tools (`.as` files): modern JavaScript run in a sandbox on Autessa. |
| **CDK** | The Autessa Cloud Development Kit: manages all your Autessa resources as code, across as many tenants as you run. |
| **Challenge** | A firewall verdict asking the person to prove who they are before the step goes ahead. The proxy can't ask, so it blocks the call. |
| **Company admin** | A member who can create API keys and deploy keys, bind Agent Cards, and approve changed tool definitions. |
| **Developer key** | Your own key from "Get a free API key". It acts as you and reaches only what you can open. Format `<keyId>:<secret>`. |
| **Drive** | Autessa file storage you can search and read. |
| **Enforce** | The firewall policy mode in which verdicts take effect. Until a policy is set to Enforce, it only reports (`enforced: false`). |
| **Fail closed, fail open** | What the proxy does when Autessa can't be reached or fails: stop the traffic (the default) or let it through (`--fail-open`). |
| **Firewall policy** | The rules the firewall applies. A company has a default policy; named policies are chosen with `--policy`. |
| **FLAG** | A firewall action: go on, but record the step for review. |
| **Group (`--include`)** | A set of tools in the tools server: `builtin`, `tenant`, and the opt-in `agents`, `synth` and `cards`. |
| **MCP** | Model Context Protocol: the standard way AI clients connect to tools. |
| **Monitor mode** | A firewall policy that is not enforcing: verdicts say what it would do, and nothing is stopped. |
| **Phase** | The point a firewall check covers. The proxy uses `TOOL_DEFINITIONS`, `TOOL_CALL` and `TOOL_RESULT`. |
| **Safe reply** | The firewall policy's own reply to show instead of a blocked message (`safeReply`). The proxy sees no messages, so it doesn't use it. |
| **Session id** | The id of one conversation, sent signed with every firewall check so checks that span calls line up. |
| **stdio, streamable HTTP** | The two MCP transports: a child process the client starts, or an HTTP endpoint (`/mcp`). |
| **Subject id** | Your stable id for the end user, sent with every firewall check (`--subject-id`, `subjectId`). |
| **Tenant** | One company's space in Autessa, holding its tables, tools, agents, apps, keys and settings. |
| **Tool** | A unit of work an assistant can call. In Autessa: an AutessaScript program or a built-in tool type. |
| **Tool pin** | The firewall's memory of a tool definition the first time it saw it. A changed definition is flagged `DEFINITION_CHANGED` until a company admin approves it. |
| **Upstream** | The MCP server the firewall proxy wraps. |
| **Verdict log** | The proxy's JSON-lines log of every check (`--log-verdicts`). |
| **Withheld tool** | A tool the proxy hides and refuses for the session because the firewall stopped its definition (reason `TOOL_WITHHELD`). |

## Autessa open source

Every Autessa SDK and integration connects to the Autessa platform with an Autessa API key ([get a free developer key](https://builder.autessa.com/get-api-key)). Browse them all, each with its own docs site, at [autessa-inc.github.io](https://autessa-inc.github.io/).

| Repo | What it is | Install |
|---|---|---|
| [autessa-python](https://autessa-inc.github.io/autessa-python/) ([GitHub](https://github.com/Autessa-Inc/autessa-python)) | Python SDK: firewall, redaction, retrieval, messaging, phone, evals, approvals, Agent Cards, agents, synthetic data | `pip install autessa-sdk` |
| [autessa-java](https://autessa-inc.github.io/autessa-java/) ([GitHub](https://github.com/Autessa-Inc/autessa-java)) | Java SDK, with a Spring Boot starter for Spring AI | `com.autessa:autessa-sdk` (BOM `com.autessa:autessa-bom`) |
| [autessa-js](https://autessa-inc.github.io/autessa-js/) ([GitHub](https://github.com/Autessa-Inc/autessa-js)) | TypeScript and JavaScript SDK | `npm install @autessa/sdk` |
| Autessa CDK | Your Autessa tenant as code (tables, tools, agents, apps, phone numbers, permissions) in Python, TypeScript and Java | See [the Autessa CDK in every language](#the-autessa-cdk-in-every-language) |
| [autessa-cdk-sample](https://autessa-inc.github.io/autessa-cdk-sample/) ([GitHub](https://github.com/Autessa-Inc/autessa-cdk-sample)) | A complete help desk built with the CDK, as a template | `git clone https://github.com/Autessa-Inc/autessa-cdk-sample` |
| [langchain-autessa](https://autessa-inc.github.io/langchain-autessa/) ([GitHub](https://github.com/Autessa-Inc/langchain-autessa)) | LangChain and LangGraph, in Python and TypeScript | `pip install langchain-autessa`, `npm install @autessa/langchain` |
| [autessa-ai-sdk](https://autessa-inc.github.io/autessa-ai-sdk/) ([GitHub](https://github.com/Autessa-Inc/autessa-ai-sdk)) | Vercel AI SDK middleware and tools | `npm install @autessa/ai-sdk` |
| [pipecat-autessa](https://autessa-inc.github.io/pipecat-autessa/) ([GitHub](https://github.com/Autessa-Inc/pipecat-autessa)) | Pipecat voice agents | `pip install pipecat-autessa-firewall` (also `-redact`, `-phone`, `-evals`, `-cards`) |
| [livekit-plugins-autessa](https://autessa-inc.github.io/livekit-plugins-autessa/) ([GitHub](https://github.com/Autessa-Inc/livekit-plugins-autessa)) | LiveKit Agents voice agents | `pip install livekit-plugins-autessa` |
| [autessa-litellm-guardrail](https://autessa-inc.github.io/autessa-litellm-guardrail/) ([GitHub](https://github.com/Autessa-Inc/autessa-litellm-guardrail)) | Guardrail service for the LiteLLM proxy | `pip install autessa-litellm-guardrail`, or the Docker image |
| [autessa-mcp](https://autessa-inc.github.io/autessa-mcp/) ([GitHub](https://github.com/Autessa-Inc/autessa-mcp)) | An MCP server with your Autessa tools, and a firewall proxy for any MCP server | `npx -y @autessa/mcp-tools`, `npx -y @autessa/mcp-firewall` |
| [autessa-deploy-action](https://autessa-inc.github.io/autessa-deploy-action/) ([GitHub](https://github.com/Autessa-Inc/autessa-deploy-action)) | GitHub Action: CDK diff on every pull request, deploy on merge | `uses: Autessa-Inc/autessa-deploy-action@v0` |
| [autessa-eval-action](https://autessa-inc.github.io/autessa-eval-action/) ([GitHub](https://github.com/Autessa-Inc/autessa-eval-action)) | GitHub Action: attack tests and grading on every pull request | `uses: Autessa-Inc/autessa-eval-action@v0` |
| [autessa-examples](https://autessa-inc.github.io/autessa-examples/) ([GitHub](https://github.com/Autessa-Inc/autessa-examples)) | Runnable examples in Python, Java and TypeScript | `git clone https://github.com/Autessa-Inc/autessa-examples` |

### The Autessa CDK in every language

| Language | Install | Preview, then deploy |
|---|---|---|
| Python | `pip install autessa-cdk` | `autessa-cdk diff --stage dev`, then `autessa-cdk deploy --stage dev` |
| TypeScript | `npm install @autessa/cdk` | `npx autessa-cdk diff --stage dev`, then `npx autessa-cdk deploy --stage dev` |
| Java (Maven) | `com.autessa:autessa-cdk` and the plugin `com.autessa:autessa-cdk-maven-plugin` | `mvn autessa-cdk:diff -Dautessa.stage=dev`, then `mvn autessa-cdk:deploy -Dautessa.stage=dev` |
| Java (Gradle) | `id("com.autessa.cdk") version "0.1.0"` and `com.autessa:autessa-cdk` | `gradle autessaDiff -Pautessa.stage=dev`, then `gradle autessaDeploy -Pautessa.stage=dev` |

Docs per language: [Python](https://github.com/Autessa-Inc/autessa-python/tree/main/packages/autessa-cdk), [TypeScript](https://github.com/Autessa-Inc/autessa-js/tree/main/packages/cdk), [Java](https://github.com/Autessa-Inc/autessa-java/tree/main/autessa-cdk). A complete project to start from: [autessa-cdk-sample](https://github.com/Autessa-Inc/autessa-cdk-sample). In CI: [autessa-deploy-action](https://github.com/Autessa-Inc/autessa-deploy-action) for TypeScript and Java projects; for Python, run `autessa-cdk diff --stage dev`, then `autessa-cdk deploy --stage dev --yes` in your workflow (`--yes` because CI has no terminal to confirm the deploy in).

## License

Apache-2.0. See [LICENSE](LICENSE).
