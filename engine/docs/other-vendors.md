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
several vendors share it. Copilot reads it (its `copilot help skills`, 1.0.129), and
Cursor and Gemini CLI reportedly do, from blog posts on 2026-12-19: not confirmed.

## Telos's tools, by vendor

What each runner would give for each tool, from the tries below. A runner gives
exactly what's asked, never more: where it can't, it refuses. Claude Code's is
built; Copilot's is the next to build; Codex's is for reference.

| | Claude Code (`claude-runner.ts`) | Copilot CLI | Codex |
|---|---|---|---|
| Always | `--restricted`, `--strict-mcp-config`, `--disable-slash-commands`, `--permission-mode=manual`, `--permission-prompts=none`, `--tools=…` (which tools exist) | `--no-custom-instructions`, `--disable-builtin-mcps`, `--no-ask-user`, `--disallow-temp-dir`, `--available-tools=…` (which tools exist) | A permission profile with the network off, `windows.sandbox="mxc"` on Windows, `AGENTS.md` and its skills off |
| Skills' folder | `--add-dir`, when it has skills | `--add-dir`, when it has skills | In the profile, as `"read"` |
| `read` | `Read`, `Glob`, `Grep` | `view`, `grep`, `glob` (reading the workspace needs no approval) | Refuse: there's no tool for reading but the shell |
| `edit` | `Edit`, `Write`, `NotebookEdit` | `apply_patch`, `create`, `edit`, and `--allow-tool=write` | `apply_patch`, the shell off: no use without `read` |
| `shell` | `Bash` | `powershell` or `bash`, and `--allow-tool=shell` | The workspace in the profile, the network off |
| `shell: [...]` | `Bash(git diff*)` | `powershell` or `bash`, and `--allow-tool=shell(git diff)`; refuse a pattern that doesn't translate, such as one with `*` in the middle | Refuse: rules let commands out of the sandbox, not keep others in |
| `search` | `WebSearch` | `web_search`; refuse if Copilot has none (it reports an unknown tool) | Only with unrestricted `fetch`: `web_search="live"` |
| `fetch` | `WebFetch` | `web_fetch`, and perhaps `--allow-all-urls`: not tried | Only with `search`: the same tool |
| `fetch: [...]` | `WebFetch(domain:hono.dev)` | `web_fetch`, and `--allow-url=hono.dev` | Refuse: the profile's domains don't cover its web tool |
| `skills` | In the agent's instructions | In the agent's prompt | In its instructions (`developer_instructions`: not tried) |

## Copilot CLI, tried

Real runs of Copilot CLI 1.0.129 on Windows, 2026-12-22, on an account whose plan
offered only auto mode. A runner could look like this:

```
copilot -p <prompt> --output-format json --usage-output-file <file> --model <model>
  --no-custom-instructions --disable-builtin-mcps --no-ask-user --disallow-temp-dir
  --available-tools=<tools> --allow-tool=<rules> [--allow-url=<site>]
  [--add-dir <skillsDir>] [--resume=<id>]
```

What held:

- **Tools.** `--available-tools` is the only tools the model has, like Claude Code's
  `--tools`. In `-p` a call that no `--allow-tool` rule allows is denied: a shell
  command off the list, a write by the shell, a URL off `--allow-url`. `write`
  allows the file tools' writes, not the shell's.
- **Files.** Only the working folder, `--add-dir` folders and the system temp folder
  can be read, by the file tools or the shell. `--disallow-temp-dir` takes away the
  temp folder. The `--add-dir` folder was readable. Copilot also loads its
  `.github/skills` and `.github/agents` as trusted, so nothing should be put there.
- **Instructions.** `--no-custom-instructions` kept `AGENTS.md` out. The agent's own
  can't be given as a file: no flag was found. Perhaps in the prompt.
- **MCP.** `--disable-builtin-mcps` turned off GitHub's server. The other servers it
  lists were off already; whether the user's `~/.copilot/mcp-config.json` loads was
  not tried.
- **Skills.** It loads its own built-in ones and the repo's, but without the `skill`
  tool the agent saw none.
- **Sessions.** `-p --resume=<id>` reopened one, which remembered it, with new tools.
  Every session is kept in `~/.copilot/session-state/<id>` (and `session-store.db`):
  no flag keeps one from being saved, so `forget` must delete it.
- **Output.** `--output-format json` writes one JSON object a line: `session.start`
  (its `sessionId`), `assistant.message` (its text, and `toolRequests`),
  `tool.execution_start`, `tool.execution_complete` (`success`, and `result` or
  `error`; a denial is `success: false` with `error.code: "denied"`), `session.error`,
  and last `result` with `exitCode`. Its usage there is premium requests only, counted
  from the session's start when it's reopened.
- **Tokens.** `--usage-output-file` writes input, output, cache read and cache write
  tokens when it ends.

From another orchestrator built on Copilot CLI (1.0.119 to 1.0.129, Windows), as
its own agent described it on 2026-12-22:

- **The prompt must be the `-p` argument:** given on stdin, the model never saw it.
  Windows limits a command to 32,767 characters, so it refuses prompts over 30,000.
  The agent's instructions go at the start of the first prompt, which a reopened
  session keeps; `--plugin-dir` with `--agent` was dropped, since `--resume` loses it.
- **Shell lists held:** chained commands, redirects, alias tricks and unlisted
  commands such as `node -v` were denied (1.0.119).
- **Answers by a last line.** The reviewer ends with one line,
  `FDE_VERDICT: {"passed":true}` or `{"passed":false,"findings":"…"}`, and text before
  it is free. It must be the last line, valid JSON, with no other keys; anything else,
  an empty reply too, is no verdict. That gives `answerSchema` without a flag.
- **Questions by an MCP server** of its own (`--additional-mcp-config`, a long
  `timeout`), which telos chose not to need: a last line can carry `question` too.
- **Skills** through `COPILOT_SKILLS_DIRS`, with the `skill` tool. Copilot's own
  skill loading then reads them, which telos's `skills` tool doesn't want.
- **Still loaded:** the person's own skills, agents and `~/.copilot` MCP servers.
  `--available-tools` keeps their tools from the model.
- **Usage** in `--usage-output-file` is counted from a session's start when it's
  reopened, and a reopened session costs a premium request more. A killed run writes
  none.

What a runner must refuse or work around:

- **The prompt's length.** With no flag for instructions, the agent's instructions,
  the repo's and its skills go in the prompt too, under 30,000 characters on Windows.
- **A scoped `shell` runs read-only commands too.** Commands Copilot thinks only
  read, such as `Get-Content` and `Get-ChildItem`, ran with only `shell(git:*)`
  allowed, and with `--deny-tool=read`. Only within the readable folders. Claude Code
  does the same (`real/claude.test.ts`, "says which unlisted commands still run"), so
  it's no reason to refuse, but a scoped `shell` without `read` reads all the same.
- **`search`.** There is no `web_search`: "Unknown tool name in the tool allowlist".
  Perhaps the plan, perhaps the version.
- **`answerSchema`.** No flag for one. `--decision boolean|choice` answers once,
  without tools: not a review. A last line, as above, would do.
- **Tool names depend on the model.** Its shell is `powershell` on Windows (and
  presumably `bash` elsewhere). With `mai-code-2-flash`, editing is `apply_patch` and
  searching `rg`; with another model they were `create`, `edit` and `grep`. Give
  them all.
- **Models.** `--model` refused every name tried, `mai-code-2-flash` too, which auto
  chose: the log said none could be picked. Only `auto`, which telos can't name as an
  agent's model, worked. Another plan may differ.
- **A model it can't use** fails at once: `session.error` "Model … is not available",
  exit code 1, and nothing used.

## Codex CLI, tried

Real runs of Codex CLI 0.172.0 on Windows, 2026-12-22, on a paid account.
`codex debug prompt-input` shows what the model would be given, tools included,
without calling it: use it to check flags for free. A runner could look like this:

```
codex exec --json --skip-git-repo-check -m <model> --output-schema <file>
  --ignore-user-config --ignore-rules -c approval_policy="never"
  -c project_doc_max_bytes=0 -c skills.include_instructions=false
  -c windows.sandbox="mxc" -c web_search="disabled"|"live"
  -c default_permissions="telos" -c 'permissions={telos={filesystem={...},network={enabled=false}}}'
  --disable multi_agent --disable apps --disable browser_use --disable computer_use
  --disable image_generation --disable plugins --disable hooks --disable skill_search
  --disable tool_suggest --disable sleep_tool --disable goals --disable in_app_browser
  [--disable shell_tool --disable unified_exec] [--ephemeral] -
```

(`-` reads the prompt from stdin. `codex exec resume <id>` takes the same flags.)

What held:

- **Answers in a JSON schema.** `--output-schema` made the last message match it,
  reopened sessions too. The runner parses that message.
- **Files, by a permission profile.** It can be given whole with `-c`, as an inline
  table. With `":root"="deny"`, `":minimal"="read"` (what programs need to start),
  `":workspace_roots"={"."="read"}` or `"write"`, and the skills folder as `"read"`:
  outside files were denied, the workspace and skills folder could be read, and
  `apply_patch` could write only if the workspace was `"write"`. Without a profile
  the sandbox lets the agent read the whole disk.
- **Windows sandbox.** Only `windows.sandbox="mxc"` worked with that profile. The
  `elevated` mode refuses to start a process without reading `:root`. The user's
  config sets `elevated`, and `--ignore-user-config` drops it, so the runner sets one.
- **Network.** `network={enabled=false}` in the profile: the shell couldn't reach
  example.com. The web tool isn't covered by it; `web_search` is.
- **Instructions.** `project_doc_max_bytes=0` kept `AGENTS.md` out; without it,
  Codex loads it. The agent's own can go in the prompt, or perhaps
  `developer_instructions`: not tried.
- **Skills.** `skills.include_instructions=false` took the list of skills out.
- **No shell.** `--disable shell_tool --disable unified_exec` take `exec_command`
  away.
- **Web.** `web_search="disabled"` takes the web tool away. `"live"` gives one tool
  that both searches and opens pages.
- **Sessions.** `--ephemeral` keeps nothing. Without it, `codex exec resume <id>`
  reopened one, which remembered it. `codex delete --force <id>` deletes one; without
  `--force` it wants a terminal.
- **Output.** `--json` writes one JSON object a line: `thread.started` (its
  `thread_id`, the session), `item.completed` with `agent_message`,
  `command_execution` (`command`, `aggregated_output`, `exit_code`, `status`),
  `file_change` (`changes`, `status`) or `web_search`, and `turn.completed` with
  `usage`: `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`,
  `output_tokens`. A reopened session's usage is that run's, not the session's. No
  cost.

What a runner must refuse or work around:

- **`read` without `shell`.** Codex has no tool for reading files: the agent reads
  with the shell. A read-only profile with no network may be close enough: the shell
  could then change nothing. That's for us to decide.
- **A scoped `shell`.** Rules (`prefix_rule`) only let listed commands out of the
  sandbox, or forbid them; nothing makes a list the only commands allowed, and no flag
  gives a rules file for one run. From the docs, not tried.
- **`fetch` limited to sites.** `tools.web_search.allowed_domains=["example.com"]`
  filtered search results, but the agent still opened example.org.
- **Subagents.** `collaboration.spawn_agent` and its kin are there with every flag
  and model tried. Not tried: whether a subagent keeps the sandbox, and whether its
  tokens are in `usage`.
- **Denials** aren't marked as such: a command the sandbox stopped is a
  `command_execution` that failed, and a blocked patch a `file_change` that failed.
  `denied` would stay empty.
- **Code mode.** The model's tools are `exec`, which runs JavaScript in an isolate
  that calls `exec_command`, `apply_patch` and others, plus `wait` and
  `request_user_input`. Events still name the inner tools.

## Web tools

Telos has `search` (search the web) and `fetch` (read pages, optionally only on listed
sites), because two of the three vendors split them that way. From search summaries on
2026-12-17, not yet checked against the vendors' docs:

| | `search` | `fetch` | Limit to sites |
|---|---|---|---|
| Claude Code | `WebSearch` | `WebFetch` | Fetching only (`WebFetch(domain:…)`) |
| Copilot CLI | `web_search` (none in 1.0.129: see above) | `web_fetch` | Fetching (`--allow-url`, which also covers `curl` and `wget`; `web_fetch` tried) |
| Codex | `web_search` | The same tool (`open_page`) | None: `tools.web_search.allowed_domains` filters search results only (tried) |

- **Codex** can't give `search` without `fetch`, nor `fetch` limited to sites: its
  runner must refuse both.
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
  `--json-schema`, Codex `--output-schema`. Copilot CLI 1.0.129 has none.
- **No MCP servers.** The Claude runner passes `--strict-mcp-config`, so the user's
  servers, a repo's `.mcp.json` and claude.ai connectors never load. Codex loads
  `mcp_servers` from its config, and Copilot reportedly has GitHub's server built in.
  Each runner must keep them out, or an agent gets tools its goal never granted.
  Not confirmed how.

Servers that goals choose, such as a browser, aren't supported yet. When they are,
every runner must limit an agent to the tools it was given on each server, or refuse.

## Open questions

- **Codex tools:** a scoped `shell`, such as `pnpm *` only, looks impossible (see
  "Codex CLI, tried"): its runner would refuse those agents.
- **Codex MCP:** `--ignore-user-config` should drop the user's `mcp_servers`, and a
  repo's `.codex/config.toml` loads only in a trusted project. Not tried: this
  user's config has no servers.
- **Codex limits:** it reports tokens but not cost (tried, 0.172.0). That's why
  guardrails count tokens.
