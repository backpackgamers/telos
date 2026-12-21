# Notes for other vendors

Only `claude-code` is built. These notes are for adding another one later. The
paths come from vendor docs read on 2026-12-14, so check them again first.

## What adding a vendor takes

1. **A row in `VENDORS`** (`src/vendors.ts`): its skills folder, its instructions file
   beside `AGENTS.md` (Codex has none of its own: give `AGENTS.md`, which is given
   once), how that file imports others, and which tools its runner can enforce.
2. **A runner** (`src/runner.ts` has the interface): starts the CLI, reads its output,
   and translates and enforces tools. It must also let the agent read one folder
   outside the workspace, `RunRequest.skillsDir`, or refuse agents with skills. Claude
   Code uses `--add-dir`, which `--restricted` still allows. An agent with `edit` can
   write there too, which is why each run gets a fresh copy. Codex and Copilot
   reportedly have something like it: not confirmed. Files the runner writes for a run,
   such as the agent's instructions, go in `RunRequest.filesDir` when it's given, and
   are left there for people to look at. A reopened session gets the same `skillsDir`,
   since Claude Code keeps the instructions a session started with (a real test
   checks it). A vendor that takes new instructions when it reopens one is fine too.
3. **Optional: its agent files,** `agents` in its `VENDORS` row: their folder, their
   extension, and `read`, which translates one into a telos agent (neutral tools, a
   model, skills and instructions) or says what in it can't be used. `findRepoAgent`
   (`src/repo-agents.ts`) looks for a name in every vendor's folder; a name in two is an
   error. `listRepoAgents` lists every one, as it would find each, for the board's picker. A vendor without `agents` simply has no agents to name. Claude Code's reader is
   `src/claude-agents.ts`: it refuses an agent with no `tools` (in Claude Code that means
   every tool), a model to `inherit`, any tool it has no name for, and fields such as
   `hooks` and `mcpServers` that telos can't enforce.
4. **Real tests** like `real/claude.test.ts`. They found a site limit the Claude CLI
   doesn't enforce, which its docs wouldn't have shown.

Skills need nothing else: `skillsSection` (in `src/runner.ts`) gives an agent's own in
full and lists the ones it's offered, in its instructions, and their files are in
`skillsDir`, for any vendor. The `skills` tool is telos's, not the CLI's: a runner
translates it to nothing, and must keep the vendor's own skill loading off.

Nothing in a goal changes. Agents in goals have neutral tools. The builder copies in a
repo's vendor agent, translated by the vendor's `read`, so the engine never runs one
from its file. Codex's agent files are TOML (`.codex/agents/*.toml`): a reader for them
would follow the same rules as Claude Code's.

## Where things are

| | Claude Code | Codex | Copilot CLI |
|---|---|---|---|
| Agents (read when a goal is built) | `.claude/agents/*.md` | `.codex/agents/*.toml` | Not confirmed |
| Skills | `.claude/skills/` | `.agents/skills/` | `.github/skills/`, `.claude/skills/` or `.agents/skills/` |

Every vendor's skill is a folder; Claude Code and Codex document a `SKILL.md` in it.
Telos also looks in `.agents/skills` (`SHARED_SKILLS_DIR`) for every runner, since
several vendors share it. Copilot, Cursor and Gemini CLI reportedly read it too, from
blog posts on 2026-12-19: not confirmed.

## Web tools

Telos has `search` (search the web) and `fetch` (read pages, optionally only on listed
sites), because two of the three vendors split them that way. From search summaries on
2026-12-17, not yet checked against the vendors' docs:

| | `search` | `fetch` | Limit to sites |
|---|---|---|---|
| Claude Code | `WebSearch` | `WebFetch` | Fetching only (`WebFetch(domain:…)`) |
| Copilot CLI | `web_search` | `web_fetch` | Fetching (`--allow-url`, which also covers `curl` and `wget`) |
| Codex | `web_search` | The same tool (`open_page`, `find_in_page`) | `tools.web_search.allowed_domains`, presumably for both |

- **Codex** can't give `search` without `fetch`: its runner must refuse that. With
  `fetch: [sites]`, `allowed_domains` would limit searching to those sites too. That's
  tighter than asked, never looser.
- **Codex's search** is `cached` (an OpenAI index) by default, or `live` (`--search`).
  Decide which `search` means, and whether `cached` can open pages at all.
- **Copilot** before v1.0.100 reportedly ignored `- web` in an agent file in headless
  runs. Name `web_search` and `web_fetch` instead.

## Plugins

- **Copilot** reads Claude's manifest (`.claude-plugin/plugin.json`), as one of
  several places it looks. Its plugin agents must be named `*.agent.md`, where
  Claude reads any `.md`. A `helper.agent.md` may therefore suit both: not tested.
- **Copilot** documents installing a local plugin (`copilot plugin install ./x`).
  No flag for loading one for a single session was found.
- **Codex** has plugins with skills, hooks and MCP servers, with a manifest at
  `.codex-plugin/plugin.json` that points to its skills. Its docs don't mention
  agents in them. Some OpenAI pages call that layout "compatibility", beside the
  "portable" Agent Plugins one below.

### Agent Plugins, the shared format

From news and blog posts on 2026-12-19, not yet checked against the spec
(`agentplugins/agent-plugins-spec`):

- **Agent Plugins 1.0.0** (around August 2026) is backed by OpenAI, Microsoft,
  AWS, Cursor and Vercel. Codex, Copilot, VS Code (in preview), Cursor and Kiro
  are said to load it. **Claude Code doesn't.**
- **A plugin is** a folder with `plugin.json` at its root, an optional `skills/`
  of Agent Skills, and an optional `mcp.json`.
- **It has no agents**, nor commands or hooks. Installing and permissions are left
  to each client.
- **Agent Skills** (`SKILL.md`) is the one part every vendor reads, Claude Code
  included.

For telos: skills from a plugin could come from either format, since their text
goes in the agent's instructions for any vendor. Reading Agent Plugins folders
needs only `plugin.ts` to find them. A plugin's agents aren't used, in either format.

## Mixing vendors in one goal

Each agent has its own `runner`, so a Claude Code agent can build while a Codex agent
reviews. Two things to handle when the second runner is added:

- **Repo instructions and skills are telos's to give, not the CLI's.** Checked on
  2026-12-20 with real runs: under the Claude runner's flags, Claude Code loads no
  `CLAUDE.md` or `AGENTS.md`, at the repo or user level, and lists no skills.
  `--restricted` leaves out `CLAUDE.md` as well as settings, and the runner never
  enables the `Skill` tool: an agent's skills are listed in its instructions by telos.
  So telos gives them itself: every agent gets `AGENTS.md` and its vendor's
  `instructionsFile`, and, with the `skills` tool, the repo's skills. Codex loads
  `AGENTS.md` by itself: its runner must stop that, or its agents would get it twice.
- **Check every runner can start before the first step.** `runGoal` checks only that
  each agent's runner is registered. A missing or signed-out CLI would otherwise fail
  at the review, after the build has spent its tokens.

## MCP

Telos needs no MCP server of its own. GroundCTRL asks a person (`ask_human`) and
takes a verdict (`submit_verdict`) over MCP, so each CLI's MCP timeouts had to be
tuned for long waits. Telos uses each vendor's structured output instead: a run ends
with a `question`, or a reviewer's `{ passed, findings, question }`, and a board
answers through `runGoal`'s `answer` and `approve`. A runner therefore needs:

- **Answers in a JSON schema** (`RunRequest.answerSchema`). Claude Code has
  `--json-schema`. Codex and Copilot: not confirmed.
- **No MCP servers.** The Claude runner passes `--strict-mcp-config`, so the user's
  servers, a repo's `.mcp.json` and claude.ai connectors never load. Codex loads
  `mcp_servers` from its config, and Copilot reportedly has GitHub's server built in.
  Each runner must keep them out, or an agent gets tools its goal never granted.
  Not confirmed how.

Servers that goals choose, such as a browser, aren't supported yet. When they are,
every runner must limit an agent to the tools it was given on each server, or refuse.

## Open questions

- **Codex tools:** it uses sandbox modes, not a list of tools. Can it enforce a
  scoped `shell`, such as `pnpm *` only? Test the real CLI. If not, the runner must
  refuse those agents.
- **Codex limits:** GroundCTRL's notes (Codex 0.172.0) say it reports tokens but
  not cost. That's why guardrails count tokens.
