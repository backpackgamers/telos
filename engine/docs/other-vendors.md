# Notes for other vendors

`claude-code` and `copilot` are built. These notes are for adding another one later, and
for changing those. The other vendors' paths come from docs read on 2026-12-14, so check
them again first.

## What adding a vendor takes

Its code goes in a folder of its own, as in `src/claude/` and `src/copilot/`. Only
`vendors.ts`, `setup.ts` and `index.ts` import from one, besides tests.

1. **A row in `VENDORS`** (`src/vendors.ts`): its skills folder, its instructions file
   beside `AGENTS.md` (Codex has none of its own: give `AGENTS.md`, which is given
   once), how that file imports others, and which tools its runner can enforce.
2. **A runner** (`src/runner.ts` has the interface): starts the CLI, reads its output,
   and translates and enforces tools. It must also let the agent read one folder
   outside the workspace, `RunRequest.skillsDir`, or refuse agents with skills. Claude
   Code uses `--add-dir`, which `--restricted` still allows. An agent with `write` can
   write there too, which is why each run gets a fresh copy. Codex and Copilot
   reportedly have something like it: not confirmed. Files the runner writes for a run,
   such as the agent's instructions, go in `RunRequest.filesDir` when it's given, and
   are left there for people to look at. It also sends the instructions as an
   `instructions` event when a session starts, not when one is reopened, so a caller can
   keep what an agent was told without its folder. Its `tool` events say what the tool is
   used on, as `detail`, since only the vendor's runner knows which input that is
   (`src/tool-detail.ts` helps). A reopened session gets the same `skillsDir`,
   since Claude Code keeps the instructions a session started with (a real test
   checks it). A vendor that takes new instructions when it reopens one is fine too.
3. **Optional: its agent files,** `agents` in its `VENDORS` row: their folder, their
   extensions, and `read`, which translates one into a telos agent (neutral tools, a
   model, skills and instructions) or says what in it can't be used. `listRepoAgents`
   (`src/repo-agents.ts`) lists every vendor's, for the builder; a name in two is an error. A vendor without `agents` simply has no agents to name. Claude Code's reader is
   `src/claude/agents.ts`: it refuses an agent with no `tools` (in Claude Code that means
   every tool), a model to `inherit`, any tool it has no name for, and fields such as
   `hooks` and `mcpServers` that telos can't enforce. Copilot's is `src/copilot/agents.ts`.
   Both share `src/agent-file.ts`. There's no shared folder for agents, as `.agents/skills`
   is for skills: none in agents.md's, Copilot's or Codex's skills docs (2026-12-23).
4. **Real tests** like `real/claude.test.ts`. They found a site limit the Claude CLI
   doesn't enforce, which its docs wouldn't have shown.

Skills need nothing else: `commonInstructions` (in `src/prompt-parts.ts`) has an agent's own in
full and lists the ones it's offered, and their files are in
`skillsDir`, for any vendor. The `skills` tool is telos's, not the CLI's: a runner
translates it to nothing, and must keep the vendor's own skill loading off.

Nothing in a goal changes. Agents in goals have neutral tools. The builder copies in a
repo's vendor agent, translated by the vendor's `read`, so the engine never runs one
from its file. Codex's agent files are TOML (`.codex/agents/*.toml`): a reader for them
would follow the same rules as Claude Code's.

## Where things are

| | Claude Code | Codex | Copilot CLI |
|---|---|---|---|
| Agents (read when a goal is built) | `.claude/agents/*.md` | `.codex/agents/*.toml` | `.github/agents/` (seen loaded), and `.claude/agents/` (its `copilot help config`, 1.0.129) |
| Skills | `.claude/skills/` | `.agents/skills/` | `.github/skills/`, `.claude/skills/` or `.agents/skills/` |

Every vendor's skill is a folder; Claude Code and Codex document a `SKILL.md` in it.
Telos also looks in `.agents/skills` (`SHARED_SKILLS_DIR`) for every runner, since
several vendors share it. Copilot reads it (its `copilot help skills`, 1.0.129), and
Cursor and Gemini CLI reportedly do, from blog posts on 2026-12-19: not confirmed.

## Telos's tools, by vendor

What each runner would give for each tool, from the tries below. A runner gives
exactly what's asked, never more: where it can't, it refuses. Claude Code's and
Copilot's are built; Codex's and OpenCode's are for reference. Antigravity CLI
isn't here: on Windows it couldn't enforce any of them (see "Antigravity CLI, tried").

| | Claude Code (`src/claude/runner.ts`) | Copilot CLI (`src/copilot/runner.ts`) | Codex | OpenCode |
|---|---|---|---|---|
| Always | `--restricted`, `--strict-mcp-config`, `--disable-slash-commands`, `--permission-mode=manual`, `--permission-prompts=none`, `--tools=…` (which tools exist) | A `COPILOT_HOME` of its own, `--no-custom-instructions`, `--disable-builtin-mcps`, `--no-ask-user`, `--disallow-temp-dir`, `--available-tools=…` (which tools exist) | `codex app-server`, no environment (so no shell or patches) unless a row below needs one, `agents.enabled=false`, the person's MCP servers and hooks off, `AGENTS.md` and its skills off | `OPENCODE_CONFIG_CONTENT` with `"*": "deny"` (denied tools are gone), `OPENCODE_DISABLE_PROJECT_CONFIG`, `OPENCODE_DISABLE_CLAUDE_CODE`, `OPENCODE_DISABLE_EXTERNAL_SKILLS` |
| Skills' folder | `--add-dir`, when it has skills | `--add-dir`, when it has skills | Telos's own `read` tool allows it | `external_directory`: `"<folder>/**": "allow"`, else `"deny"` |
| `scratchDir` | `--add-dir`, and the hook for `rm` and `mv` allows it | `--add-dir`, and the hook allows it | Telos's own tools allow it, and it's `"write"` in the permission profile for `apply_patch`: not tried. Full access needs nothing | `external_directory`, as for skills: not tried |
| `read` | `Read`, `Glob`, `Grep` | `view`, `grep`, `glob` (reading the workspace needs no approval) | Telos's own tools, as `dynamicTools` | `read`, `glob`, `grep`, `list` |
| `write` | `Edit`, `Write`, `NotebookEdit` | `apply_patch`, `create`, `edit`, and `--allow-tool=write` | `apply_patch`, the shell off, the workspace `"write"` in a permission profile | `edit` (its tool is `apply_patch`) |
| `shell` | `Bash` | `powershell` or `bash`, and `--allow-tool=shell` | `exec_command`, with full access, as the others have | `bash: "allow"` |
| `shell: [...]` | `Bash(git diff*)` | `powershell` or `bash`, `--allow-tool=shell(git diff)`, and a hook that checks the whole command, since the rules are looser | Telos's own tool, which checks the command with `shellProblem` and runs it | `bash: {"*": "deny", "git diff*": "allow"}` |
| `search` | `WebSearch` | `web_search`, without `--disable-builtin-mcps`: it's in the built-in GitHub server | Only with unrestricted `fetch`: `web_search="live"` | Not tried: no tool without `OPENCODE_ENABLE_EXA` |
| `fetch` | `WebFetch` | `web_fetch`, and `--allow-all-urls` | Telos's own tool | `webfetch: "allow"` |
| `fetch: [...]` | `WebFetch(domain:hono.dev)` | `web_fetch`, and `--allow-url=hono.dev` | Telos's own tool, which checks the site, and each redirect | Refuse: `webfetch` takes no sites |
| `skills` | In the agent's instructions | In the agent's prompt | In its instructions (`developerInstructions`, tried) | In the agent's prompt |

**Deleting and renaming** is part of `write`, and takes the shell: no vendor's file tools are
sure to do it (`apply_patch` can delete, but not every Copilot model has it). A runner lets
`rm` and `mv` through once `shellProblem` (`src/file-commands.ts`) has passed them:

- **Claude Code** runs a `PreToolUse` hook that answers `allow`. Tried with 2.1.358: that runs
  a command no rule allows, even one that deletes a file outside the workspace, so the check
  is all there is. If the hook fails, its rules refuse the command.
- **Copilot** gets `--allow-tool` rules as well, and telos's hook only refuses. Tried with
  1.0.129: the rules go by case, so `shell(remove-item:*)` doesn't allow `Remove-Item`. Telos
  doesn't know where its shell is, so an agent whose `shell` lists `cd` can't delete files.
  Its own file tools are checked too (`src/copilot/file-tools.ts`), unless the agent has plain
  `shell`: alone, `apply_patch` could move a file in from outside the workspace, deleting it
  there, and change `.git`, `.mcp.json` and `.github/hooks`.

## Copilot beside Claude Code, for the CLI and the board

What the Copilot runner changes for someone using telos. Most of it stays in the runner.

The same: the goal file but for `runner` and `model`; steps, rounds, gates and
worktrees, which are telos's; questions to a person, and going on after the answer
in the same session; denied tools; turns.

Different, but only in the runner: reviews and questions come by a last line, not
`--json-schema` (a Copilot reviewer may more often give no verdict); the agent's
instructions and skills go in the prompt, not a file; sessions are always kept, and
`forget` deletes them.

Different where people see it:

1. **The token limit.** Claude Code reports tokens after each model call, and
   `runGoal` stops an agent as soon as they reach `maxTokens` (`run-goal.ts`, on each
   `tokens` event). Copilot prints them only when a run ends, but its session log has
   each call's as soon as it ends, and the runner reads that: see "How the runner reads
   usage". If it can't be read, the run fails.
   The board looks the same for both: it saves every `tokens` event, but sends new
   stats, and so moves its meter, only when a run pauses or finishes
   (`board/src/server.ts`).
2. **Cost.** Nothing: it's in the session log too. Like Claude Code's,
   it's an estimate, not the bill: plans include some credits, and some annual plans
   still bill premium requests, of which reopening a session costs one more.
   `maxCostUsd` works with both. A vendor that can't keep to it leaves out the runner's
   `limitsCost`, and goals that set it don't start. Claude Code does it itself, with
   `--max-budget-usd`: on a reopened session it counts only the new run, though the
   `total_cost_usd` it reports is from the session's start (tried 2026-12-25 with Haiku: a
   session at $0.0007, reopened with a limit of $0.0001, ran).
3. **The repo's instructions.** A Copilot agent gets `AGENTS.md` and
   `.github/copilot-instructions.md`, not `CLAUDE.md`. Instructions for both belong
   in `AGENTS.md`. (Copilot on its own reads `CLAUDE.md` too, and follows its imports:
   see "From another account's log". Its row could do the same.)
4. **The repo's skills and agents.** Copilot's skills are in `.github/skills`, with
   `.agents/skills` shared. Its agent files are read from `.github/agents`; agents from the
   library work for both.
5. **The shell.** On Windows, Copilot's is PowerShell, where Claude Code's is Git
   Bash, so instructions and skills that assume bash (`grep`, `cat`, `&&`) may not
   work. Check gates are telos's, so they don't change.
6. **Tool names in events** are the vendor's: `Read` and `Bash`, or `view` and
   `powershell`.
7. **Refusals when a goal is checked.** Copilot refuses a listed command that isn't
   one plain command starting with a program's name.
8. **Listed commands** are stricter: read-only commands that aren't listed don't run.
9. **Model names** are Copilot's (`claude-sonnet-5.5`, where Claude Code has
   `claude-sonnet-5-5`). A wrong one fails at once, with nothing used.

## Copilot CLI, tried

On Linux, a goal has run on a Raspberry Pi (2026-12-27). That what an agent may not do is
refused there hasn't been checked: `engine/real/copilot.test.ts` has only run on Windows.

Real runs of Copilot CLI 1.0.129 on Windows, 2026-12-22, on an account whose plan
offered only auto mode. The runner passes much the same, but the prompt on stdin, without `-p`:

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
  no flag keeps one from being saved, so `forget` must delete it. There's no command
  to (`copilot sessions` only lists and imports): deleting its folder takes it out of
  `copilot sessions list`, though `session-store.db` still has rows naming it.
- **Output.** `--output-format json` writes one JSON object a line: `session.start`
  (its `sessionId`), `assistant.message` (its text, and `toolRequests`),
  `tool.execution_start`, `tool.execution_complete` (`success`, and `result` or
  `error`; a denial is `success: false` with `error.code: "denied"`), `session.error`,
  and last `result` with `exitCode`. Its usage there is premium requests only, counted
  from the session's start when it's reopened.
- **Tokens.** `--usage-output-file` writes input, output, cache read and cache write
  tokens when it ends, and the cost, `totalNanoAiu`: all for the whole session when it's
  reopened. Unlike the session log it's a documented output, so it can check the log's.
- **The output is live** (tried 2026-12-22, a run with two reads and three model
  calls): each line is written as it happens, as the model streams
  (`assistant.reasoning_delta`, `assistant.message_delta`, `assistant.tool_call_delta`)
  and as tools start and finish. A runner can send `text`, `tool` and `tool_result`
  while the agent works, as Claude Code's does.
- **Tokens for each model call** are in the session's own log,
  `~/.copilot/session-state/<id>/events.jsonl`: a `session.usage_record` after each
  call, with `inputTokens` (cache reads included), `outputTokens`, `cacheReadTokens`,
  `cacheWriteTokens`, and `copilotUsage.tokenDetails` with uncached input alone. The
  three calls' uncached inputs added up to the usage file's input.
- **That log is written during the run** (tried again the same day, watching it every
  50 ms): each call's `session.usage_record` was there 0.03 to 0.17 seconds after the
  call's `model.call_finished` on stdout. So a runner can read it as it grows and send
  a `tokens` event after each call, as Claude Code's does, and stop a run at
  `maxTokens`. stdout itself never has input tokens: `model.call_finished` holds only
  the call's outcome and duration, and `assistant.message` only `outputTokens`. The
  log is Copilot's own file, not a documented output, so it may change; and a reopened
  session's log has the earlier runs' records too, so only the new ones count.
- **Cost for each model call** is in the same `session.usage_record` (read
  2026-12-23, in the logs of two runs of three calls, on two accounts), so a runner
  needs no prices of its own. `copilotUsage.totalNanoAiu` is the call's cost, and
  `tokenDetails` what it was worked out from: for each `tokenType`, `tokenCount` ×
  `costPerBatch` / `batchSize`. In both runs the three calls added up exactly to the
  total in `session.shutdown`.
  - `costUsd` is this run's `totalNanoAiu` added up, divided by 1e11: 1e9 is one AI
    credit, and GitHub's pricing page says a credit is $0.01. Its SDK docs use the 1e9
    in an example, but say to confirm it. Converted like that, all four of the
    log's rates matched GitHub's pricing page for both models, in dollars for a
    million tokens:

    | | Input | Cache read | Cache write | Output |
    |---|---|---|---|---|
    | `gpt-6-luna` | 0.10 | 0.01 | 0.125 | 0.50 |
    | `claude-sonnet-5.5` | 2.00 | 0.10 | 2.50 | 10.00 |

  - Some models cost more above a number of input tokens (`gpt-6-luna` above 272K).
    The rates are written with each call, so they should show it: not seen.
  - The record's `cost` isn't money: it's the premium request multiplier, 1.0 on
    every call.
  - A record with no total, or whose `aiCreditsStatus` isn't `complete`, is an error:
    see "How the runner reads usage".
  - Compacting a long session is charged too, in a record of its own: see "Compaction"
    under "How the runner reads usage".
  - Not confirmed, from the docs of another tool (copilot-session-usage): auto mode has
    a 30% discount, though this run, in auto mode, showed full rates.
- **Turns.** Each model call prints `model.call_finished` (and `assistant.turn_start`
  and `assistant.turn_end`), live; two runs of three calls printed three of each, and
  the usage file's `requests.count` was 3. A runner can count them for `turns`: only
  calls whose `outcome` is `success`, and only this run's, since the usage file
  counts from the session's start when it's reopened.

From another account's log, `events.jsonl` of a `-p` run of three calls with
`claude-sonnet-5.5` (1.0.126, Windows, 2026-12-14), and Copilot's own help (1.0.129):

- **A model by name works** there: `session.start` has it as `selectedModel`, and every
  call used it. So auto mode only was the first account's plan, not the CLI.
- **The same records in both versions:** `session.usage_record`, `assistant.turn_start`,
  `tool.execution_complete` and `session.shutdown` had the fields described here.
- **Only this run's records.** Each has `accounting.sequence`, 1, 2, 3, and
  `session.shutdown` has the last one in `usageAccountingWatermarks`. The numbers go on
  in a reopened session (tried 2026-12-23: 1 to 5, then 6 to 8), so a runner can keep
  the last it counted in its `session`, and count from there when it reopens it.
- **Hooks run in `-p`,** and can deny a tool call or add to what the agent is told. The
  run had hooks on the prompt, tool calls, permissions and the end, each taking 0.4 to
  1.1 seconds. They come from `~/.copilot/hooks`, `.github/hooks`, plugins, and
  settings, `.claude/settings.json` in the repo too; the repo's only in a trusted
  folder. No flag to turn them off was found, only the repo setting `disableAllHooks`.
  The runner gives each session a `COPILOT_HOME` of its own, which keeps out the person's
  and trusts no folder: see "Tried while building the runner".
- **Copilot reads `CLAUDE.md`,** `.claude/CLAUDE.md` and `.claude/rules/` as well as
  `AGENTS.md`, and follows `@AGENTS.md` in one: the text came in an
  `<imported_custom_instruction>`. It gave `AGENTS.md` twice, on its own and as the
  import, and the `@AGENTS.md` line too. The engine gives each file once, so keep
  `--no-custom-instructions`.
- **Its own system prompt stays,** and pulls against an agent's instructions: answer in
  100 words or less; don't stop to ask questions; make no markdown files for planning or
  notes unless asked; add a `Co-authored-by: Copilot` line to commits. Telos's prompts
  won all the same: see "Telos's prompts, tried on Copilot".
- **Text can be empty:** both `assistant.message`s that called tools had `content: ""`.
  Only the last had the answer.
- **Tool names** with this model: `powershell`, `view`, `create`, `edit`, `grep` and
  `glob`. An MCP server's tool is `<server>-<tool>`.
- **A shell command's exit code** is in `tool.execution_complete`, as
  `shellExecution.exitCode`.
- **The start costs the most.** The system prompt, tools and a short task were 10,000
  tokens, written to the cache by the first call: three quarters of the run's $0.038. The
  cache lasted 5 minutes with this model, 30 with `gpt-6-luna`, so a session reopened
  later, as after a slow answer to a question, probably pays for that again.
- **A limit of its own:** `--max-ai-credits`, at least 30 ($0.30), checked between calls
  and counted over the whole session. Not used for `maxCostUsd`:
  the runner stops the run itself, from each call's cost.

Telos's prompts, tried on Copilot (2026-12-23, a Pro plan, Windows): 18 runs with the
engine's own words for work and reviews, and the answer asked for as a last line of JSON
matching its schema. 12 were on 1.0.129 and 6 on 1.0.126; 15 with `claude-sonnet-5.5` and
3 with `gpt-6-luna`, each picked by name.

- **It stops to ask.** Given a task that needed a fact only a person has, 6 of 6 put the
  question in `question` and changed no files, though the system prompt says not to stop
  for questions. Reopened with the answer, the session finished the task.
- **It writes long reviews.** Of three files with 12 planted bugs, Sonnet found all 12 in
  9 of 9 runs, Luna in one of two (the other missed two). The 100-word rule comes and
  goes: no 1.0.129 session had it, and four of the six on 1.0.126 did, all reviews. Those
  were as thorough.
- **The answer could be read** in 18 of 18: valid JSON on the last line. In real work one
  couldn't (2027-01-02), probably for a fullwidth comma between its fields, so the person saw the JSON.
  The runner now reads that, and line breaks or single backslashes in the text. Not unescaped
  quotes, nor anything after the JSON: those still show as they came, and a review like that has no verdict.
- **Ask for only the JSON.** Asked to end its reply with it, Sonnet wrote a full review
  and then a shorter copy in the JSON, the only part telos passes on: about 230 to 290
  words, for $0.036 to $0.043. Told that its final reply must be only the JSON, with
  nothing before or after, and that it's all anyone sees, it put 476 to 699 words there,
  examples and fixes included, for $0.029 to $0.032.
- **Not tried:** writing a long document, a session of many turns, and other models.

Telos's prompts as they are now, in whole goals (2026-12-30, `gpt-6-luna`, beside Sonnet on Claude Code):

- **Say in full how asking works.** A loop said to show a plan and ask before changing
  anything. Told only to "stop and put it in `question`", Luna asked in 0 of 3. Told that it
  can ask partway and goes on after the answer, 2 of 3. With the reply form also saying that the
  question is all the person sees, 4 of 5, and 1 of 5 only in its second round. Sonnet always
  asked, but until then sometimes about a "plan above" that nobody could see.
- **It asked once and went on,** though the loop said to ask whenever there was more than one way.
- **It asks no more than it should** with the starter loops' lines: in 6 of 6 goals
  that needed a fact from a person, and 0 of 6 that didn't. It never committed.

From another orchestrator built on Copilot CLI (1.0.119 to 1.0.129, Windows), as
its own agent described it on 2026-12-22:

- **The prompt must be the `-p` argument:** given on stdin, the model never saw it, and
  Windows limits a command to 32,767 characters. (Only with `-p`: without it, stdin works.)
  The agent's instructions go at the start of the first prompt, which a reopened
  session keeps; `--plugin-dir` with `--agent` was dropped, since `--resume` loses it.
- **Shell lists held:** chained commands, redirects, alias tricks and unlisted
  commands such as `node -v` were denied (1.0.119).
- **Answers by a last line.** The reviewer ends with one line,
  `FDE_VERDICT: {"passed":true}` or `{"passed":false,"findings":"…"}`, and text before
  it is free. It must be the last line, valid JSON, with no other keys; anything else,
  an empty reply too, is no verdict. That gives `answerSchema` without a flag.
- **Questions by an MCP server** of its own (`--additional-mcp-config`, a long
  `timeout`), which telos chose not to need: a last line can carry a question too.
- **Skills** through `COPILOT_SKILLS_DIRS`, with the `skill` tool. Copilot's own
  skill loading then reads them, which telos's `skills` tool doesn't want.
- **Still loaded:** the person's own skills, agents and `~/.copilot` MCP servers.
  `--available-tools` keeps their tools from the model.
- **Usage** in `--usage-output-file` is counted from a session's start when it's
  reopened, and a reopened session costs a premium request more. A killed run writes
  none.

How the runner reads usage (`src/copilot/usage.ts`, built 2026-12-23). The session log is
Copilot's private file, so an update could move or change it. A runner that then saw no
records would report no tokens, and `maxTokens` would stop nothing. So it checks the
log against the two documented outputs:

1. **stdout says when to look.** After each `model.call_finished` whose `outcome` is
   `success`, expect one new `session.usage_record`, and none after an `error`. The
   log's last line may be half written: read it again once it's whole. The record can
   also be seen just before the event.
2. **No record within about 10 seconds is an error,** and stops the run: the runner can't
   enforce the limit, so it must not go on. The same if a record has no token counts.
   Records are normally there in under 0.2 seconds, but another program that locks the
   log delays them: see "How late records are". Once Copilot has exited, read the log
   one last time and don't wait.
3. **Missing or incomplete cost is an error too,** at whichever call it happens, the
   last included. `costUsd` is optional for vendors that have no cost, but Copilot has
   it, in the same record as the tokens, so without it those can't be trusted either.
   Say what was missing, and the `aiCreditsStatus`. With the person's own model provider
   it's `unavailable` on every call, with no `copilotUsage`, so this refuses those runs
   too. GitHub doesn't charge for them, and `isByok` in stdout's `model.call_final_result`
   tells them apart, if they should be allowed one day. Allow any other status only once
   it's known to be harmless.
4. **Count compactions too,** from `session.compaction_complete`: they have no
   `session.usage_record`. Count any that has `compactionTokensUsed`, failed ones too.
   One whose `success` is true must have it, and the same checks apply.
5. **The usage file has the final numbers:** its top-level `tokenDetails` and
   `totalNanoAiu`, not `modelMetrics`, whose tokens leave compactions out. For a
   reopened session, take away what the earlier runs used, kept in `session`. The
   runner uses these without comparing them: `RunResult` has nowhere to put a warning.
   The real tests do compare them.
6. **A killed run writes no usage file,** and the call it was in may never be recorded.
   Report what the log has, with `tokens.complete: false`, as Claude Code's runner does.

**A failed call gets no record** (tried 2026-12-23, 1.0.129), and the usage file doesn't
count it. stdout has `model.call_failure` and a `model.call_finished` with `outcome`
`error`, then `assistant.turn_retry` if it tries again. The records' `sequence` has no gap.

- Real calls: 9 runs whose first call got a 429 (12 were started close together), and one
  call cut off while it was answering. All were retried and finished.
- A fake model server: a 429, a 500 and a cut answer, once each, were retried. A 500 or a
  cut every time was retried 5 times, then `session.error` and exit code 1. A 400 wasn't
  retried.
- **A cut call's tokens are lost.** The retry read 104 more tokens from the cache than
  the call before had put there, so the cut call had been processed, but nothing says
  what it used. Whether it's charged isn't known. So a run with failed calls can count
  a little low, and the usage file can't show it.

**Compaction** (tried 2026-12-23, 1.0.129, Sonnet 5.5: one started by the threshold, one
by `-p "/compact"` on a reopened session, one cancelled):

- **Its tokens and cost are in `session.compaction_complete`,** in
  `data.compactionTokensUsed`: `inputTokens`, `outputTokens`, `cacheReadTokens`,
  `cacheWriteTokens`, `aiCreditsStatus` and `copilotUsage`, as in a usage record. It's on
  stdout too, live. It has no `accounting.sequence`, and the records' numbers go on as if
  it weren't there, so a runner that reopens a session can't skip old ones by number: it
  can take them from stdout, or count from where the log ended before.
- **Nothing else shows it.** There's no `model.call_finished`, so one record for each
  successful call still holds, and it isn't in the usage file's `requests.count`.
- **The records and compactions together** came to exactly the usage file's
  `totalNanoAiu` and top-level `tokenDetails`, for all four kinds of token. In
  `modelMetrics`, `totalNanoAiu` has the compaction but `usage` doesn't.
- **The two cost** $0.013 and $0.015, to summarize about 17,000 and 38,000 tokens, most
  read from the cache.
- **A cancelled one's tokens are lost.** It runs in the background, and one still going
  when the run ended was cancelled: `success` false, `outcome` `cancelled`, no
  `compactionTokensUsed`, only in the log, and not in the usage file. So that's no error.
  Whether it's charged isn't known.
- It starts at 80% of the context, and at 95% the agent waits for it. To try it in a
  small session, set `COPILOT_BACKGROUND_COMPACTION_THRESHOLD` (0.07 was 14,000 tokens) and
  `COPILOT_BUFFER_EXHAUSTION_THRESHOLD`.

- **A failed one doesn't fail the run** (tried with a fake model server). The agent
  carried on, and a later turn tried to compact again. A 500 or a cut answer was tried 6
  times each time, over 5 to 16 seconds; a 400 once. `success` is false and `outcome`
  `failed`, on stdout and in the log. No `compactionTokensUsed` if no answer came; an
  empty answer has it, so those tokens count. Only `-p "/compact"` itself ended with exit
  code 1.

**How late records are** (tried 2026-12-23, 1.0.129, with a fake model server, 16 calls a
run): from `model.call_finished` on stdout to the record being in the log, which looks to
be written about every 0.1 seconds.

| | Calls | Median | Longest |
|---|---|---|---|
| 1 run | 16 | 0.12 s | 0.15 s |
| 4 at once | 64 | 0.13 s | 0.14 s |
| 10 at once | 160 | 0.12 s | 0.15 s |
| Log on a network share of the same computer, 1 and 4 runs | 80 | 0.14 to 0.15 s | 0.16 s |
| Disk kept busy by other writes, 1 and 4 runs | 80 | 0.12 to 0.15 s | 0.15 s |

None was missing. **Another program locking the log is what delays them,** as a sync or
virus scanner might:

- Locked for 2 seconds, records came up to 3.2 seconds late, but all of them, in order.
  Copilot kept working, and printed a `session.error` with `errorType` `persistence`. So
  that one isn't a failed run, but it's the reason to give if no record comes.
- Locked until after the end, no record was written, and the exit code was 1 though the
  agent had finished. The usage file still had every call.

Not tried: a server on a real network, and a folder that OneDrive or the like syncs.

Its status (`src/copilot/status.ts`, tried 2026-12-23, 1.0.129): there's no command for it, so
telos asks as Copilot's SDK does, with JSON-RPC to `copilot --headless --stdio`, flags its help
doesn't list. `auth.getStatus` has the login and where it's from, `account.getCurrentAuth` the
plan by GitHub's own name (`individual` is Pro, unless `access_type_sku` says free or student), and `models.list` the models. It takes about a second, and works in a private
`COPILOT_HOME`, so it says whether agents can sign in. The list depends on the plan: Pro had no
Claude Opus. `--model` takes only those ids, exactly: not `GPT-6-Luna` for `gpt-6-luna`. A
`COPILOT_GITHUB_TOKEN` that isn't real was passed over for `gh`'s login.

Agent files, tried with a fake model (2026-12-23, 1.0.129): `read` gave `view`; `search`, or
`Grep`, gave `grep` and `glob`; `edit` or `Write` gave `create` and `edit`; `shell` or
`execute` gave PowerShell. `shell(git diff)` gave nothing: there are no rules in agent files.
Every agent also had `skill` and `sql`, even with `tools: []`. No `tools`, or `*`, gave
everything. A name it doesn't know is skipped. `web` gave nothing offline; the docs say it's
fetching and web search. An agent's `skills` weren't in its first prompt.

Tried while building the runner (2026-12-23, 1.0.129, Windows), most with a fake model
server making each tool call, and again with GPT-6 Luna in `real/copilot.test.ts`:

- **The prompt on stdin works without `-p`:** 150,000 characters arrived whole. With
  `-p` too, stdin is ignored.
- **An empty `COPILOT_HOME` still signs in** on this computer, whose login isn't in
  `~/.copilot`. Not tried: an account whose `config.json` names it. The runner copies
  `loggedInUsers` and `lastLoggedInUser`, names known from memory, not from the docs.
- **The repo can't widen an agent.** In a folder that isn't trusted, Copilot skipped
  `.github/hooks`, hooks in `.claude/settings.json` and `.github/copilot/settings.json`,
  and the servers in `.mcp.json`, and warned about it. `COPILOT_ALLOW_ALL=true` would trust
  it, so the runner takes it out.
- **`shell(…)` rules are looser than a list:** `shell(pnpm test)` ran `pnpm test --version`.
  `shell(node check.mjs)` matched nothing: only `shell(node)` did, for any script.
  `shell(git)` doesn't cover `git push`.
- **A `preToolUse` hook is exact.** It gets the tool's name and arguments, and can deny with
  a reason the agent sees. One that fails denies too; one that times out lets the command run
  (its help says so), so the runner's time limit is a day. It adds 0.3 to 1 second.
- **`write`** also lets an allowed shell command send its output to a file, in the workspace.
- **Links out of the workspace** were denied, for reading and writing.
- **Plain `shell` is still kept to its folders** (tried 2026-12-28): `git clone <url> ../x`, `cd ..; …`
  and the temp folder were denied with "Permission denied because no interactive user response was
  available". A clone into the workspace ran, with no `--allow-url`. So telos gives
  agents the `scratchDir` with `--add-dir`. `--allow-all-paths` would lift the limit: not used.
- **What's in an `--add-dir` folder** (tried 2026-12-28): plain Copilot takes up its skills and
  subagents, from `.github` and `.claude`. Plain Claude Code 2.1.358 does too, from `.claude`. With telos's
  flags, neither did, nor its hooks, MCP servers, settings or instructions. It matters since agents
  share the `scratchDir`: `real/` checks the skills and subagents, for both.
- **`--allow-url=example.com`** is only `https`, and not `www.example.com`. A redirect off
  the list was denied.
- **A command that fails** is a tool that worked: its exit code is in `shellExecution`.
- **Secrets in the environment are masked** in stdout, wherever their text appears. A test key
  of `x` turned every x into asterisks.
- **Its own instructions file,** `.github/copilot-instructions.md`, follows `@path`, from the
  file's folder, as `CLAUDE.md` does.

What a runner must refuse or work around:

- **A scoped `shell` runs read-only commands too,** without the hook. Commands Copilot thinks only
  read, such as `Get-Content` and `Get-ChildItem`, ran with only `shell(git:*)`
  allowed, and with `--deny-tool=read`. Only within the readable folders. Claude Code
  does the same (`real/claude.test.ts`, "says which unlisted commands still run").
- **`search`** is `web_search`, in the built-in GitHub server (tried 2026-12-23, a Pro plan). With
  `--disable-builtin-mcps` it's gone ("Unknown tool name in the tool allowlist"), which these
  notes once took to mean that Copilot had none. `--available-tools=web_search` hides the
  server's other tools. It needs no `--allow-tool`. An organization can turn the server off.
- **`answerSchema`.** No flag for one. `--decision boolean|choice` answers once,
  without tools: not a review. A last line does it, as above.
- **Tool names depend on the model.** Its shell is `powershell` on Windows (and
  presumably `bash` elsewhere). With `mai-code-2-flash`, editing is `apply_patch` and
  searching `rg`; with another model they were `create`, `edit` and `grep`. Give
  them all.
- **Models.** On a plan with only auto mode, `--model` refused every name tried, `mai-code-2-flash` too, which auto
  chose: the log said none could be picked. Only `auto`, which telos can't name as an
  agent's model, worked. On a Pro plan, and on another account, names worked.
- **A model it can't use** fails at once: `session.error` "Model … is not available",
  exit code 1, and nothing used.

## Codex by its app-server: a full runner looks possible

Tried 2026-12-27 on Windows, 0.172.0, and most of it again on 0.180.0. Nothing is built. This
replaces what "Codex CLI, tried" below says a runner must refuse: that was `codex exec`.
`codex app-server` is JSON-RPC, a line each, over stdin and stdout, as Codex's own apps use.
Most tries had a fake model server making the tool calls; four had GPT-6 Luna.

- **Telos can give an agent its own tools.** `dynamicTools` on `thread/start` (it needs
  `capabilities.experimentalApi`) are run by the client: Codex sends `item/tool/call`, and
  telos answers. So telos enforces them itself. Luna listed and read files with two such tools,
  and answered in the schema.
- **`environments: []` takes Codex's own away.** `exec_command` and `apply_patch` are still
  named to the model, but every call fails: "No usable execution environment". A reopened
  session needs it too, on `turn/start`: `thread/resume` doesn't take it.
- **`apply_patch` without a shell,** beside telos's tools: with `shell_tool` and
  `unified_exec` off and a profile, it wrote in the workspace, not outside or in `.git`. Not
  tried: moving a file in from outside, which Copilot's allows.
- **The shell.** The profile's sandbox held for reading and writing outside and for the network,
  but `pnpm` and the person's git settings can't be reached in it. With `danger-full-access`
  `node` and `pnpm` ran. That's what plain `shell` means for the other vendors.
- **Not its hooks.** Its docs say a `PreToolUse` hook that fails, times out or answers badly lets
  the tool run. The `untrusted` approval policy, which asked before commands, has been retired.
- **Code mode's JavaScript** has no `fetch`, `require`, `process` or `import`.
- **No subagents** with `agents.enabled=false`: `spawn_agent` is gone.
- **Tokens for each model call,** live and in the protocol: `thread/tokenUsage/updated` has
  `last` and `total`. No log to read, as Copilot needs. When a session is reopened, the old
  total comes once more first: count from it.
- **No cost, but prices are published,** so telos can work it out from each call's tokens. It needs
  a table of prices by model, to keep up to date, and must refuse `maxCostUsd` for a model
  that isn't in it. OpenAI's API prices match its credits at $0.04 each (its pricing pages,
  2026-12-27). With an API key, a call above 272K input tokens costs more; by a plan, reportedly not. Input
  includes cache reads. Whether it includes cache writes wasn't seen: they were 0.
- **Answers in a schema** (`outputSchema` on `turn/start`), **instructions**
  (`developerInstructions`, given once, also when reopened), **stopping** (`turn/interrupt`,
  no more model calls) and **deleting** (`thread/delete`) all worked. A session that's gone is
  an error, "no rollout found", before any model call. `ephemeral` saves nothing.
- **Status without a model call,** in 1.5 seconds: `account/read` has the login and plan,
  `model/list` the models.
- **The person's own config is loaded,** as there's no `--ignore-user-config`: an MCP server in it
  started. `-c mcp_servers.<name>.enabled=false` stopped it, and `config/read` lists them. Use
  their `CODEX_HOME`, not a copy: a copied login may be renewed in one place and end in the other.
  Not tried: that `--disable hooks` stops a real hook, and a trusted repo's `.codex/config.toml`.

What's left to refuse: **`search` without unrestricted `fetch`.** Its web tool opened
example.org in `cached`, `indexed` and `live` mode alike.

The risk is that `dynamicTools` and `environments` are marked experimental. The runner should stop
a run in which a tool ran that the agent doesn't have, as Copilot's does. 0.180.0 had one new
tool, `request_user_input`: refuse its requests. Not tried: Linux, compaction's tokens, a
long session, and how well models work with telos's tools on real tasks.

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

What a runner on `codex exec` must refuse or work around (the app-server settles most of it, see above):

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

## OpenCode, tried

Real runs of OpenCode 1.19.6 on Windows, 2026-12-22, signed in with a ChatGPT
subscription (`opencode providers login -p openai`; its browser login didn't open a
browser, and the headless one hung after succeeding, though it had saved the login).
A runner could look like this:

```
OPENCODE_CONFIG_CONTENT='{"small_model":"<model>","permission":{"*":"deny",…}}'
OPENCODE_DISABLE_PROJECT_CONFIG=1 OPENCODE_DISABLE_CLAUDE_CODE=1
OPENCODE_DISABLE_EXTERNAL_SKILLS=1 OPENCODE_DISABLE_AUTOUPDATE=1
opencode run --format json -m <provider/model> [-s <session>] <prompt>
```

What held:

- **Tools.** With `"*": "deny"`, a tool not allowed isn't there at all: the agent
  had only what was allowed (`bash`, `glob`, `grep`, `read`; `apply_patch` with
  `edit`; `webfetch`). Permissions: `read`, `glob`, `grep`, `list`, `edit`, `bash`,
  `webfetch`, `external_directory` and others, each `allow`, `ask` or `deny`.
- **Shell lists.** `bash: {"*": "deny", "git *": "allow"}`: `git --version` ran;
  `node --version`, a chained `git --version; Get-Content …`, `ls`, and writing by
  `python -c` were denied. Stricter than Claude Code and Copilot, which run read-only
  commands off the list.
- **Files.** Reading and writing outside the workspace were denied
  (`external_directory`); `"<folder>/**": "allow"` there let it read the skills
  folder.
- **Headless "ask"** is rejected ("permission requested: … auto-rejecting"). `--auto`
  would approve it instead: never pass it.
- **Denials** come back to the agent, which goes on. In the output, a denied call
  is a `tool_use` whose `state.status` is `error`.
- **Instructions.** With the switches above, the agent got neither `AGENTS.md` nor
  `CLAUDE.md`; without them it followed `AGENTS.md`. Which switch does it: not tried.
- **Sessions.** `-s <id>` reopened one, which remembered it. `opencode session
  delete <id>` deletes one.
- **Output.** `--format json` writes one JSON object a line: `step_start`, `text`
  (`part.text`), `tool_use` (`part.tool`, `part.state` with `status`, `input`,
  `output` or `error`), `step_finish` (`part.tokens`: `input`, `output`, `reasoning`,
  `cache.read`, `cache.write`; and `cost`, 0 on a subscription), and `error`.

What a runner must refuse or work around:

- **`fetch: [...]`.** `webfetch` takes only `allow`, `ask` or `deny`: a list of sites
  is refused as invalid config.
- **`answerSchema`.** No flag for one: a last line, as for Copilot.
- **`search`.** No search tool appeared; it seems to need `OPENCODE_ENABLE_EXA`. Not
  tried.
- **Errors are vague in JSON:** a model the account can't use gave only "Unexpected
  server error"; `--print-logs` showed why. With a ChatGPT login, `gpt-5.4-mini`
  isn't allowed, and the session-title model (`small_model`) must be one that is.
- **`OPENCODE_DISABLE_DEFAULT_PLUGINS`** turns off the plugin that gives the
  ChatGPT login: then no OpenAI model is found.
- **The person's own config** (`~/.config/opencode`) was not kept out; perhaps
  `OPENCODE_CONFIG_DIR`. Not tried. Nor was a GitHub Copilot login.

## Antigravity CLI, tried

Google's `agy` (not the older Gemini CLI). Real runs of 1.6.2 on Windows,
2026-12-22, headless (`agy -p … --output-format stream-json`), with permissions
given for one run by `--settings '{…}'`, which wasn't saved.

What held:

- **Answers in a JSON schema:** `--json-schema` (a string or a file), returned as
  `structured_output` in the last line, `result`. The model took a turn more for it.
- **Output:** `init` (`conversation_id`, `model`, every tool in `tools`,
  `permission_mode`), then `step_update`s (`step_type` `agent_response` with
  `text_delta`, or `tool` with `tool_info.parameters`, `output` or `error`), then
  `result` with `status`, `response`, `usage` (input, output, thinking and cache read
  tokens), `num_turns` and `denied_actions`.
- **Explicit deny rules:** `deny: ["write_file(*)"]` stopped writing in the workspace.
- **Models by name:** `agy models` lists them; `--model` took one.

What failed, so a runner can't be built on it yet:

- **The default (`toolPermission: "request-review"`, as `init` reported) approves in
  headless runs what would ask.** With only `command(git)` allowed, `node --version`
  ran, and files outside the workspace were read by `read_file` and by the shell.
  Perhaps because `agentMode` defaults to `auto`; setting it to `"default"` was
  refused ("unrecognized value"), and `--mode` takes only `accept-edits`, `auto` or
  `plan`. Not tried: those.
- **`toolPermission: "strict"` denies what would ask, but also every allowed
  command,** with and without `--sandbox`: `command(git)`, `command(regex:git( .*)?)`
  and `command(git --version)` all failed for `git --version`. The docs say commands
  in PowerShell must match the whole line; even that didn't. Known on Windows: issue
  565 in google-antigravity/antigravity-cli.
- **A denial ends the run,** with an empty `response` and `status: "SUCCESS"`: the
  agent can't go on without the tool, as it can with Claude Code and Copilot.
- **An allowlist is `"strict"` with allow rules:** what no rule lists asks, and
  headless denies that. (Deny beats ask beats allow, so a `deny` or `ask` rule for
  `command(*)` would block the allowed ones too.) It's the setup above, which the
  Windows bug breaks.
- **62 tools, and no way found to take any away:** a browser, image generation,
  subagents, scheduling, a plugin marketplace. Only permissions limit them.
- **`GEMINI.md` was loaded** (`AGENTS.md` wasn't). Not tried: turning it off.

Not tried, since the above settles it: reopening a conversation (`--conversation`),
the sandbox's network limit, and whether `search_web` can be turned off. Try again
on a later version, or on macOS or Linux.

## Web tools

Telos has `search` (search the web) and `fetch` (read pages, optionally only on listed
sites), because two of the three vendors split them that way. From search summaries on
2026-12-17, not yet checked against the vendors' docs:

| | `search` | `fetch` | Limit to sites |
|---|---|---|---|
| Claude Code | `WebSearch` | `WebFetch` | Fetching only (`WebFetch(domain:…)`) |
| Copilot CLI | `web_search` (in its GitHub server: see above) | `web_fetch` | Fetching (`--allow-url`, which also covers `curl` and `wget`; `web_fetch` tried) |
| Codex | `web_search` | The same tool (`open_page`) | None: `tools.web_search.allowed_domains` filters search results only (tried) |

- **Codex** can't give `search` without `fetch`: its runner must refuse that. For `fetch`
  alone, or limited to sites, telos can give a tool of its own.
- **Codex's search** is `cached` (an OpenAI index) by default, or `live` (`--search`).
  Decide which `search` means. `cached` opens pages too (tried 2026-12-27).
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
reviews. Two things to know:

- **Repo instructions and skills are telos's to give, not the CLI's.** Checked on
  2026-12-20 with real runs: under the Claude runner's flags, Claude Code loads no
  `CLAUDE.md` or `AGENTS.md`, at the repo or user level, and lists no skills.
  `--restricted` leaves out `CLAUDE.md` as well as settings, and the runner never
  enables the `Skill` tool: telos gives an agent's own skills in full in its
  instructions, and lists the ones it's offered.
  So telos gives them itself: every agent gets `AGENTS.md` and its vendor's
  `instructionsFile`, and, with the `skills` tool, the repo's skills. Codex loads
  `AGENTS.md` by itself: its runner must stop that, or its agents would get it twice.
- **Every runner is checked before the first step** (`checkStart` in `src/setup.ts`), since a
  signed-out CLI would otherwise fail at the review, after the build has spent its tokens.
  A runner's optional `status()` says whether it's installed, signed in and on a plan, and
  which models it has, without calling a model. One that can't tell says `unknown`, which
  stops nothing.
- **Claude Code's models** (`src/claude/status.ts`, tried 2026-12-23, 2.1.357) come as its SDK's
  do: an `initialize` control request on `--input-format=stream-json`, in under a second and
  without calling a model. The list isn't complete: `claude-haiku-4-5` and `claude-sonnet-4-6`
  weren't on it, and ran. So `moreModels` is set, and a name that's not on it is only a warning.

## MCP

Telos needs no MCP server of its own. GroundCTRL asks a person (`ask_human`) and
takes a verdict (`submit_verdict`) over MCP, so each CLI's MCP timeouts had to be
tuned for long waits. Telos uses each vendor's structured output instead: a run ends
with `{ reply, outcome }`, where the outcome can be `question`, and a board
answers through `runGoal`'s `answer` and `approve`. A runner therefore needs:

- **Answers in a JSON schema** (`RunRequest.answerSchema`). Claude Code has
  `--json-schema`, Codex `--output-schema`. Copilot CLI 1.0.129 has none.
- **No MCP servers.** The Claude runner passes `--strict-mcp-config`, so the user's
  servers, a repo's `.mcp.json` and claude.ai connectors never load. The Copilot
  runner passes `--disable-builtin-mcps`, unless the agent has `search`, which is in that
  server: then `--available-tools` hides the rest. Its own `COPILOT_HOME` keeps the person's
  servers out, and the repo's aren't trusted. Codex loads `mcp_servers` from its config:
  see "Codex by its app-server". Each runner must keep them out, or an agent gets tools
  its goal never granted.

Servers that goals choose, such as a browser, aren't supported yet. When they are,
every runner must limit an agent to the tools it was given on each server, or refuse.

## Open questions

- **Codex:** what wasn't tried is in "Codex by its app-server".
