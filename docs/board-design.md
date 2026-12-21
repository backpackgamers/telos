# Board design

DRAFT, 2026-12-19. The plan for a board that runs goals with the engine, and for a
library of agents, loops and skills that the board and the `telos` command share. Its
first version is mostly built, in `board/`: [What's left](#whats-left) says what isn't.

The board is a localhost app, like `d:\develop\groundctrl`: projects, goals on columns,
and a window per goal with its rounds, log, questions and changes. Groundctrl does all
of that itself, about 3,500 lines of it in running agents. The board leaves that to the
engine, and keeps only what's a board's: the UI, its database, and a little git.

## Decisions so far

- **The engine runs in the board's process, as a library.** The board doesn't run the
  `telos` command. The engine already gives a board what it needs: events as objects
  (`onEvent`), questions and approvals as callbacks that wait for a click (`answer`,
  `approve`), progress to resume from (`save`), and stopping (`signal`).
- **The board doesn't share goals with the CLI.** A goal run with `telos run` isn't on
  the board, and `telos resume` can't go on with a board goal. They share the library
  and the config, not runs.
- **The board keeps what it makes in a database:** goals, the goal file each one ran,
  its progress, events, prompts, logs and numbers, and the board's own state.
- **What you write and reuse is files, in a library:** agents and loops, in
  `~/.telos/library`, which can be a git repo of its own. Skills are the repo's or a
  plugin's, and a repo's vendor agents can be used too.
- **The engine never looks anything up outside the repo and the goal's plugins.** The
  builder reads what it's given by path, finds the repo's vendor agents by name, and
  copies them into the goal.
- **Dark only, to start,** in the Lagoon palette (`brand/design/palettes/lagoon.css`).
  Buttons that confirm, such as Save and Approve, are green. A light theme comes later,
  designed from a light page rather than by flipping the dark one.

## Where things live

```
~/.telos/
  config.yaml      default runner, and where the library is
  runs/            the CLI's active goals
  history/         the CLI's archived goals
  board.db         the board's database
  work/            the board's working folders, one per active goal
  library/         yours: can be a git repo
    agents/          kind: Agent, in Markdown (planned: YAML now)
    loops/           kind: Loop
```

| What | Where | Why |
|---|---|---|
| Agents, loops, skills | `library/` files | You write them, edit them in an editor, keep them in git, and share them |
| Projects | `board.db`, as Project YAML text | They hold this machine's repo paths, so they aren't for sharing (see Open questions) |
| Goals, from Backlog on | `board.db` | Searchable, and backed up with the rest |
| An active goal's agent runs | `work/<goal-id>/` | The engine writes the agent's files there, and the agent reads its skills from it |
| A finished goal's prompts | `board.db` | Copied in when the goal ends, then the folder is deleted |
| The work itself | The project's repo and worktrees | Code belongs in git |

## The library

The library's place is a setting in `config.yaml`, `library`, defaulting to
`~/.telos/library`. Keep it in a folder you sync, or `git init` inside it. Putting
`~/.telos` itself in git would mean excluding runs, history, the database and settings.

**It holds shared pieces of goals, and nothing else:** agents, in `agents/`, and loops,
in `loops/`. Agent files are telos's own format, in Markdown: see
[agents](#agents-teloss-own-or-the-vendors). Planned: they're YAML now, and the library
has `skills/` too.

**No skills.** Skills belong in the repo, where every agent finds them, or in a plugin, a
folder of skills that a goal lists. An agent that wants skills of its own lists them, and
the project or agents file lists the plugin:

```yaml
# a project or agents file
plugins: [~/skills/backend]   # a folder with skills/ in it
```

**Named by path, never looked up.** The CLI takes paths, as for any other file. The
board lists the library's agents and loops, and hands the builder the paths of the ones
you pick:

```sh
telos build login --project app.yaml --loop ~/.telos/library/loops/build-and-review.yaml \
  --agents agents.yaml --objective login.md
```

- **One rule:** names find things in the repo, and in the plugins a goal lists. Anything
  else is a path. A name that found a file on your machine would make the same command
  mean something else on another one, and the command wouldn't show it.
- **`~` in paths,** in the CLI and in YAML files, is your home folder. Planned: telos
  doesn't expand it yet.
- What the builder reads is copied into the goal, and listed among its sources. The
  goal stays self-contained, and the engine never knows a library exists.
- **What goes from the builder:** `isLibraryName`, finding loops and agents by name,
  adding the library as a plugin, and writing a library agent's plain skill names as
  `library:<name>`.

## Agents: telos's own, or the vendor's

DRAFT, 2026-12-20. Not built.

**An agents file says who plays each role, in one of three ways,** told apart by how
they're written:

```yaml
# an agents file
agents:
  coder: ~/.telos/library/agents/backend-engineer.md   # telos's own agent file: a path
  reviewer: code-reviewer                              # the repo's vendor agent: a name
  helper:                                              # telos's own, inline
    runner: claude-code
    model: claude-haiku-5-5
    tools: [read]
    instructions: You answer questions about the code.
```

- **A path** is a telos agent file, in the library or anywhere: neutral, so it runs on any
  runner, and shared by pointing at it.
- **A plain name** is a vendor's agent in the repo, such as `.claude/agents/code-reviewer.md`,
  which works at a terminal with Claude Code too. The builder translates it.
- **Fields** are a telos agent, inline.

A name never looks in the library, and a path never looks in the repo's vendor folders,
so there's no telling which one was meant: a file added in one place can't change what
another goal means.

**Telos agent files are Markdown,** the shape Claude Code and Copilot use: the fields in
frontmatter, and the body is its instructions, which read better as Markdown than as a
YAML block. The fields are telos's: neutral tools, and no vendor's own.

```markdown
---
runner: claude-code
model: claude-sonnet-5-5
tools: [read, edit, shell, skills]
skills: [house-style]
---
You are a careful backend engineer...
```

**There's no round trip.** The goal holds telos's form, which each runner turns into its
CLI's flags (`--model`, `--tools`, the instructions in a file), as now. No runner writes a
vendor agent file. Translating is where telos checks what an agent may do, and records
it in the goal.

**Every agent names its runner.** An inline one or an agent file has `runner:`, as it has
`model:`. A vendor's agent runs on that vendor, from where it was found: `.claude/agents`
is `claude-code`. There's no runner for a whole file, a whole goal, or by default in the
settings, so an agent picked from one place and put beside one from another never
depends on a default it didn't come with. The goal writes each agent's runner, and the
engine requires it. What goes: the goal's and agents file's `runner`, the builder's
`defaultRunner` and its `noRunner` error, the settings' default runner, and the board
saving one.

### A vendor's agent, found like a skill

| | Skills | A vendor's agent |
|---|---|---|
| Written as | a plain name | a plain name: `reviewer: code-reviewer` |
| Looked up in | the repo: `.agents/skills`, then the vendor's folder | the repo: each vendor's folder, such as `.claude/agents` |
| Which vendor | the agent's runner | the vendor whose folder it's in |
| Read from | `base` when the goal starts | `base` when the goal is built |
| Uncommitted | an error that says so | an error that says so |
| A person's own, in `~/.claude` | no | no |
| From plugins | `<plugin>:<name>` | no |

- **Built and started at different times,** they can come from different commits: the
  CLI can build a goal, and run it after `base` has moved on. The board builds a goal
  when it starts it, so there they're the same. Agents rarely change in step with
  skills, so this is said in the docs rather than pinned.
- **There's no shared agents folder,** as `.agents/skills` is for skills: Claude Code has
  `.claude/agents/*.md`, and Codex `.codex/agents/*.toml`. Each vendor's is looked in,
  and the same name in two is an error.

### Translating, behind `Vendor`

Reading a vendor's agent file is the vendor's: `Vendor` gets an optional `readAgent`. A
vendor without an agent format doesn't have one. For Claude Code:

- **Tools:** `Read`, `Glob` and `Grep` are `read`; `Read` alone is `read` too, which lets
  it search files, since reading and searching are one tool in telos. `Edit`, `Write`
  and `NotebookEdit` are `edit`; `Bash` and `Bash(<command>)` are `shell`, with the
  commands; `WebSearch` is `search`; `WebFetch` and `WebFetch(domain:<site>)` are
  `fetch`; `Skill` is `skills`.
- **No `tools`** means every tool in Claude Code. At a terminal it still asks you before
  running a command; a telos agent never asks. So it's refused: "name its tools".
- **Model:** as written, `sonnet` too, since telos passes a model to the runner as it is,
  as it does for its own agents. `inherit`, or none, is refused: there's no session to
  inherit from.
- **`skills`** are the skills it loads in full, as in telos. **The body** is its
  instructions. **`name`, `description` and `color`** aren't used: roles are given, not
  chosen.
- **Refused, saying which:** `hooks`, `mcpServers`, `permissionMode`, `disallowedTools`,
  `memory`, and any tool telos has no name for, such as `mcp__*`, `Agent`, or a harmless
  one like `TodoWrite`. They'd act outside the tools the goal gives, or can't be
  enforced. A field it doesn't know is refused too, so a new one is never quietly
  dropped.

### In two steps

1. **The engine, the builder and the CLI:** every agent names its runner, and the
   default runner goes. Agent files become Markdown. Agents files take a path, a vendor
   agent's name, or fields. Loops are named by path, and the builder stops finding the
   library's files by name, and does nothing with library skills. `~` in paths. Claude
   Code's `readAgent`, with tests from real agent files. The board changes only as much
   as it must to keep building goals: paths for the library agents and loop it picks, and
   no default runner.
2. **The board and the library page:** a role picks from the library's agents and the
   repo's vendor agents. The library page edits agents in Markdown and loops, with no
   skills, and the starter set's agents name their runner.

### Decided

1. **Tools telos has no name for** are refused, even harmless ones such as `TodoWrite`.
2. **`Read` alone** becomes `read`, with searching files.
3. **The board picks an agent for each role,** from the library's agents and the repo's
   vendor agents, mixed as you like.
4. **Telos agent files stay,** in Markdown, named by path. A plain name is only ever a
   vendor's agent in the repo.

## A repo's instructions and skills

Built on 2026-12-20, except what the board shows of it.

**Agents get none by themselves today.** Working in a repo with Claude Code at a
terminal, you get its `CLAUDE.md` and its skills, and your own from `~/.claude`. A telos
agent gets neither: the Claude runner passes `--restricted`, which leaves out
`CLAUDE.md` as well as settings, and never enables the `Skill` tool. Checked with real
runs (see [other vendors](../engine/docs/other-vendors.md)). An agent follows a repo's
house rules only if the goal names them, which is easy to forget.

**And `skills:` means something else than at the vendors.** In telos it's an allow list:
the agent sees only those skills, by description. In Claude Code an agent's `skills`
are loaded in full when it starts, and it can still use every other skill of the repo's
and the user's through the `Skill` tool; to stop that, the agent leaves `Skill` out of
its tools. Copilot's custom agents have `skills` too, "to load into the agent's
context", and find a repo's skills by themselves. People who know either would be
surprised by telos.

### The plan: work as the vendors do

Every agent works as it would in the repo at a terminal, as far as that's safe and
reproducible:

| | What an agent gets |
|---|---|
| **The repo's instructions** | Always: `AGENTS.md`, and its vendor's file (`CLAUDE.md` for Claude Code) |
| **The repo's and plugins' skills** | With the `skills` tool: each one's name and description, to open when it applies |
| **An agent's `skills:`** | Always, in full, when it starts |
| **The goal's `instructions`** | Always, in full: what the repo doesn't have |
| **Your own, in `~/.claude`** | Never, unless the goal names them |

**A `skills` tool,** beside `read`, `edit`, `shell`, `search` and `fetch`. With it, an
agent is told of the repo's skills (in `.agents/skills`, and its vendor's folder), and
every skill of the goal's plugins, and opens one when it applies. Without it, it gets no others than the ones its `skills:`
loads. As in Claude Code, where leaving out `Skill` does the same. It needs `read`,
since the agent opens a skill by reading it: the engine refuses one without the other.

**`skills:` loads them in full,** in the agent's instructions, when it starts, as Claude
Code and Copilot do. It's for what the agent always needs: each run pays for the whole
text. A skill's other files are still read when needed, so a skill with more than
`SKILL.md` needs `read`. The names find a skill as now: plain in the repo,
`<plugin>:<name>` in a plugin, and the library's through the builder.

**The repo's instructions, by themselves.** The engine reads them when it resolves the
goal, from the commit the work starts from, as it reads skills. So the same goal on the
same commit gets the same text.

- **Which files:** `AGENTS.md` for every agent, and its vendor's own beside it. That's
  what each would load at a terminal, so in a goal with agents of two vendors, each gets
  its own. The `Vendor` interface says which file is its own, beside `skillsDir`:
  nothing outside the Claude implementation writes `CLAUDE.md`.
- **The repo's root only,** for a first version. Claude Code also reads a folder's
  `CLAUDE.md` when it works in that folder.
- **Imports:** a `CLAUDE.md` that's just `@AGENTS.md` is common. How a file imports
  another is the vendor's syntax, so the `Vendor` follows it. The same text is given
  only once, however many ways it comes.
- **A way to turn them off,** for a repo whose `CLAUDE.md` is long, or written for people
  at a terminal. In the workspace, since they're the repo's, so every goal built from
  the Project gets the same, and the goal says so:

```yaml
# the Project, and so the goals built from it
workspace:
  path: ../app
  repoInstructions: false   # don't give agents the repo's AGENTS.md and CLAUDE.md. Default: true
```

**The goal's `instructions` are for what the repo doesn't have:** a team's rules kept
elsewhere, rules for working in telos, such as how to write a goal branch's commits, or
a file in the repo that isn't loaded by itself, such as `docs/conventions.md`. A file
listed and loaded anyway is given once.

```yaml
# the Project
instructions:
  - ../team/house-rules.md
  - ../app/docs/conventions.md
  - Run pnpm lint before you finish.
```

**What each run got is kept,** in its folder: the instructions in `instructions.md`, with
the skills listed there. The board shows them under "What it was told", since the goal
file no longer lists everything an agent gets.

### Where telos still differs, on purpose

- **Your own instructions and skills** stay out: they're per person, per machine and per
  vendor, and a goal run on another machine shouldn't depend on them. Name a file in
  the goal's `instructions`, or put a skill in the library.
- **Telos gives skills itself,** rather than turning on the vendor's `Skill` tool, since
  a skill can carry hooks and `allowed-tools` that would widen the agent.

### What it costs

- **Tokens:** the repo's instructions are in full in every run, as they are at a
  terminal. Skills offered cost about a line each, until one is used. Skills an agent
  lists cost their whole text in each run.
- **Existing goals change meaning:** an agent's skills are loaded in full rather than
  offered, and agents see the repo's instructions. `goals/v1alpha1` is a draft, so it
  changes outright, as `instructionFiles` did. An agent that should be offered skills,
  rather than given them, gets the `skills` tool and drops them from `skills:`.

### Still open

1. **Imports:** follow `@` in `CLAUDE.md` only, or also a vendor's other ways?
2. **Instructions in subfolders,** later: give them all, or only the folders a step names?
3. **A size limit** for the repo's instructions: warn above some size?
4. **One goal, one more skill,** without editing the agent: with the `skills` tool and the
   repo's skills offered, it may not be needed.

## A goal's life on the board

1. **Backlog.** The goal stores only its choices: title, objective, project, loop, and
   which library agent plays each role. Library edits reach it until it starts. A choice
   that's gone, such as a deleted agent, shows as an error on the card, and the goal
   can't start until it's changed. Groundctrl does the same.
2. **Start.** The board builds the goal from the project's YAML, the library files and
   the choices, then checks it with `parseGoal` and `resolveGoal`. Their errors show on
   the card. It saves the built goal file with the goal and never changes it: it's the
   record of what ran, and what resuming uses.
3. **Running.** `runGoal` with:
   - `onEvent` writes each event to the database, and pushes it to open browsers.
   - `save` writes the progress.
   - `answer` and `approve` wait for a person on the board, with the agent's session
     still open.
   - `agentRunsDir` is `work/<goal-id>/`, and `worktreesDir` the board's worktrees.
   - `signal` is what **Stop** aborts.
4. **The end.** The board copies the prompt files from the working folder into the
   database, deletes the folder, and stores the result.
5. **After a restart.** A goal that was running is Needs Input, with **Resume**. Resuming
   gives `resolveGoal` the saved goal file and its last progress. If its working folder
   is gone, the engine's safety net goes on in a new session.

## Columns follow from the goal

Only Backlog, Ready and the order of cards are stored. The rest follow from events and
the engine's result:

| Column | When |
|---|---|
| Backlog, Ready | You put it there. Moving a card to Ready starts it |
| In Progress | It's running, and nothing waits for a person |
| Needs Input | A question or an approval is waiting, or it ended `needs_input`, `limit` or `failed` |
| Complete | It ended `passed`, or you accepted the work as it is |
| Stopped | It ended `stopped`, or you ended its loop |

## The database

SQLite, through `node:sqlite`, which comes with Node, so nothing needs compiling. To be
checked first: that it has full-text search (FTS5).

A first sketch:

| Table | Holds |
|---|---|
| `projects` | Name, the Project YAML text |
| `goals` | Title, objective, project, loop, the agent for each role, column and position, branch, the built goal file, result, tokens, cost, dates |
| `progress` | The last `GoalState` of each goal that can be resumed |
| `events` | Each goal's events, in order, as JSON |
| `prompts` | Each agent run's `prompt.md`, `prompt-2.md` and `instructions.md` |
| `goals_search` | Full-text search over titles, objectives and results, backlog goals included |
| `settings` | The board's own, such as how long to keep detail |

- **Keep the schema small,** with JSON for what's only shown, such as events. Schema
  changes need migrations, and fewer columns means fewer of them.
- **Keep detail for a while, summaries forever.** Events and prompts are most of the
  size: maybe 100 to 500 KB a goal. A setting such as "keep detail for 90 days" drops
  them from older goals, and can be "forever". What search uses stays. So does the
  goal's final diff, since once its branch is merged or deleted, it's the only record
  of what changed.
- **Back up** with SQLite's `VACUUM INTO`, which writes one consistent file while the
  board runs. Copying `board.db` while it runs can miss what's still in its `-wal`
  file. The library is backed up by git.

## What changes outside the board

Done, except where it says maybe:

- **builder**
  - Takes parts as text, not only paths, so the board can build from its database. The
    CLI keeps passing paths.
  - Finds library agents and loops by plain name. Planned: paths only, and the repo's
    vendor agents by name.
  - Adds the library to a goal's `plugins` when its skills are used, and writes a library
    agent's plain skill names as `library:<name>`. Planned to go: the library has no
    skills.
  - Reads and saves the user's settings (`config.ts`, from the CLI), so the board reads
    the same ones.
- **cli**
  - Reads `library` from `config.yaml`, and passes it to the builder.
  - Maybe: `--agents` optional again, with roles looked for in the library.
- **engine:** exports `loadPlugin`, so the builder names the library as the engine does.
  Nothing else for a first version. Maybe later:
  - "Pause after this step", which groundctrl has. Today the engine can only stop.

## From groundctrl

**The engine already does it:** loops of work and gates, rounds, checks, reviews,
approvals, questions (with structured output, not an MCP server), resuming after a
restart, worktrees and branches, limits, token and cost numbers, skills, and each
agent run's prompt and instructions.

**The board does it:**
- The columns, cards, and the goal window with its rounds grid, built from events
  with `summarize`.
- A step's result, live log, findings, and changes with their diffs.
- Merge and delete a branch, and a follow-up goal on the same branch. The engine
  already goes on from an existing branch.
- Later: pasting a plan to make goals, archiving finished cards, `telos board` to open
  it, and the tunnel with Cloudflare Access.

**Left out on purpose:**
- The MCP server, the skill hook, and per-tool approvals. Telos replaced each one, or
  dropped it.
- Talk steps. Telos makes things, and talking turn by turn is closer to operating one.
  Bring them back only if they're missed.
- A cost budget per loop. Limits count tokens, since not every vendor reports cost.
  The board shows cost, and raising `maxTokens` and resuming is **Continue**.

## Open questions

1. **Projects: database or files?** The database for now, since they hold this
   machine's paths. If you want them in the library too, the paths would need to be
   per machine.
2. **What's in the first version?** Proposed: projects, the library, a goal with an
   agent for each role, the columns, and the goal window with its log, questions,
   approvals and changes, plus merge. Then plans, follow-ups, archiving, search and the
   tunnel.
3. ~~`--agents` optional again~~ No: the library isn't looked up by name.
4. ~~A library agent's plain skill name~~ Built: it's the library's when the library
   has that skill, and otherwise the repo's. Planned to go, with the library's skills.
5. ~~The library's folder name is its skills' prefix~~ Built that way. Planned to go,
   with the library's skills.
6. ~~Where the board's code goes~~ In `board/`, beside `cli/`.

## What's left

Built, as of 2026-12-20: projects, the library (agents and loops as YAML, skills
listed, the starter set), goals built from them when they start, the columns, and the
goal window with its limits, rounds grid, live log, questions and approvals. The page
is React, in `board/web/`.

**Finishing a goal**, next:
1. **Merge** a passed goal's branch into its base, with the branch's changes and diffs.
   Delete the branch. A follow-up goal on the same branch.
2. **Raise a limit and resume:** `maxTokens`, `maxRounds` or `maxMinutes`, for that
   goal only.
3. **Accept the work as it is,** which moves it to Complete.
4. **When a goal ends,** copy each agent run's prompt files into the database, and
   delete `work/<goal id>/`. Until then those folders pile up, and "What it was told"
   has only the first prompt.

**Seeing more:**
5. The changes and diffs of each round. The approval shows only file names.
6. Tokens on each part of a round, and on the cards.
7. The goal file a goal would get, before it starts.

**Pages in the mockups that aren't built:**
8. Waiting: every question and approval, across projects.
9. Search, with FTS5, over titles, objectives and results.
10. Settings: the default runner, the library's folder, how long to keep detail,
    backups with `VACUUM INTO`.
11. Forms for agents, loops and projects, beside their YAML.

**Keeping things tidy:**
12. Keep detail for a while: drop old goals' events and prompts, but keep their
    summaries and final diffs.
13. Finished cards leave the board after a few days, and Search finds them.
14. `telos board`, which starts the board and opens it.

**Agents: telos's own, or the vendor's,** and a library of only agents and loops, named
by path: the plan is [above](#agents-teloss-own-or-the-vendors), in two steps.

**A repo's instructions and skills,** for every agent, and `skills:` loaded in full as
the vendors do: the plan is [above](#a-repos-instructions-and-skills).

**Later:** a light theme, pasting a plan to make goals, the tunnel, and "pause after
this step", which needs the engine.
