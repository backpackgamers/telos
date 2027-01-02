# telos

Runs goals with coding agents. A goal is a YAML file: an objective, the agents, and
steps whose gates (a check, a review, or your approval) send work back until it passes.

- [`docs/templates/`](docs/templates): files to copy, with every field explained. Start with
  [`goal.yaml`](docs/templates/goal.yaml).
- [`docs/examples/`](docs/examples): small goals to run, and
  [two projects that share parts](docs/examples/shared-parts/README.md).
- [`engine/`](engine/README.md): runs goals. It has no UI, and everything else uses it.
- [`git/`](git/README.md): all the git telos does: a goal's worktree and commits, files
  as a commit has them, and a goal's branch's changes, merge and push.
- [`builder/`](builder/README.md): builds goal files from parts that goals share.
- `cli/`: the `telos` command.
- [`board/`](board/README.md): a localhost board that runs goals and keeps them in a
  database. Being built.
- `event-viewer/`: a much smaller alternative, which shows a goal's events and stats. Start from
  it to build another wrapper, such as a board.

## Set up

You need Node.js 24 or later, Git, and the CLI of each vendor your agents use, logged
in: Claude Code (`runner: claude-code`) or GitHub Copilot CLI (`runner: copilot`). Git needs
a name and email for commits. `telos doctor` checks all of it, without using tokens.

It's used on Windows, and has run goals with both vendors on Linux, on a Raspberry Pi.
It's written for a Mac too, but hasn't been tried on one.

```sh
git clone --branch v0.3.0 https://github.com/backpackgamers/telos.git
cd telos
npm run setup
```

That's one release: use the newest from the
[releases](https://github.com/backpackgamers/telos/releases). Without `--branch v0.3.0` you
get the newest code, released or not.

Setup installs what telos needs, with pnpm if you don't have it, and the `telos` command, which
works from any folder. It links to this folder, so keep the folder, and run it again if you
move it. To uninstall, run `npm uninstall -g @telos/cli`. On a Mac or Linux, don't
use `sudo`: if npm's folder for commands belongs to the system, setup puts them in `~/.local/bin`
instead, and says so. Then uninstall with `npm uninstall -g --prefix ~/.local @telos/cli`.

**To update,** stop the board and run `telos update`. It gets the newest release, installs what
it needs, builds the board's page and runs `telos doctor`. `telos update --latest` gets the
newest code instead, and `telos --version` says what you have. It only goes forward: with
newer code than the newest release, you keep it. What's yours in `~/.telos` stays:

- **Your agents, loops and settings** are never changed.
- **The board's database** is upgraded when the board next starts. A copy from before goes in
  `~/.telos/backups`, which keeps the last three. To go back, stop the board, run
  `git checkout v0.3.0` (the release you want) and `npm run setup` in telos's folder, and put a
  copy in place of `board.db`, deleting `board.db-wal` and `board.db-shm`.
- **Goals that are partway** can be resumed. If a new telos can't read their progress, it says
  so, and they have to be started again.

If PowerShell says that running scripts is disabled, use `telos.cmd` instead of `telos`, or
allow local scripts for your user:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

## Use it

```sh
telos check my-goal.yaml   # is it right? Uses no tokens
telos run my-goal.yaml     # run it
telos resume my-goal.yaml  # go on after it stopped, failed or reached a limit
telos changes my-goal.yaml # what its branch changed. Add --diff for the diffs
telos merge my-goal.yaml   # once it passed: merge its branch into its base
telos push my-goal.yaml    # or push it, for a pull request
telos --help
```

A run shows what the agents do, asks for your approval where the goal says so, and asks
you when an agent needs something only you know, or, in an interactive step, for a reply each time
it finishes. It ends with what it used, and the
commands to see, merge and push the work. The estimated cost is what the tokens would
cost through the API, not a bill. Nothing is merged or pushed until you say so. **Ctrl+C** stops a run and keeps its work so far. You can change the goal file
before you resume it. Progress and worktrees are kept in `~/.telos`. Each goal's progress
is in a folder in `~/.telos/runs/cli`, with every event in `events.jsonl` and a folder for
each agent run: what the agent was told (`prompt.md` and `instructions.md`), and the
skills it could read. It's deleted when the goal passes, unless you run it with
`--archive`: then it's moved to `~/.telos/history`, with how it ended in `result.json`.
`node event-viewer/src/main.ts <folder>/events.jsonl` adds up its stats.

### The board

`telos board` opens a page on your computer to run goals from, and to answer and approve
them. Ctrl+C stops it. See [`board/`](board/README.md).

### Build goals from shared parts

Writing whole goal files gets repetitive. Instead, keep the parts they share in a few
files, and build each goal from them. To see it work, try the
[example](docs/examples/shared-parts/README.md). Then copy these to start:

- [`project.yaml`](docs/templates/project.yaml): the repo, limits and house rules.
- [`team.yaml`](docs/templates/team.yaml): who plays each role, for any project.
- [`agent.md`](docs/templates/agent.md): one agent, which teams can share.
- [`loop.yaml`](docs/templates/loop.yaml): steps and their gates, for any project.

```sh
telos build login-rate-limit --project my-app.yaml --loop loop.yaml --team team.yaml --objective login-rate-limit.md
telos run login-rate-limit.yaml
```

Each goal chooses its own loop and team, so one project can have goals of different
kinds. A loop names its agents by role, such as `agent: coder`, and the team's `agents`
says who each one is, in one of three ways:

- **Defined there,** with its fields. Its `instructions` can be the path of a Markdown
  file, such as `./coder.md`, so several agents can share them.
- **An agent file's path,** ending in `.md`, such as `./reviewer.md`: one agent in a
  file of its own, which several teams can share. It's Markdown: the agent's fields are
  its frontmatter, between `---` lines, and its instructions are below.
- **A plain name** is one of the repo's own agents, as it is in the repo's folder, committed
  or not: `reviewer: code-reviewer` is `.telos/agents/code-reviewer.md`, an agent file
  as above, or a vendor's, `.claude/agents/code-reviewer.md` or
  `.github/agents/code-reviewer.agent.md` for Copilot. A vendor's tools are translated to telos's, and one that telos can't enforce, such as an MCP server or
  a hook, is refused. A name is never looked up anywhere else.

Every agent names the vendor that runs it, its `runner`, so agents of different vendors
can work on one goal. A vendor agent's runner is the vendor whose folder it's in. Goals
copy in every agent, so they run the same on any machine. Plugins are listed by the
project only, since every agent of a goal gets them.
`--objective` is a text file with what you want, such as Markdown. `telos build` makes a
complete goal file in the current folder, which you can edit. Later changes to the shared
files and the objective don't reach it.

### Keep agents and loops in a library

A library is a folder of parts that any project can use: `agents/`, one agent to a file,
and `loops/`. They're in `~/.telos` unless `telos config library <folder>` says
otherwise, such as a folder you sync or a git repo. The board keeps it, and a goal there
chooses each role's agent from it.

Its files are named by path, like any other: a team's `coder: ~/.telos/agents/coder.md`,
and `--loop ~/.telos/loops/build-and-review.yaml`. `~` is your home folder.
A repo can have its own too, in `.telos/agents` and `.telos/loops`, which its goals on the
board can choose. Skills aren't kept in a library: a repo has its own, and a plugin brings others.

In the goal, a relative path from the shared files starts from the goal's folder,
and an absolute path is kept as it is. Use relative paths when goals stay beside
the files they point to, such as in the same repo: they keep working when the
whole tree is cloned or moved. Use absolute paths when goals will be moved on
their own.

### See the events

To see every event and the stats of each agent run instead, from this folder:

```sh
node event-viewer/src/main.ts my-goal.yaml
```

It keeps the events in a file, and can show the stats again from that. It can't resume.

Agents run commands on this machine with your permissions, so only run goals, plugins
and repos you trust. What limits them is in the [engine's README](engine/README.md).

## Work on it

`pnpm check` runs the type checks and tests. `pnpm test:real` also tests against the
real Claude Code and Copilot CLIs, which uses some tokens.
