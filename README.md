# autessa-mcp

For anyone running MCP clients (Claude Code, Claude Desktop, Cursor, VS Code, your own agents): give them your Autessa tools, and stop a poisoned or hijacked MCP server from steering your model or leaking your data.

> Early release (0.x): APIs may change before 1.0. Not on npm yet: install from GitHub as shown below.

**Docs:** https://docs.autessa.com | **Get an API key:** https://builder.autessa.com/get-api-key | See your credits and limits in [Usage & limits](https://builder.autessa.com/company/usage).

Needs Node.js 20 or later. Tested with `@modelcontextprotocol/sdk` 1.32.2.

Two MCP packages from Autessa:

| Package | What it does |
|---|---|
| [`@autessa/mcp-tools`](packages/mcp-tools) | An MCP server with your Autessa tools: table and Drive search, Drive reads, SMS, email, approvals, and your company's own tools. Opt in to agent tools (`agent_start_conversation`, `agent_send_message`, ...) synthetic data tools (`synth_generate`, `synth_create_job`, ...) and Agent Cards tools (`request_purchase`, `pay_bill`, ...; the model never sees a card number) with `--include builtin,tenant,agents,synth,cards`. |
| [`@autessa/mcp-firewall`](packages/mcp-firewall) | A proxy that puts the Autessa firewall in front of any MCP server: checks tool definitions (preview), calls and results. |

Both work with any MCP client and any model.

## Quickstart

**Install.** Today, nothing is on npm yet, so build from a clone. The repos are private for now, so you need read access to them. Sign in first: `gh auth login`, then `gh auth setup-git`.

```bash
git clone https://github.com/Autessa-Inc/autessa-mcp
cd autessa-mcp
npm ci
npm run build
```

Wherever the steps below say `npx -y @autessa/mcp-tools` or `npx -y @autessa/mcp-firewall`, use
`node "$PWD/packages/mcp-tools/dist/cli.js"` or `node "$PWD/packages/mcp-firewall/dist/cli.js"` for now.
After release, the `npx` commands work as written.

**1. Get a key.** Create an API key in Autessa (Settings → API keys).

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

**Expected result:** `claude mcp list` shows both servers as connected. The tools server lists tools such as `autessadb_search`, `send_sms` and `request_approval`; the wrapped server lists its usual tools, minus any the firewall found unsafe.

See each package's README for options, Claude Desktop, Cursor and VS Code config, HTTP mode, and use from code.

**Limitations:** the firewall proxy checks tools only (definitions, calls and results). It never sees the person's messages or the model's replies, so it doesn't check them. Resources and prompts from a wrapped server are passed through unchanged. See the [firewall README](packages/mcp-firewall#readme) for what each point does and which features need more than one line.

## Developing

```bash
npm install
npm run check   # typecheck, tests, build
```

The packages declare `@autessa/core`, `@autessa/cards`, `@autessa/firewall`, `@autessa/agents` and `@autessa/synth` as `^0.1.0` ranges. Until those are on npm, `package-lock.json` resolves them to the packed builds in `vendor/*.tgz`, so `npm install` and `npm ci` work offline. After changing them in a sibling `autessa-js` checkout, run the local pack step: `npm run vendor` (or `npm run vendor -- <path-to-autessa-js>`). It builds and packs them into `vendor/` and re-pins the lockfile; `package.json` keeps the ranges. `vendor/SOURCE` records the autessa-js commit, and `npm run vendor:check` fails when `vendor/` differs from what autessa-js would pack now. When they are on npm, delete `vendor/` and run `npm install`.

## License

Apache-2.0. See [LICENSE](LICENSE).
