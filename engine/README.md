# Engine

The engine runs a goal. It has no UI: a CLI, web app or anything else calls it.
The goal format is shown in [`docs/templates/goal.yaml`](../docs/templates/goal.yaml).

| Stage | Status | Reads | Does |
|---|---|---|---|
| `parseGoal(text)` | Built | Only the text | Checks the format. |
| `resolveGoal(goal, options)` | Built | The disk | Finds the workspace, agents, skills and plugins. Changes nothing. |
| `claudeRunner().run(request)` | Built | The worktree | Runs one agent once, with Claude Code. |
| `checkSetup()` | Built | Git and the CLIs | Says whether git and each vendor are installed, signed in and on a plan. Uses no tokens. |
| `checkStart(goal)` | Built | Git and the CLIs | Says why a goal can't start here, and what to look at. `runGoal` checks this first. |
| `copilotRunner().run(request)` | Built | The worktree | Runs one agent once, with GitHub Copilot CLI. |
| `runGoal(resolved, options)` | Built | The resolved goal | Runs the steps and gates, in one worktree. |

```ts
import { parseGoal, resolveGoal, runGoal, summarize } from "@telos/engine";

const parsed = parseGoal(text);
if (!parsed.ok) return parsed.errors; // [{ line: 18, path: "steps[0].prompt", message: "is required" }]

const resolved = await resolveGoal(parsed.goal, { goalDir }); // the goal file's folder, absolute
if (!resolved.ok) return resolved.errors; // [{ path: "steps[1].gates[0].agent", message: "..." }]

const result = await runGoal(resolved.goal, {
  worktreesDir, // absolute, outside the repo
  agentRunsDir, // absolute: a folder for each agent run, for you to delete
  approve: async ({ step, summary, changes }) => ({ approved: false, feedback: "Shorter." }),
  answer: async ({ agent, question }) => "Underscore.",
  respond: async ({ agent, summary, changes }) => ({ done: false, reply: "Shorter." }), // or { done: true }
  onEvent: (event) => {}, // everything that happens: the log
  save: async (state) => {}, // how far it is: keep the last one to resume
  signal, // stops the goal
});
summarize(events); // stats, from the events you kept
result.status; // passed | limit | stopped | needs_input | failed
```

Run `pnpm check` in this folder for the type check and tests. `pnpm test:real` checks
that the real Claude Code and Copilot CLIs enforce an agent's tools, and runs small goals
from their file to a finished branch on each. It takes about three minutes and uses some Haiku
and GPT-6 Luna tokens, so run it when `src/claude/`, `src/copilot/` or a CLI's version changes.

## `parseGoal`

- **Strict:** an unknown field is an error, since it could be a misspelled rule.
- **Two passes:** it reports every problem with the fields, and only once those are
  right, step ids used twice and agents nothing uses.
- **Limits are optional:** one that's missing from `guardrails` is no limit. There are no defaults.
- **`guardrails.requireFeatureBranch`** is ignored. Files from before it went still have it.
- **Versions:** `apiVersion` picks a schema (`src/v1alpha1.ts`), and every schema
  gives the same `Goal` (`src/goal.ts`). A new version is a new schema file and a
  row in `VERSIONS` (`src/parse-goal.ts`).

## `resolveGoal`

### The workspace

The engine never uses the folder it was started from.

- **Relative paths** (`../my-app`) start from the goal file's folder, which the
  caller passes as `goalDir`. Without it, a relative path is an error. The same
  goes for plugins and instruction files.
- **The caller can override** the workspace with `workspacePath`, so one goal can
  run against several repos.
- **A worktree** needs the root of a git repo. With `base`, the branch must be new;
  without it, the branch must exist.

Git URLs and other machines aren't supported: a path is a folder this machine can reach.

### Agents and skills

**Agents are defined in the goal**, with neutral tools, and the engine never looks them
up in a vendor's folders. Every agent a step or review names must be in the goal's
`agents`. Reusable know-how belongs in skills, which every vendor can read. To share
agents between goals, build goals from parts: a team, which can define agents, point to
agent files, and name the repo's agents, all of which the builder copies in.

**What a goal points to is read when it runs, not copied in.** Its agents are in the
goal file, but instruction files, skills and plugins are references, read from where
they are:

- **In the repo,** from the commit the goal started at, every time: stopping and
  resuming doesn't change them, and nor do the goal's own commits. That goes for the
  repo's `AGENTS.md` and `CLAUDE.md` too. With `isolation: none`, from the folder as it
  is.
- **Outside the repo,** such as a library's instruction file or a plugin, from disk
  each time the goal starts or resumes. One changed while a goal is stopped is what it
  gets when it goes on.
- **A file an agent opens itself,** because its instructions say to, isn't telos's: the
  agent reads it with `read`, as it is in the worktree right then, from the worktree's
  root. Nothing in instructions is followed, not even a vendor agent's `@path`.

**An agent's key is its role**, which steps and reviews name. It can also have a
`name`, who it is, such as `software-engineer`, which nothing in a goal uses. The engine
passes it on, when there is one, as `name` in `agent_started`, `agent_resumed`,
`question_asked` and `question_answered`, beside `agent`, the role, which is always
there. What shows a goal can then say who did the work. The builder fills it in (see
[builder/README.md](../builder/README.md)).

**Skills stay where the vendor expects them:** `.claude/skills` for Claude Code,
`.github/skills` for Copilot. A
name like `backend:api-style` comes from a plugin instead.

- **Skills can also be in `.agents/skills`**, the folder that Codex, Copilot and
  others share, so one there works for an agent of any runner. A skill in both it and
  the runner's own folder must have the same files, as with a link from one to the
  other. Otherwise it's an error.

- **The runner says where to look.** Every agent names its `runner`, which both runs it
  and picks the vendor folder its skills are looked for in, beside `.agents/skills`.
- **From the start commit:** repo skills are read from the commit the work starts at,
  so uncommitted ones aren't found (the error says so). With `isolation: none`, they're
  read from the folder.
- **The skills an agent lists are given in full,** in its instructions when it starts,
  as Claude Code and Copilot load an agent's `skills`. Each run pays for their whole
  text, so list only what it always needs. One with files beside its `SKILL.md` needs
  `read`, for the agent to open them.
- **With the `skills` tool, the others are offered:** the repo's and every plugin's. Its
  instructions list each one's `description`, from the frontmatter, and where its
  `SKILL.md` is, and the agent reads one when it applies. It needs `read`. Without the
  tool, it gets only the ones it lists, as a Claude Code agent without `Skill` does.
- **The CLI doesn't load any itself,** since a skill can carry hooks and permissions
  that would widen the agent. Other frontmatter fields are ignored.
- **A skill needs a `description`.** A broken one in the repo stops every goal whose
  agents are offered it, so fix it or take the tool away.
- **Rules every run must follow go in `instructions`**, which are in full in every
  run. Skills are for know-how the agent uses when it's relevant, since it may not
  open one it doesn't think applies.
- **Instructions are text, or a file:** one that names a file, such as
  `./docs/AGENTS.md`, is that file, and anything else is text. One ending in `.md` is
  meant as a file, so it's an error if there's none; reword text that ends that way.
  The goal's are for every agent, and an agent's own
  say who it is. A file in the workspace is read like a skill: from the
  commit the work starts from, so an uncommitted one isn't found (the error says so).
  One outside it is read from disk. Nothing of a person's own is added: list it. A
  path, here or anywhere else in a goal, that starts with `~` is in the home folder.
- **The repo's instructions are added by themselves:** `AGENTS.md`, then the agent's
  vendor's file (`CLAUDE.md` for Claude Code, `.github/copilot-instructions.md` for Copilot), from the repo's root, read like skills.
  The vendor's file's imports are followed (`@path` for both), each file once,
  and one that only imports isn't given itself. Text the goal's `instructions` also
  give isn't given twice. They can't be turned off, as at a terminal.
- **A skill's whole folder is copied for each run**, into a folder outside the
  worktree that only that run's agent can read. It's a fresh copy every run, since an
  agent that can edit can change it. Nothing is copied into the worktree, so nothing is
  committed. A skill's files can add up to 10 MB; `.git` isn't copied.
- **Each agent run gets a folder in `agentRunsDir`**, which the caller must give. It
  has what the agent was told, `prompt.md` and `instructions.md`, which the events have
  too, and its skills' copies. They're numbered in the order they ran:
  `001-build-1-work`, `002-build-1-review`. Beside them is `scratch`, which they share (see [Tools](#tools)).
- **The engine never deletes them.** That's for the caller, once it won't resume the
  goal, after `forgetGoal`, which deletes the session of an agent still waiting for an
  answer. The `telos` command keeps them next to the goal's progress, in
  `~/.telos/runs/cli/<goal>-<id>/`, and deletes them when the goal passes, unless it's run
  with `--archive`.
- **An agent that goes on after an answer keeps its folder**, when its session is
  reopened. What it's told then is added as `prompt-2.md`, and so on. Its copies aren't
  refreshed, since its session remembers what it changed in them anyway. Claude Code
  keeps the instructions a session started with, which point to that folder. If the
  folder is gone, the agent goes on in a new session instead, with a new folder.
- **Skills are read once**, all their files too, so an agent can't rewrite the skills
  it or its reviewer uses.

### Plugins

A goal lists Claude Code plugin folders. The engine takes only their skills: their
agents aren't used, like any agent the goal doesn't define.

- **Refused:** plugins that also have hooks, MCP or language servers, `bin`,
  monitors, workflows or settings. Those act outside an agent's `tools`.
- **Not supported yet:** zip files, marketplaces, and manifests that move the `skills`
  folder.
- **No instructions of their own:** Claude Code ignores a plugin's `CLAUDE.md`. List
  the file in the goal's `instructions` instead.
- **Before there's a goal,** `inspectPlugin(dir)` gives a plugin's name and skills, or why
  it can't be used, as the board's Plugins tab shows.

### Tools

Tools use neutral names (`read`, `write`, `shell`, `search`, `fetch`), which the runner
translates. `resolveGoal` refuses any it couldn't enforce, such as a site name that
isn't safe to put in a command. `write` was called `edit` at first, and that's still read.

**`write` includes deleting and renaming files and folders.** No vendor has a tool for it, so the agent
uses its shell: `rm` and `mv`, or PowerShell's own for Copilot on Windows, whatever its
`shell` lists. An agent without `shell` gets one that runs only those. Each command is checked
first (`src/file-commands.ts`), and refused unless every path is in the workspace or the
`scratch` folder:

- not either folder itself, a wildcard or a link, and nothing through a link that leads out
- not in `.git`, nor what the vendor closes, such as `.claude` (`CLOSED` in its `tools.ts`)
- not a folder with any of those or a link in it, which `node_modules` often has, nor the
  one the shell is in

Without git, what an agent deletes is gone, as what it writes over is. With plain `shell`, it
can run any command, so nothing is checked.

**Every agent gets the goal's `scratch` folder,** in `agentRunsDir`, for what isn't part of the
work, such as notes or a clone of another repo. Its instructions say where it is, and its tools
decide what it can do there, as in the workspace. All the goal's agents share it, in every step
and round, also when the goal is resumed, and it goes when `agentRunsDir` does. Vendors take up no
settings, skills or instructions from it. Copilot refuses commands that name any other folder
outside the workspace.

## `runGoal`

Each step is a loop: its agent works, then the gates judge in order. The first that
fails ends the round, and its findings go to the next round's work. When all pass, the
next step starts. Each run is a new session: it gets the objective, its prompt and, in
a later round, its last reply, the findings, and everything a person said in the step. Reviewers get
the agent's reply too, so work can be just an answer, and what a person said, so they don't fail work
for it. A review that passes has findings too, which say what the reviewer checked: they're for
people, and no agent is given them. [docs/prompts.html](docs/prompts.html) shows every prompt. **A later step gets only the files**, not earlier steps'
replies: have an agent write down what the next step needs.

### One worktree

- **The whole goal shares it.** Every step, round and gate works in the same folder,
  so `setup` runs once and what git ignores (`node_modules`) stays throughout.
- **Each working run is committed** to the goal's branch, unfinished ones too. The
  engine never merges or pushes.
- **Gates can't add to the work.** After a check or review, the folder goes back to the
  last commit, except for ignored files. A review that changed committed files ends
  the goal as `failed`. A person's changes during an approval are kept, and committed.
- **It's kept at the end**, however the goal ended. Remove it with
  `git worktree remove <path>`. A goal that continues the branch works in it again.
- **The repo's git hooks don't run** on the engine's commits, since an agent may be
  able to change them. Put what they check in a gate.

With `isolation: none`, the work happens in the repo's folder. Nothing is committed or
put back, and a review that changes files isn't noticed.

### Questions

An agent doing the work can stop and ask for what only a person has, such as a decision
or a phone number. So can a reviewer that can't judge without it. Its program ends there,
so nothing has to stay running while you think. Once there's an answer, the agent goes on
in the same round.

- **In the same session**, so it remembers what it read and did. With eight files read
  first (50,000 tokens), that took a third of the time and a twelfth of the cost of a new
  session (Sonnet, answered within seconds). After a long wait, the cache has expired, so
  expect to save less.
- **Or in a new one**, with the answer and the files so far, if the session can't be
  reopened, the vendor can't do that, or the goal file now tells the agent something else.
- **Only for questions, and replies in an [interactive step](#interactive-steps).** Every step, every round and every reviewer starts a new session,
  also when a person sends work back from an approval.
- **Sessions are on disk until they're no longer needed:** Claude Code keeps them in
  `~/.claude/projects`, and Copilot's are in `copilot-home` in the agent run's folder, with
  everything the agent read. The engine deletes each when its
  agent is done, and one with a question once that's answered. One is left behind if the
  program is killed, or if you start a goal over instead of answering.
- **Changes you make while it waits** are committed, and the agent is told to look again.
- **Answers stay in the step**, for all its rounds and its reviewers. Like the rest of
  a step's context, they don't reach later steps. If one matters there, it belongs in
  the goal's `objective`, or in a file.
- **Nobody there:** without `answer` (or `approve`, for an approval), the goal ends as
  `needs_input`. Resuming it asks first.
- **How to ask is always told, and when is for the loop's prompts to say:** a loop can have
  agents ask a lot, or hardly ever. The starter loops say to ask only when a wrong guess would
  waste the work. If a prompt says nothing, the agent uses its own judgment. In small real goals
  (Sonnet, and GPT-6 Luna on Copilot, 2026-12-30), agents with those lines asked in all 12 that
  needed a person and in none of the 12 that didn't. Told to show their plan and ask first, they
  did in 9 of 10, once each. Few and small, so it's a sign, not proof.

### Interactive steps

With `interactive: true`, a step's agent works with a person: each time it finishes, they see what
it said and changed, and reply, or say it's done. Only then the gates judge.

- **The engine sees to it,** not the prompt. The agent isn't told, and finishes as it always does.
- **A reply goes on in the same session and round,** as an answer to a question does, so replies
  don't count towards `maxRounds`. Tokens and cost count, and waiting isn't counted as minutes.
- **Done doesn't run the agent.** The goal's `summary` is then the last thing it said, which may
  only be about the last reply. Reviewers are told the whole conversation,
  also when a gate has sent the work back since.
- **Work a gate sent back comes to the person again** once the agent has worked on it, with what the
  gate said, so nothing passes that they haven't seen. That's a new round, in a new session.
- **The agent can still ask something partway,** which is a question like any other.
- **Nobody there:** without `respond`, the goal ends as `needs_input`, and resuming it asks again.

### Limits

All four are optional, in the goal's `guardrails`. One that's left out is no limit, so without
any, a goal whose gates never pass goes on until it's stopped.

- **Rounds:** `maxRounds` is for each step, and the same for all. Work a person sends back
  counts like any other: in the last round, it ends the goal at its limit. The feedback is
  kept for when it's resumed.
- **Tokens:** `maxTokens` is input, output and cache writes of every run, checked during runs too.
  Not cache reads: every turn rereads the conversation, so they'd swamp the rest.
- **Minutes:** `maxMinutes` is everything except waiting for a person.
- **Cost:** `maxCostUsd` is in dollars, as the vendors estimate it, which may not be what you're
  billed. Each run may cost what's left, and is stopped after the model call that reaches it,
  so a goal can go over by one call. If an agent's vendor can't limit cost, the goal
  doesn't start. Claude Code gives a run's cost only at its end, so one that's cut off,
  such as with Stop, isn't counted when the goal is resumed. Its tokens are.

### Events: logs and stats

`onEvent` gets everything that happens, as it happens. The engine keeps none of it: to
show a run later, keep its events. They're plain JSON, listed in `src/events.ts`.

- **Every event stands by itself:** it has the run (`runId`), its order (`seq`) and its
  time (`at`). After a lost connection, a page can ask for everything after a `seq`.
- **A goal's timeline** is all but the `agent` and `command_output` events.
- **An agent's terminal** is the `agent` events with one `agentRun`: what it said, the
  tools it used and their results. A question pauses an agent run (`agent_paused`) and the
  answer resumes it (`agent_resumed`), so it's one run, and its numbers are for all of it.
- **A gate** is everything between its `gate_started` and `gate_finished`, since gates run
  one at a time. `step`, `round` and `index` (its place in the step's `gates`) say which
  one it is. If it's still open at `goal_finished`, it was cut off or needs a person.
  Resuming starts it again with the same three, so the latest counts. An open question is
  asked again before that.
- **One agent run's stats** are in its `agent_finished`: model, tokens, estimated cost,
  turns and working time. Don't add up `agent_paused` or `tokens` events: they're totals
  so far. A run that never finished has only those.
- **What a round changed** is between two commits, which `roundCommits(events, startCommit)`
  gives for every round. `startCommit` is in the goal's progress, under `workspace`, with the branch and
  the `base` it was made from.
- **A goal's stats** are `summarize(events)`: tokens, estimated cost, turns and time, in total and
  by step, agent and round. It also works while the goal runs.
- **Resuming continues the same run**, with another `goal_started`. `seq` then skips
  ahead, so it can't reuse the number of an event sent just before the program was killed.
- **If `onEvent` fails, the goal goes on**, and the result has an `eventError`. The goal
  doesn't wait for it either, so one that's async has to keep events in order itself.
- **Nothing is shortened or hidden.** Tool results can be long, and can hold secrets an
  agent read. Think about that before keeping or showing them.

An agent cut off when the program is killed has no `agent_finished`. `summarize` then
uses its last count and says `complete: false`. The totals in `goal_finished`, and the
token limit, leave it out.

To see it all, use the wrapper in [`event-viewer/`](../event-viewer/src/main.ts), from the repo's
root: `node event-viewer/src/main.ts docs/examples/math-test.yaml`.

### Resuming

`save` gets the goal's progress, as plain JSON, each time it changes. The caller keeps
the last one, and gives it to `resolveGoal(goal, { goalDir, resume: state })` to go on.
That works after any ending, and after the program was killed.

- **The goal file is read again**, so prompts, gates and limits can be changed first.
  Steps that passed stay passed: they're matched by `id`, so don't rename them.
- **It goes on where it was.** Work that was cut off is done again, on top of what was
  there. Gates that passed aren't run again, unless the files or those gates changed.
- **Changes made by hand** in the worktree are kept, and committed first.
- **Limits keep counting.** Rounds, tokens and minutes used before still count, so a
  goal that reached a limit stops again at once: raise it in the goal file, or leave it
  out, to go on. A run that was killed isn't counted.
- **Repo instructions, instruction files and skills** are still read from the commit
  the goal started at, so the goal's own commits can't change what its agents are told.
  Ones outside the repo are read again (see "Agents and skills").
- **`setup` runs again**, and must be fine with that, as `pnpm install` is.

With `isolation: none` there's no telling what changed, so gates are always run again.

### Not built yet

- **A lock:** don't run two goals on one branch at once. (The CLI won't run the same
  goal file twice.)

## The Claude runner

An agent gets its tools and nothing else. Checked with Claude Code 2.1.347 on Windows:

- **Other tools don't exist** for the agent, rather than being denied.
- **File tools stay in the workspace**, for reading too, and can't write Claude Code's
  settings.
- **The repo can't widen an agent:** its `.claude/settings.json` (rules and hooks) and
  its MCP servers aren't loaded. Claude Code doesn't load its `CLAUDE.md` either: the
  engine gives it to the agent itself, from the commit the goal started at (see "Agents
  and skills").
- **`fetch` with sites** is checked before every fetch (`src/claude/web-hook.ts`), because the CLI
  fetches some documentation sites whatever its rules say.

What to know about `shell`:

- **Some unlisted commands still run:** Claude Code allows read-only ones, such as
  `cat`, inside the workspace.
- **A listed command isn't contained.** `pnpm test` runs whatever is in the tests,
  with your permissions. Only a real sandbox would stop that.

Tokens are counted as input, output, cache read and cache write. A stopped run reports
what was seen until then, which may be low (`complete: false`).

## The Copilot runner

An agent gets its tools and nothing else. Checked with Copilot CLI 1.0.129 on Windows; other
systems aren't tried.

- **A Copilot folder of its own** (`COPILOT_HOME`) for each session, `copilot-home` in the
  agent run's folder. So your own hooks, MCP servers, saved approvals, allowed sites and skills
  can't widen an agent, and the repo's hooks, settings and MCP servers aren't trusted. Only
  which account is signed in and your `proxyUrl` are taken from `~/.copilot`.
- **If it can't sign in,** though `copilot` can by itself, set `COPILOT_GITHUB_TOKEN`. A token
  that Copilot keeps in a plain file, not in the system's keychain, isn't copied.
- **Listed commands are exact,** and stricter than Claude Code's: read-only ones that aren't
  listed don't run either. Every command in a line has to be listed. Copilot's own rules are
  looser, so `src/copilot/hook.ts` checks each command first. A run in which one got past it fails.
- **`search`** is in Copilot's built-in GitHub server, so that's on for agents with `search`, and
  none of its other tools are there. If it's off, as an organization's policy can make it, the
  run fails and says so.
- **`fetch` with sites** is HTTPS only, and a site's subdomains need `*.example.com` too.
- **Its shell is PowerShell on Windows.** If scripts are disabled there, `pnpm` doesn't run, but
  `pnpm.cmd` does: the agent is told, and it counts as `pnpm` in a list.
- **Tokens and cost** are read from the session's log while it runs, and from Copilot's usage
  file at the end. If they can't be read, the run is stopped, since `maxTokens` and
  `maxCostUsd` couldn't be kept. That includes models from a provider of your own, which have no cost.

What's known about Copilot, Codex and others is in [`docs/other-vendors.md`](docs/other-vendors.md).
