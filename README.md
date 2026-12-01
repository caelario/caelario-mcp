# Caelario MCP

[![Caelario MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/caelario/caelario-mcp/badges/score.svg)](https://glama.ai/mcp/servers/caelario/caelario-mcp)

MCP server for [Caelario](https://caelario.com), social media research &
insights on Instagram, TikTok, YouTube, X and Facebook, plus the Meta and TikTok
ad libraries. Research any brand, creator, trend or market, track what changes
with schedules, and run research templates. Search and discovery, batches,
saved results and usage workflows are included.

Website: <https://caelario.com> ·
Source: <https://github.com/caelario/caelario-mcp>

Using Claude, ChatGPT or Cursor without a terminal? Add the hosted connector
`https://mcp.caelario.com/mcp` instead. You sign in and approve in the browser,
with no key and no install.

The official local server gives Codex and Claude Code typed tools for capability
discovery, immediate and durable extraction, result pagination, credit
estimates, and ready-made research templates (competitor review, creator
vetting, trends, ad research) that preview their credit cost before running.

## New to Caelario?

[Open the guided setup](https://app.caelario.com/connect). Create a free account
with Google or email, choose Codex or Claude Code, and create a connection key.
The page shows each step and helps you check the connection. New accounts start
with 300 free credits, valid for 30 days, no card needed.

The installer opens this setup page automatically when you do not already have
a key, or when the key in your terminal environment is rejected. It lets you
replace a rejected or incomplete key without restarting the command. Paste the
key only into its secure terminal prompt, never into AI chat.

## Install for Codex

```bash
npx -y caelario-mcp@latest install codex
```

## Install for Claude Code (terminal or desktop)

```bash
npx -y caelario-mcp@latest install claude
```

The installer uses the terminal CLI when available. If it is missing, it detects
Claude desktop and configures its local MCP settings directly, including support
for local Code tab sessions. You do not need to install a separate CLI.

To choose Claude desktop explicitly (also for its regular chat surface), run:

```bash
npx -y caelario-mcp@latest install claude-desktop
```

Quit Claude completely and reopen it after installation. Approve Caelario when
Claude asks, then ask it to check your connection and available credits.
Existing desktop settings and other MCP servers are preserved. If the settings
file is malformed, the installer stops without overwriting it.

The installer finds your assistant before starting setup. On Windows it also
finds the Codex desktop app when `codex` is absent from your terminal PATH. It
prompts for a Caelario workspace API key and registers the stdio server at user
scope. It does not ask for Instagram, TikTok, YouTube, X, or
Facebook credentials.

After installation, restart the client and ask:

> Use Caelario to get Nike's Instagram profile and 10 recent posts.

The package requires Node.js 20 or newer. See
<https://caelario.com/mcp-server> for security, billing, and tool details.

If a request times out, reuse the `idempotency_key` returned in the tool error
with identical arguments. This recovers the original request instead of starting
another paid extraction. The default HTTP timeout is 120 seconds; failed job
results include their error and remain marked as not ready.

The connector is released under the MIT License. Caelario's hosted API and
platform are separate proprietary services and are not included in this
package.

The npm artifact also includes official MCP Registry metadata under
`com.caelario/caelario`. npm publication must happen before the
separate Registry publication step.
