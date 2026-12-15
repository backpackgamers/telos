# Goals

Runs goals with coding agents. A goal is a YAML file: an objective, the agents, and
steps whose gates (a check, a review, or your approval) send work back until it passes.

- [`docs/goal-template.yaml`](docs/goal-template.yaml): a goal file, with every field explained.
- [`engine/`](engine/README.md): runs goals. It has no UI, and everything else uses it.
- `cli/`: the `goals` command.
- `events/`: a much smaller alternative, which shows a goal's events and stats. Start from
  it to build another wrapper, such as a board.

## Set up

You need Node.js 24 or later, pnpm, Git, and the Claude Code CLI, logged in.

```sh
pnpm install
```

Then put `cli/bin` on your PATH, to use `goals` from any folder. In PowerShell, for the
current window only:

```powershell
$env:Path += ";D:\develop\goals\cli\bin"
```

## Use it

```sh
goals check my-goal.yaml   # is it right? Uses no tokens
goals run my-goal.yaml     # run it
goals resume my-goal.yaml  # go on after it stopped, failed or reached a limit
goals --help
```

A run shows what the agents do, asks for your approval where the goal says so, and asks
you when an agent needs something only you know. It ends with the commands to see, merge and clean up the work. Nothing is merged or pushed
for you. **Ctrl+C** stops a run and keeps its work so far. You can change the goal file
before you resume it. Progress and worktrees are kept in `~/.goals`.

To see every event and the stats of each agent run instead, from this folder:

```sh
node events/src/main.ts my-goal.yaml
```

It keeps the events in a file, and can show the stats again from that. It can't resume.

Agents run commands on this machine with your permissions, so only run goals, plugins
and repos you trust. What limits them is in the [engine's README](engine/README.md).

## Work on it

`pnpm check` runs the type checks and tests. `pnpm test:real` also tests against the
real Claude Code CLI, which uses some tokens.
