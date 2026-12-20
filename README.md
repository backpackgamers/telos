# telos

Runs goals with coding agents. A goal is a YAML file: an objective, the agents, and
steps whose gates (a check, a review, or your approval) send work back until it passes.

- [`docs/templates/`](docs/templates): files to copy, with every field explained. Start with
  [`goal.yaml`](docs/templates/goal.yaml).
- [`docs/examples/`](docs/examples): small goals to run, and
  [two projects that share parts](docs/examples/shared-parts/README.md).
- [`engine/`](engine/README.md): runs goals. It has no UI, and everything else uses it.
- [`builder/`](builder/README.md): builds goal files from parts that goals share.
- `cli/`: the `telos` command.
- [`board/`](board/README.md): a localhost board that runs goals and keeps them in a
  database. Being built.
- `event-viewer/`: a much smaller alternative, which shows a goal's events and stats. Start from
  it to build another wrapper, such as a board.
- [`brand/`](brand/README.md): the logo, icons and palette, for apps such as a board.

## Set up

You need Node.js 24 or later, pnpm, Git, and the Claude Code CLI, logged in.

```sh
git clone https://github.com/backpackgamers/telos.git
cd telos
pnpm install
npm install -g ./cli
```

The last command lets you use `telos` from any folder. It links to this folder, so keep
the folder, and run the command again if you move it. To update, run `git pull` and
`pnpm install`. To uninstall, run `npm uninstall -g @telos/cli`.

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
telos --help
```

A run shows what the agents do, asks for your approval where the goal says so, and asks
you when an agent needs something only you know. It ends with what it used, and the
commands to see, merge and clean up the work. The estimated cost is what the tokens would
cost through the API, not a bill. Nothing is merged or pushed for you. **Ctrl+C** stops a run and keeps its work so far. You can change the goal file
before you resume it. Progress and worktrees are kept in `~/.telos`. Each goal's progress
is in a folder in `~/.telos/runs`, with every event in `events.jsonl` and a folder for
each agent run: what the agent was told (`prompt.md` and `instructions.md`), and the
skills it could read. It's deleted when the goal passes, unless you run it with
`--archive`: then it's moved to `~/.telos/history`, with how it ended in `result.json`.
`node event-viewer/src/main.ts <folder>/events.jsonl` adds up its stats.

### Build goals from shared parts

Writing whole goal files gets repetitive. Instead, keep the parts they share in a few
files, and build each goal from them. To see it work, try the
[example](docs/examples/shared-parts/README.md). Then copy these to start:

- [`project.yaml`](docs/templates/project.yaml): the repo, limits and house rules.
- [`agents.yaml`](docs/templates/agents.yaml): agents, for any project.
- [`agent.yaml`](docs/templates/agent.yaml): optional, one agent that agents files share.
- [`loop.yaml`](docs/templates/loop.yaml): steps and their gates, for any project.

```sh
telos build login-rate-limit --project my-app.yaml --loop loop.yaml --agents agents.yaml --objective login-rate-limit.md
telos run login-rate-limit.yaml
```

Each goal chooses its own loop and agents, so one project can have goals of different
kinds. Every agent the loop names must be in the agents file: telos doesn't use vendor
agents such as `.claude/agents`, so agents stay neutral, and reusable know-how goes in
skills. The agents file can also say which vendor runs them. If no file names a vendor,
`telos build` uses your default runner. The first build that needs a default sets it, and
`telos config default-runner <name>` changes it. It's kept in `~/.telos/config.yaml`.
Goals always say their runner, so they run the same on any machine.
`--objective` is a text file with what you want, such as Markdown. `telos build` makes a
complete goal file in the current folder, which you can edit. Later changes to the shared
files and the objective don't reach it.

### Keep agents, loops and skills in a library

A library is a folder of parts that any project can use: `agents/` (one agent per file,
as [`agent.yaml`](docs/templates/agent.yaml)), `loops/` and `skills/` (each a folder with
a `SKILL.md`). It's `~/.telos/library` unless `telos config library <folder>` says
otherwise. Keep it in a folder you sync, or `git init` inside it.

A plain name, with no slash or dot, means the library's: `--loop build-and-review` is
`loops/build-and-review.yaml`, and `coder: platform-engineer` in an agents file is
`agents/platform-engineer.yaml`. The goal gets a copy of each, as with files. The
library's skills are `library:<name>`, after the folder's name, and in a library agent a
plain skill name that the library has means the library's. When an agent uses one, the
library is added to the goal's plugins, by its absolute path. Each agent still gets
only the skills it lists.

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
real Claude Code CLI, which uses some tokens.
