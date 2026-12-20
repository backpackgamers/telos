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
- **What you write and reuse is files, in a library:** agents, loops and skills, in
  `~/.telos/library`, which can be a git repo of its own.
- **The engine never looks anything up.** The builder finds library agents and loops,
  and copies them into the goal. Library skills reach the engine as a plugin, which it
  already reads.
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
    agents/          kind: Agent, telos format
    loops/           kind: Loop
    skills/          skills, each a folder with SKILL.md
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

**Agents and loops are found by name, by the builder.** A plain name means the library,
and anything with a slash, or ending in `.yaml`, is a path as today:

```yaml
# an agents file, for telos build
agents:
  coder: platform-engineer        # library/agents/platform-engineer.yaml
  reviewer: ./team/reviewer.yaml  # a file beside this one
```

```sh
telos build login --project app.yaml --loop build-and-review --agents agents.yaml --objective login.md
```

- The agent is copied into the goal, as agent files are, and listed among the
  goal's sources. The goal stays self-contained, and the engine never knows a library
  exists.
- With no `--agents`, each role the loop names could be looked for in the library by
  that name. The board doesn't use agents files at all: a goal picks a library agent for
  each role.

**Skills are a plugin.** The library has `skills/` and nothing that runs code, so it's
already a plugin to the engine. The builder adds it to a goal's `plugins` when an agent
uses one of its skills, and its skills are `library:<name>`, from the folder's name. A
plugin only lets the engine find a name: each agent gets only the skills it lists. Within a library agent, a plain
`skills: [house-style]` means the library's own skill: the builder writes it as
`library:house-style` when it copies the agent in.

**What it costs a goal that uses its skills:** the library's path is in the goal's `plugins`, so a goal moved
to another machine needs the library at the same path, as plugins do already. The board
builds a goal when it starts, so its goals always use the library where it is.

## A repo's instructions and skills

**Agents get none by themselves.** Working in a repo with Claude Code at a terminal,
you get its `CLAUDE.md` and its skills, and your own from `~/.claude`. A telos agent
gets neither: the Claude runner passes `--restricted`, which leaves out `CLAUDE.md` as
well as settings, and never enables the `Skill` tool. Checked with real runs (see
[other vendors](../engine/docs/other-vendors.md)). Turning that loading back on would
also let a repo's settings widen an agent's tools, and each vendor loads different
files, so telos gives them itself, the same way to every agent.

**Instructions: listed in the Project. Built.** `instructions` is text, or a file (a path
ending in `.md`), in a goal, a Project and an agent alike. A file in the repo is read
from the commit the work starts from, as skills are:

```yaml
# the Project
instructions:
  - ../app/AGENTS.md
  - Run pnpm lint before you finish.
```

**What it costs:** instruction files are in full in every run, so they cost tokens each
time. Skills cost about a line each until one is used: an agent sees a skill's name and
description, and reads the rest when it decides to. Leaving the repo's out saves little,
and risks agents breaking its house rules.

### Still to do

- **Skills for every agent,** in the Project: `skills: [db-migrations]`, which the
  builder adds to each agent that can `read`. Plain names already find the repo's.
- **One goal, one more skill,** without editing the agent: to be designed, now that a
  role's value is just its agent. The Project's `skills` may be enough.
- **Filled in when a project is added:** the board finds the repo's instruction files
  and skills, and shows them ticked, so they're listed from the start. Later, the
  project page says when the repo has one the Project doesn't list. Which file names to
  look for (`CLAUDE.md`, `.claude/skills`) is the `Vendor` interface's to say.
- **Your own** stay out unless listed: a Project can name an absolute path, and the
  library is where shared skills go.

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
  - Finds library agents and loops by plain name.
  - Adds the library to a goal's `plugins` when its skills are used, and writes a library
    agent's plain skill names as `library:<name>`.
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
3. **`--agents` optional again** when every role is in the library?
4. ~~A library agent's plain skill name~~ Built: it's the library's when the library
   has that skill, and otherwise the repo's.
5. ~~The library's folder name is its skills' prefix~~ Built that way: the builder asks
   the engine for the plugin's name, so a manifest's name would win too.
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

**A repo's instructions and skills,** for every agent: what's left is
[above](#a-repos-instructions-and-skills): skills for every agent, one more skill for one goal, and filling both in when a project is added.

**Later:** a light theme, pasting a plan to make goals, the tunnel, and "pause after
this step", which needs the engine.
