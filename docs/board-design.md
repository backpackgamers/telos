# Board design

DRAFT, 2026-12-19, last changed 2026-12-25. The plan for a board that runs goals with the engine, and for a
library of agents and loops that the board and the `telos` command share. Its
first version is mostly built, in `board/`: [What's left](#whats-left) says what isn't,
and text here that depends on it says "not built yet".

The board is a localhost app, like `d:\develop\groundctrl`: projects, goals on columns,
and a window per goal with its rounds, log, questions and changes. Groundctrl does all
of that itself, about 3,500 lines of it in running agents. The board leaves that to the
engine, and keeps only what's a board's: the UI and its database. Its git, such as
showing and merging a goal's branch, is in `@telos/git`, with the engine's.

## Decisions so far

- **The engine runs in the board's process, as a library.** The board doesn't run the
  `telos` command. The engine already gives a board what it needs: events as objects
  (`onEvent`), questions and approvals as callbacks that wait for a click (`answer`,
  `approve`), progress to resume from (`save`), and stopping (`signal`).
- **The board doesn't share goals with the CLI.** A goal run with `telos run` isn't on
  the board, and `telos resume` can't go on with a board goal. They share the library
  and the config, not runs.
- **The board keeps what it makes in a database:** goals, the goal file each one ran,
  its progress, events, prompts and numbers, and the board's own state.
- **What you write and reuse is files, in a library:** agents, one to a file, and loops,
  in `~/.telos`, or a folder of your own, such as a git repo. A repo's
  own agents and loops can be used too: in `.telos/agents` and `.telos/loops`, or a vendor's
  agents. Skills are the repo's or a plugin's. A goal's team says which agent plays each role.
- **The engine never looks anything up outside the repo and the goal's plugins.** The
  builder reads what it's given by path, finds the repo's agents by name, and copies
  them into the goal.
- **Dark only, to start,** in the Lagoon palette (`board/web/src/theme/lagoon.css`).
  Buttons that confirm, such as Save and Approve, are green. A light theme comes later,
  designed from a light page rather than by flipping the dark one.

## Where things live

```
~/.telos/
  config.yaml      settings, such as another folder for the library
  runs/            the CLI's active goals
  history/         the CLI's archived goals
  board.db         the board's database
  work/            the board's working folders, one per goal that can still run
  worktrees/       goals' worktrees, the CLI's too, each until its branch is deleted
  backups/         copies of board.db, from before an update changed it, and the ones you make
  agents/          yours: kind: Agent, one to a file, in Markdown
  loops/           yours: kind: Loop, in YAML
```

A repo can have its own agents and loops, in `.telos/agents` and `.telos/loops`.

| What | Where | Why |
|---|---|---|
| Agents, loops | `agents/` and `loops/` files | You write them, edit them in an editor, keep them in git, and share them |
| Projects | `board.db`, as Project YAML text | They hold this machine's repo paths, so they aren't for sharing (see Open questions) |
| Goals, from Backlog on | `board.db` | Searchable, and backed up with the rest |
| A goal's agent runs | `runs/board/<goal-id>/` | The engine writes the agent's files there, and the agent reads its skills from it |
| What each agent was told | `board.db` | The events have it, so the folder is deleted once the goal is complete |
| The work itself | The project's repo and worktrees, or its folder when it doesn't use git | Code belongs in git, but not every project is code |

## The library

The library's place is a setting in `config.yaml`, `library`, defaulting to
`~/.telos` itself: `~/.telos/agents` and `~/.telos/loops`. To keep them in git or sync
them, set it to a folder of their own, since `~/.telos` has runs, history and the
database in it too.

**It holds shared pieces of goals, and nothing else:** agents, in `agents/`, one to a
file, and loops, in `loops/`. A goal on the board chooses an agent for each role, from
the library's agents and the repo's. Teams aren't kept in the library:
the board writes one for each goal.

**No skills.** Skills belong in the repo, where every agent finds them, or in a plugin, a
folder of skills that a goal lists. An agent that wants skills of its own lists them, and
the project lists the plugin:

```yaml
# a project
plugins: [~/skills/backend]   # a folder with skills/ in it
```

**Plugins are the project's only.** Agents and teams don't list them. A goal's plugins
are the whole goal's: the engine offers every plugin's skills to any agent with the
`skills` tool, so a plugin an agent brought would be every agent's anyway. A Claude Code
agent can't bring plugins either: they're installed for the project, and agents use what's
there. An agent that lists a skill from a plugin the project doesn't have is an error
that names the skill, and the fix is to add the plugin to the project.

**Named by path, never looked up.** The CLI takes paths, as for any other file. The
board lists the library's agents and loops, and writes a team with the paths of the ones
you pick:

```sh
telos build login --project app.yaml --loop ~/.telos/loops/build-and-review.yaml \
  --team team.yaml --objective login.md
```

- **One rule:** names find things in the repo, and in the plugins a goal lists. Anything
  else is a path. A name that found a file on your machine would make the same command
  mean something else on another one, and the command wouldn't show it.
- **`~` in paths,** in the CLI and in YAML files, is your home folder.
- What the builder reads is copied into the goal, and listed among its sources. The
  goal stays self-contained, and the engine never knows a library exists.
- **What went from the builder:** `isLibraryName`, finding loops and agents by name,
  adding the library as a plugin, and writing a library agent's plain skill names as
  `library:<name>`.

## Agents and teams

Built on 2026-12-21, replacing the agents files built on 2026-12-20.

**A role is a part in a loop,** such as `coder` or `reviewer`. **An agent** plays it:
one defined in a telos agent file or in a team, or a vendor's agent in the repo. **A team** says which agent
plays each role. The word stays "agent", as Claude Code says it: a telos agent and a
vendor's agent are the same kind of thing, defined in different places.

**In the files, a role is an agent's name.** A loop's step says `agent: coder`, a team
has `agents: { coder: ... }`, and so does the built goal, which the engine reads. The
name means the same in all three, so the builder copies steps as they're written.
"Role" is a word for the docs and the board, not a field.

**An agent file is one agent,** in Markdown, with its fields in frontmatter and its
instructions below:

```markdown
---
# ~/.telos/agents/strict-reviewer.md
apiVersion: goals/v1alpha1
kind: Agent
runner: claude-code
model: claude-opus-5-5
tools: [read, shell, skills]
skills: [house-style]
---

You review changes strictly.
```

It's neutral, so it runs on any runner it names. It was YAML until 2026-12-23, and
Markdown replaced that, since most of an agent is its instructions. Its instructions are
all in the file: what agents share is in skills, or the project's instructions. It has no `plugins`: they're the project's.

**A team says who plays each role,** in one of three ways:

```yaml
apiVersion: goals/v1alpha1
kind: Team
agents:
  coder:                             # defined here: an agent's fields
    runner: claude-code
    model: claude-sonnet-5-5
    tools: [read, write, shell]
    instructions: ./coder.md
  reviewer: ./strict-reviewer.md     # an agent file: a path
  security: code-reviewer            # the repo's agent: a name
```

- **Fields** are an agent defined in the team, so a quick goal needs one file, as an
  agents file did.
- **A path** is an agent file. It ends in `.md`, and starts from the team's folder.
- **A plain name** is an agent in the repo: telos's own, in `.telos/agents/<name>.md`, or a
  vendor's, such as `.claude/agents/code-reviewer.md`, which works at a terminal with Claude
  Code too, and which the builder translates. Only a team names one.
- **A team points only at agent files,** never at another team, so nothing chains.
- **Every path starts from the file it's in:** a team's from the team's folder. The builder fills in vars and moves
  each path to start from the goal's folder, as now.

**The builder takes only a team:** `buildGoal({ project, team, loop, objective, name,
goalDir })`, where `team` is a file or text. The CLI takes `--team team.yaml`. There's
no way to replace one role on the command line: edit the team, or write another.

**The board writes a team for each goal,** from the agent picked for each role, with
absolute paths and names, and passes it as text. It parses nothing and copies no agent:

```yaml
apiVersion: goals/v1alpha1
kind: Team
agents:
  coder: /home/me/.telos/agents/coder.md
  reviewer: /home/me/.telos/agents/strict-reviewer.md
  security: code-reviewer
```

**What went:** the Agents kind and its `plugins`, `agents: { roles }` and `libraryAgent`
in the builder, `<team>/<agent>` names on the board, and `--agents` in the CLI. The
starter set became two agent files, a coder and a reviewer, and a loop. It has since got two
more loops where you judge the work: `build-and-approve`, and `approve-only`, which has no check.
`reproduce-and-fix` came later: a test that fails because of the bug, then the fix. So did
`work-together`, for a conversation: its prompt has the agent ask you what's next after each piece
of work, until you say there's nothing else, and then the check runs. It's only questions, so it
all happens in one session and one round. That needed agents to say everything in one
field: while a question had its own, Claude put what it did in the other, which wasn't shown.
On 2027-01-01 it got a setting of its own, `interactive` on a step: the engine asks you each time the
agent finishes, and **Done** doesn't run it again. The prompt no longer has to make it ask. Before that, in eight small goals the agent always asked, and ended when told there was nothing else (Sonnet, and
GPT-6 Luna on Copilot, 2026-12-31). Luna once asked again after a failed check.

**Why not the others we weighed:**
- **Agents files cascading,** later ones replacing roles: for the board to choose one
  agent from a file, it would copy that agent's fields into a file of its own, and move
  its instruction paths and plugins, which is the builder's work.
- **Agents files with a map of `{ file, agent }` choices:** a file of vendor agents'
  names would be right as either kind, with nothing to tell you which to write.
- **Markdown agent files,** with fields in frontmatter, were built and taken out on
  2026-12-20: a second way to write the same agent. On 2026-12-23 they came back as the
  only way.

**There's no round trip.** The goal holds telos's form, which each runner turns into its
CLI's flags (`--model`, `--tools`, the instructions in a file), as now. No runner writes a
vendor agent file. Translating is where telos checks what an agent may do, and records
it in the goal.

**Every agent names its runner.** It has `runner:`, as it has `model:`. A vendor's agent
runs on that vendor, from where it was found: `.claude/agents` is `claude-code`. There's
no runner for a whole team, a whole goal, or by default in the settings, so an agent
picked from one place and put beside one from another never depends on a default it
didn't come with. The goal writes each agent's runner, and the engine requires it.

### A vendor's agent, and a skill

| | Skills | A vendor's agent |
|---|---|---|
| Written as | a plain name | a plain name, in a team: `security: code-reviewer` |
| Looked up in | the repo: `.agents/skills`, then the vendor's folder | the repo: each vendor's folder, `.claude/agents` or `.github/agents` |
| Which vendor | the agent's runner | the vendor whose folder it's in |
| Read from | `base` when the goal starts | the repo's folder when the goal is built |
| Uncommitted | an error that says so | used as it is, since the goal gets a copy |
| A person's own, in `~/.claude` | no | no |
| From plugins | `<plugin>:<name>` | no |

- **They can be from different versions:** an agent is copied from the folder, whatever
  branch it's on, and its skills come from `base`. So an agent works as soon as it's
  saved, but one that names a skill that isn't in `base` yet can't start.
- **There's no shared agents folder,** as `.agents/skills` is for skills: Claude Code has
  `.claude/agents/*.md`, Copilot `.github/agents/*.agent.md`, and Codex
  `.codex/agents/*.toml`. Each vendor's is looked in,
  and the same name in two is an error.
- **Telos's own can be in the repo too,** in `.telos/agents/<name>.md`: the library's
  format, for any vendor, named and read as a vendor's agent is. Its loops are in
  `.telos/loops`, and a goal keeps its choice of loop as it does an agent's.

### Translating, behind `Vendor`

Reading a vendor's agent file is the vendor's: an optional `agents` in its `VENDORS`
row, with the folder, the extensions and `read`. A vendor without an agent format
doesn't have one. For Claude Code:

- **Tools:** `Read`, `Glob` and `Grep` are `read`; `Read` alone is `read` too, which lets
  it search files, since reading and searching are one tool in telos. `Edit`, `Write`
  and `NotebookEdit` are `write`; `Bash` and `Bash(<command>)` are `shell`, with the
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

For Copilot (`src/copilot/agents.ts`), built 2026-12-23, the same, except:

- **Tools,** in any case: `read` and `search` (of files) are `read`; `edit` is `write`;
  `execute` and `shell` are `shell`, always unlimited, since Copilot has no rules in an
  agent file; `web` is `search` and `fetch`. An agent that reads gets `skills` too, as
  Copilot gives every agent its skill tool. No `tools`, or `*`, is every tool: refused.
- **Refused:** `mcp-servers`, `hooks`, `reasoning-effort` and others telos can't enforce,
  tools such as `todo`, `agent` or an MCP server's, and a list of models.

### In three steps

1. **Built on 2026-12-20. The engine, the builder and the CLI:** every agent names its
   runner, and the default runner goes (an old `defaultRunner` setting is ignored).
   Loops are named by path, and the builder finds nothing in the library by name and
   does nothing with library skills. `~` in paths. Claude Code's reader is
   `src/claude/agents.ts`, and `listRepoAgents` finds them. Agents files took
   fields or a vendor agent's name, and the board picked `<team>/<agent>`: step 2
   replaces both.
2. **Built on 2026-12-21. Agents and teams:** the Agent and Team kinds, and the Agents
   kind goes. The builder takes a team; the CLI takes `--team`; plugins are the
   project's only. The library's `agents/` holds agent files, the starter set is two of
   them and a loop, and the board writes a team for each goal.
3. **Built on 2026-12-21. The board and the library page:** a role picks from the
   library's agents and the repo's, as they are in its folder, which the
   builder's `repoParts` finds for a project, with the repo's loops. The lists show them by
   folder. A goal keeps each choice as `{ library: <name> }` or `{ repo: <name> }`. One that can't
   be used says why. The library page edits agents and loops, with no skills, and the
   builder no longer reads the library's `skills/`.

### Decided

1. **Tools telos has no name for** are refused, even harmless ones such as `TodoWrite`.
2. **`Read` alone** becomes `read`, with searching files.
3. **The board picks an agent for each role,** from the library's agents and the repo's,
   mixed as you like.
4. **Agents and teams,** on 2026-12-21: an agent file is one agent. A team
   gives each role an agent: defined in it, an agent file, or one of the repo's.
   The builder takes only a team.
5. **No teams in the library,** for now: the board writes one for each goal.
6. **Plugins are the project's only,** not an agent's or a team's.
7. **The word stays "agent",** in every file: a loop's steps keep `agent:`, and a team
   lists `agents:`, by the names the loop uses, as a goal does.
8. **No overriding one role** on the command line.

## A repo's instructions and skills

Built on 2026-12-20, and what the board shows of it on 2026-12-23.

**Before that, agents got none by themselves.** Working in a repo with Claude Code at a
terminal, you get its `CLAUDE.md` and its skills, and your own from `~/.claude`. A telos
agent got neither: the Claude runner passes `--restricted`, which leaves out
`CLAUDE.md` as well as settings, and never enables the `Skill` tool. Checked with real
runs (see [other vendors](../engine/docs/other-vendors.md)). An agent followed a repo's
house rules only if the goal named them, which was easy to forget.

**And `skills:` meant something else than at the vendors.** In telos it was an allow list:
the agent saw only those skills, by description. In Claude Code an agent's `skills`
are loaded in full when it starts, and it can still use every other skill of the repo's
and the user's through the `Skill` tool; to stop that, the agent leaves `Skill` out of
its tools. Copilot's custom agents have `skills` too, "to load into the agent's
context", and find a repo's skills by themselves. People who know either would have
been surprised by telos.

### Working as the vendors do

Every agent works as it would in the repo at a terminal, as far as that's safe and
reproducible:

| | What an agent gets |
|---|---|
| **The repo's instructions** | Always: `AGENTS.md`, and its vendor's file (`CLAUDE.md` for Claude Code) |
| **The repo's and plugins' skills** | With the `skills` tool: each one's name and description, to open when it applies |
| **An agent's `skills:`** | Always, in full, when it starts |
| **The goal's `instructions`** | Always, in full: what the repo doesn't have |
| **Your own, in `~/.claude`** | Never, unless the goal names them |

**A `skills` tool,** beside `read`, `write`, `shell`, `search` and `fetch`. With it, an
agent is told of the repo's skills (in `.agents/skills`, and its vendor's folder), and
every skill of the goal's plugins, and opens one when it applies. Without it, it gets no others than the ones its `skills:`
loads. As in Claude Code, where leaving out `Skill` does the same. It needs `read`,
since the agent opens a skill by reading it: the engine refuses one without the other.

**`skills:` loads them in full,** in the agent's instructions, when it starts, as Claude
Code and Copilot do. It's for what the agent always needs: each run pays for the whole
text. A skill's other files are still read when needed, so a skill with more than
`SKILL.md` needs `read`. The names find a skill as now: plain in the repo,
and `<plugin>:<name>` in a plugin.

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
- **Always given,** as at a terminal: there's no way to turn them off. A repo whose
  `CLAUDE.md` doesn't suit its agents changes the file.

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

**What each run got is kept,** in its events: its instructions, with the skills listed
there, and its prompts. The board shows them under "What it was told", since the goal
file no longer lists everything an agent gets.

### Where telos still differs, on purpose

- **Your own instructions and skills** stay out: they're per person, per machine and per
  vendor, and a goal run on another machine shouldn't depend on them. Name a file in
  the goal's `instructions`, or put a skill in a plugin.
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
   which agent plays each role, the library's or the repo's. Edits to them reach it until it starts. A choice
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
   - `agentRunsDir` is `runs/board/<goal-id>/`, and `worktreesDir` the board's worktrees.
   - `signal` is what **Stop** aborts.
4. **The end.** The board stores the result. Once the goal is complete it deletes the
   working folder: the events have what the agents were told.
5. **After a restart.** A goal that was running is Needs You, "Interrupted by a restart", with **Resume**. Resuming
   gives `resolveGoal` the saved goal file and its last progress. If its working folder
   is gone, the engine's safety net goes on in a new session.

## Columns follow from the goal

Where you put a card is stored, and the order of cards. The rest follows from events and
the engine's result, and running a goal clears where it was put:

| Column | When | You can drag it to |
|---|---|---|
| Backlog, Ready | You put it there. Moving a card to Ready starts it | Backlog, Ready |
| In Progress | It's running, and nothing waits for a person | Stopped |
| Needs You | A question or an approval is waiting, or it ended `needs_input`, `limit` ("Out of rounds", "Out of tokens", "Out of time", "Out of budget") or `failed`, or a restart interrupted it | Stopped, Complete |
| Stopped | You stopped it, or set it aside when it needed you. It can go on | Ready, which resumes it, or Complete |
| Complete | It ended `passed`, or you ended it as it is | Nowhere: it's done |

- **Resumed or merged, never both.** Only a goal in Complete can be merged or pushed, and
  it can't be resumed. To go on from its work, merge it and make a new goal.
- **Ending one isn't passing it.** Its card says "Ended", with how it had come to
  rest. It isn't in the project page's "to merge" count, since it may have been ended to
  drop it.
- **Complete is also what's left to clean up.** A card there has the merge icon while its
  branch has work its base doesn't, passed or ended, and a quieter branch icon while its
  branch is only there to delete.
- **It leaves the board 7 days after the goal last did anything,** or as long as you set, even
  with a branch, which the project's settings still list. It's only left out: "Show older" under the column brings
  it back.
- **The newest are on top,** by when the goal last did anything, older ones included.
- **Changes in the worktree that aren't committed** would be missed by a merge, so ending
  asks whether to commit them or leave them.
- **A goal's worktree lives as long as its branch:** deleting the branch takes the worktree
  with it.
- **Merging offers to delete the branch too,** ticked, since it's usually only left to clean
  up. It goes once the merge is done, and only if there's nothing to lose: otherwise it
  stays, and the page says why. Untick it to try the work in its worktree after it's merged.
- **Deleting a goal's branch** is for a goal in Complete, since any other can still need it. It
  asks first if there's work to lose: commits on no other branch, here or pushed, or changes
  that aren't committed. Deleting a goal offers to delete its branch too, whatever column it's
  in, unless it's running. Only worktrees in the board's own folder are deleted: one
  somewhere else is a person's.

## The database

SQLite, through `node:sqlite`, which comes with Node, so nothing needs compiling. It has
full-text search (FTS5), which search uses.

| Table | Holds |
|---|---|
| `projects` | Name, folder, the Project YAML text |
| `goals` | Title, objective, project, loop, the agent for each role, where you put it, the built goal file, how it ended, why it couldn't start, when it was made. Tokens and cost are added up from its events, and a card's tokens are the ones in `progress` |
| `progress` | The last `GoalState` of each goal that has started |
| `events` | Each goal's events, in order, as JSON, with what each agent was told |
| `goals_search` | Full-text search over titles, objectives and results, backlog goals included. Triggers on `goals` keep it up to date |
| `settings` | The board's own: how long finished goals stay on it, and where backups go. The library's place is in `config.yaml`, since the CLI uses it too |

- **Keep the schema small,** with JSON for what's only shown, such as events. Schema
  changes need migrations, and fewer columns means fewer of them.
- **Keep detail for a while, summaries forever.** Not built yet: everything is kept. Events and
  prompts are most of the size: maybe 100 to 500 KB a goal. A setting such as "keep detail for
  90 days" would drop them from older goals, and can be "forever". What search uses stays. Diffs
  are never saved: they're read from git, so they last as long as its commits. Which
  commits a round made is in the events, so its changes go with them.
- **Back up** with SQLite's `VACUUM INTO`, which writes one consistent file while the
  board runs. Copying `board.db` while it runs can miss what's still in its `-wal`
  file. The board copies `board.db` this way before an update changes it, and when you ask, in
  Settings. The library is files: keep it in a git repo of its own to have its
  history.

## What changes outside the board

Done, except where it says maybe or not built yet:

- **builder**
  - Takes parts as text, not only paths, so the board can build from its database. The
    CLI keeps passing paths.
  - Takes paths only, and the repo's agents by name. It once found library
    agents and loops by plain name, and that went in step 1.
  - Once added the library to a goal's `plugins` for its skills, which went in step 1:
    the library has no skills.
  - Reads and saves the user's settings (`config.ts`, from the CLI), so the board reads
    the same ones.
  - Gets a folder ready to be a project (`prepareProject`), and changes one part of an agent's,
    a loop's or a project's text, for the forms.
- **git** (`@telos/git`)**:** starts a repo in a folder, with its first commit (`startRepo`), and
  says what that commit would have (`firstCommit`).
- **cli**
  - Reads `library` from `config.yaml`, and passes it to the builder.
- **engine:** exports `inspectPlugin`, so the builder can check a project's plugins, and
  helpers for showing a goal: `summarize`, `roundCommits`, `countedTokens` and `costText`. They read
  events and numbers, and running a goal doesn't use the first two. Maybe later:
  - "Pause after this step", which groundctrl has. Today the engine can only stop.

## From groundctrl

**The engine already does it:** loops of work and gates, rounds, checks, reviews,
approvals, questions (with structured output, not an MCP server), resuming after a
restart, worktrees and branches, limits, token and cost numbers, skills, and each
agent run's prompt and instructions.

**The board does it:**
- The columns, cards, and the goal window. Its rounds grid is built from events in the page,
  and its numbers with `summarize`.
- A step's result, live log, findings, and changes with their diffs.
- Merge a branch, and delete it with its worktree, in one step or two.
- `telos board` opens it, and finished cards leave it by themselves.
- Later: pasting a plan to make goals, and the tunnel with Cloudflare Access.

**Left out on purpose:**
- The MCP server, the skill hook, and per-tool approvals. Telos replaced each one, or
  dropped it.
- Talk steps were, and came back on 2027-01-01 as `interactive` steps: working turn by turn with an
  agent was the loop that got used most.
- A cost budget per loop. A goal can have one, `maxCostUsd`, with its other limits.
  Raising a limit and resuming is **Continue**.

## Open questions

1. **Projects: database or files?** The database for now, since they hold this
   machine's paths. If you want them in the library too, the paths would need to be
   per machine.
2. ~~What's in the first version~~ Built: [What's left](#whats-left) has the rest.
3. ~~`--agents` optional again~~ No: the library isn't looked up by name.
4. ~~A library agent's plain skill name~~ Built: it's the library's when the library
   has that skill, and otherwise the repo's. Gone, with the library's skills.
5. ~~The library's folder name is its skills' prefix~~ Built that way. Gone, with the
   library's skills.
6. ~~Where the board's code goes~~ In `board/`, beside `cli/`.

## What's left

**Start here in a new session.** This section is where the remaining work is kept: change it
in the same commit as the code. [board/README.md](../board/README.md) says how to run and
use the board. `pnpm dev` restarts it when the code changes, which interrupts a goal that's
running, so check that none is before editing.

**Next:** using it for real work, which started by 2027-01-01. The `work-together` loop works well
there. What that turns up comes first: so far, that switching tabs lost a reply you were typing,
now fixed. Note each time you have to leave telos to get something done: that says which of the
items below matter. Nothing else is chosen. Suggested: telling you when a goal needs you (item 3),
which is small. Which files an agent may change
(item 2) was put off on 2026-12-25. Keeping detail for a while (item 1) can wait until the
database is big: it was 3.4 MB on 2026-12-31.

**Not tried yet:**

- An `interactive` step in real work, or from the board with a real agent. `work-together` ran once on
  each vendor in a tiny repo (Haiku, and GPT-6 Luna on Copilot, 2027-01-01), straight from the engine:
  both answered a question without changing files, added more when asked, came back after a failed
  check, and never asked if there was anything else.
- A real goal with an agent or a loop saved from its form, or in a project made with the new
  form. They've been tested with stand-in agents.
- Browse, and opening a goal's folder or a terminal, on a Mac or Linux. The rest of the board
  has run goals on Linux, on a Raspberry Pi (2026-12-27), and nothing has been tried on a Mac.

**Built, as of 2026-12-25:**

- **Adding a project:** a folder that's there or a new one, with git or without. The form says
  what's at the folder and what adding it will do: make the folder, set up git, or make the
  first commit, whose files it lists. It fills in the test and setup commands it finds. Browse
  finds the folder: the board lists them, since a page can't get a path from the browser.
- **Projects,** with settings as a form or YAML, plugins, and a Branches tab to switch
  branch, make one, push it and delete branches. Goals' are under the ones they started from,
  and can be merged there.
- **The library:** agents and loops, each as a form or its text, in Markdown and YAML. An empty one is
  offered the starter set, the files in `builder/starter/`: a coder, a reviewer, and the
  loops `build-and-review`, `build-and-approve`, for a bug, `reproduce-and-fix`, and for a project
  with no tests yet, `approve-only`, and to work with the agent turn by turn, `work-together`, whose step is `interactive`.
- **Settings:** agents, loops, General, and Doctor, which says if git and each vendor are ready.
  General has the library's folder, how long finished goals stay on the board, and backing up.
- **The columns.** Cards are dragged, by mouse or keyboard, to start, resume, stop and end
  goals. They show the loop, the agents by name, tokens, and what the goal is doing or how it
  ended. Finished ones show if their branch is still to merge or delete, and leave the
  board after 7 days, or as long as you set: the page only gets them when it asks, with "Show older".
- **Overview,** every project at once: what needs you, with the question or what's to approve;
  what's running, with its round and tokens; and what finished in the last 3 days,
  with what the agent said and what it used. The badge in the top bar counts what needs you. Work to
  merge is only marked: merging is for the goal and the project's Branches tab, where you see the
  changes. It has no totals or charts: cost per project would be the first, if it's missed.
- **Search,** over titles, objectives and results, in one project or all, old goals too.
- **A goal before it starts:** its title and objective, and a loop and an agent for each role,
  from the library or the repo. Its YAML tab shows what would run, from what's in the
  form, saved or not.
- **A goal after that:** its Run tab has its result, what it has used, and every step's
  rounds. Each part of a round has its tokens, turns and time, its log, all that
  its agent was told, its findings, and what the round changed. Its Goal tab shows what it
  was set up to do, from the goal file, changes its limits, to go on past one, and can make
  a new goal with the same choices. Its YAML tab shows the file itself.
- **Questions, replies and approvals.** A reply and an approval show the diffs of the whole step, or of only its
  last round.
- **Its Workspace tab:** its folder, to open in the file manager or a terminal, the goal's own log, of its setup and how it ended, all it changed, with diffs, and merging a complete goal's branch into its
  base, pushing it for a pull request, or deleting it with its worktree. A goal can be deleted
  with its branch too.
- **Both vendors.** Goals have run on the board with Claude Code and, since 2026-12-24, with
  GitHub Copilot.

The page is React, in `board/web/`, with groundctrl's look: its Lagoon palette, tag colours,
parts and stat boxes. All of telos's git is in `@telos/git`.

**Decided on the way,** so it isn't built again:

- **Diffs aren't saved,** in the database or anywhere: git has them. Once a goal's branch is
  deleted its Workspace tab has no changes to show, and a round's changes last as long as git keeps the commits.
- **What's done to a whole goal is at the top of its window,** before it starts and after:
  Delete first, and what sets it going last. What's done to one part is beside that part, such
  as merging, beside the changes.
- **Which commits a round made comes from its `commit` events,** with `roundCommits`. The
  engine saves nothing more for it.

**Keeping things tidy:**
1. Keep detail for a while, as a setting: drop old goals' events and prompts, but keep their
   summaries. Forever unless you change it, since what's dropped can't be brought back.

**Agents:**
2. Which files an agent may change: `write` takes a list, as `shell` and `fetch` do, such as
    `write: ["docs/**", "!docs/legal/**"]`: files, folders and wildcards. A plain `write` stays the
    whole project. Suggested, in two parts:
    - **The vendor's own rule** stops the edit as it's tried: Claude Code's `Edit(docs/**)`, and
      Copilot's `write(docs/**)`, as `copilot help permissions` says. Neither covers all that a
      shell command can change. Copilot matches a relative path in any folder, so give it whole ones, and has no
      `!`, only deny rules. From their docs, not tried yet: check that Claude refuses an edit no rule
      allows when nobody is there to ask.
    - **The engine checks with git** what each run changed, so it's the same for every vendor and
      covers the shell, though not files git ignores or ones outside the project. Without git
      it can't, so the list is refused there.

    To decide: whether a change that isn't allowed is sent back as a finding, which is suggested,
    is undone, or fails the goal, as a reviewer's does.

**Found on 2026-12-31,** by asking what telos is missing. These are suggestions, not decided, with
what's likely to matter most first:

3. Tell you when a goal needs you, or ends, such as with a browser notification. Now it's only a
   count in the tab's title and the top bar, so a question can wait for hours.
4. Goals that follow each other: start one once another is merged. Pasting a plan to make goals,
   below, would need it.
5. A vendor's usage limit: say that's why a goal stopped, and maybe go on once it's over. The
   engine has nothing for it, so you resume by hand. The CLIs only retry short ones themselves.
6. Feedback on a finished goal, such as a pull request's comments or a failed CI run, as another
   round. Telos pushes the branch and links to the page that opens the pull request, and that's
   where it ends. Opening it may not be telos's job, since it makes things and doesn't operate them.
7. CI for telos itself: run `pnpm check` on Windows, Linux and a Mac, where nothing has been tried.
8. A lock, so two goals can't run on one branch at once. See "Not built yet" in the
   [engine's README](../engine/README.md).
9. A sandbox for `shell`. A listed command such as `pnpm test` runs whatever is in the tests, with
   your permissions. This is the biggest of these, and differs by system.

**Later:** a light theme, pasting a plan to make goals, the tunnel, and "pause after
this step", which needs the engine.
