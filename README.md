# Caelario MCP: social media data, research and insights for AI agents

[![Caelario MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/caelario/caelario-mcp/badges/score.svg)](https://glama.ai/mcp/servers/caelario/caelario-mcp)

Caelario is a social media data and research platform. This MCP server lets
Claude, Codex, Cursor and other AI agents collect structured data from
**Instagram, TikTok, YouTube, X (Twitter) and Facebook**, plus the **Meta and
TikTok ad libraries**, and turn it into research and insights in the same
conversation.

Use it as a social media scraper for AI agents, a brand and competitor research
tool, an influencer and creator vetting tool, a comment and sentiment analysis
source, or an ad intelligence feed. Results come back as clean JSON that the
agent can read, compare and summarize.

Website: <https://caelario.com> ·
Source: <https://github.com/caelario/caelario-mcp> ·
Claude directory: <https://claude.ai/directory/caelario>

## What you can do with it

- **Brand and competitor research:** profile stats, recent posts, reels and
  videos, engagement, posting cadence and what performs best.
- **Influencer and creator research:** find creators by hashtag, keyword or
  country, check their audience and engagement, and spot their brand deals.
- **Comments and audience insights:** pull comments and replies on any post or
  video and ask the agent what people like, complain about or ask for.
- **Trends and hashtags:** trending videos and hashtags by country, hashtag
  posts, sounds and search results.
- **Ad intelligence:** search the Meta (Facebook and Instagram) and TikTok ad
  libraries, list a brand's active ads and read ad scripts and hooks.
- **Followers and engagement data:** followers, following, likers, reposters and
  quotes for audience and lead research.
- **Transcripts:** spoken words from Instagram, TikTok, YouTube, X and Facebook
  videos, with timestamps.
- **Tracking over time:** schedule repeat pulls of an account, hashtag or search
  and compare what changed.

## Data you can collect

| Platform | Data |
|---|---|
| **Instagram** | profiles, posts, reels, comments and replies, followers, following, likers, similar accounts, hashtags, tagged posts, places, stories, highlights, user search, transcripts |
| **TikTok** | profiles, videos, comments and replies, followers, following, hashtags, sounds, playlists, search, trending videos, popular hashtags, transcripts, TikTok ad library |
| **YouTube** | channels, videos, Shorts, live streams, community posts, comments and replies, related and sponsored videos, playlists, search, trending, transcripts |
| **X (Twitter)** | profiles, posts, replies, quotes, reposters, followers, following, search, user search, transcripts |
| **Facebook** | pages, posts, reels, comments and replies, events, page analytics, user search, transcripts, Meta ad library (advertisers, a brand's ads, ad search, ad details and transcripts) |

`discover_platforms` always returns the live list with limits and credit prices.

## Ready-made research templates

Run a full research job as one plan, with the credit price shown before anything
runs: Instagram competitor snapshot, TikTok creator check, YouTube channel
review, brand ad watch, hashtag research, find creators, Instagram and YouTube
comment insights, trending in a market, brand pulse on X, creator brand deals,
who engages with a post, place research, event lineup, TikTok audience sample,
Instagram Stories and Highlights, reels vs posts, YouTube search gaps, viral hook
breakdown, ad scripts and hooks, and live promos and offers.

## Try it without a key

`discover_platforms`, `get_operation_guide`, `estimate_credits` and
`list_templates` work without an account, so you can browse platforms, prices
and templates first. Tools that collect data ask you to add a free key.

## Connect

### Claude (web, desktop, mobile): no install

Open [Caelario in Claude's connector directory](https://claude.ai/directory/caelario)
and click **Connect**. In ChatGPT, Cursor and other apps that support remote MCP
servers, add `https://mcp.caelario.com/mcp` as a custom connector. You sign in
and approve in the browser, with no key to copy.

### Codex and Claude Code: local server

```bash
npx -y caelario-mcp@latest install codex
```

```bash
npx -y caelario-mcp@latest install claude
```

The installer uses the terminal CLI when available. If it is missing, it detects
Claude desktop and configures its local MCP settings directly. To choose Claude
desktop explicitly, run `npx -y caelario-mcp@latest install claude-desktop`, then
quit and reopen Claude. Existing settings and other MCP servers are preserved.

No key yet? The installer opens the [guided setup](https://app.caelario.com/connect),
where you create a free account and a connection key. New accounts start with
300 free credits, valid for 30 days, no card needed. Paste the key only into the
installer's hidden prompt, never into AI chat.

### Other MCP apps

Create a key at <https://app.caelario.com/connect> (choose **Another app**) and
add the server to your app's config:

```json
{
  "mcpServers": {
    "caelario": {
      "command": "npx",
      "args": ["-y", "caelario-mcp@latest", "serve"],
      "env": { "CAELARIO_API_KEY": "<your key>" }
    }
  }
}
```

## Example prompts

> Use Caelario to get Nike's Instagram profile and 10 recent posts, then tell me
> which formats get the most engagement.

> Find TikTok creators posting about #skincare in the US and compare their
> engagement.

> Which ads is Gymshark running in the Meta ad library right now? Summarize the
> offers and hooks.

> Pull the comments on MrBeast's latest YouTube video and summarize what people
> are saying.

## Tools

25 tools, each with a title and read-only or write hints: platform discovery and
operation guides, credit estimates, immediate extraction (`extract_now`),
background jobs and batches for larger pulls, paginated results, schedules, and
research templates (`list_templates`, `plan_template`, `run_plan`, `get_plan`).

## Pricing

Credits are charged only for delivered results. Failed, cancelled and empty runs
are free, and every template shows its price before it runs. See
<https://caelario.com/pricing>.

## Notes

Requires Node.js 20 or newer for the local server. If a request times out, reuse
the `idempotency_key` from the tool error with identical arguments to recover
the original request instead of starting a new paid one. See
<https://caelario.com/mcp-server> for security, billing and tool details.

This connector is released under the MIT License. Caelario's hosted API and
platform are separate services and are not included in this package. The npm
package includes official MCP Registry metadata under `com.caelario/caelario`.
