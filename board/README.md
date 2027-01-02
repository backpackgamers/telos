# Board

A localhost app that runs goals with the engine, in its own process, and keeps them in
SQLite. The plan is in [`docs/board-design.md`](../docs/board-design.md).

```sh
telos board   # http://localhost:4625, or give --port
```

It opens the browser, unless you give `--no-open`, and builds the page if it hasn't been
since its code last changed.

To work on the board, run `pnpm --filter @telos/board dev` instead. It runs two
scripts side by side: `dev:page`, Vite serving the page on http://localhost:4626 and
reloading it as you change it, and `dev:board`, the board, which
`src/dev.ts` restarts when its code, or the engine's, builder's or git's, changes. A restart stops the
goals that are running, as stopping the board does: Resume goes on with them. The
board's own address (4625) sends you to 4626, so you never see an old build by mistake.
Stop a board that's running already first: there's one port for it.

A **project** is a folder, one that's there or a new one. With git, each goal gets a worktree,
branched from the branch the repo is on, and a folder that isn't a repo can become one when it's
added. Without git, goals work in the folder as it is. Its settings are a Project
file, the builder's format, edited as YAML. A **goal** keeps its choices (a title, an
objective, a loop from the library or the repo, an agent for each of the loop's roles, and any
limits it has instead of the project's) while it's in Backlog or Ready. Moving it to Ready starts it: the builder makes its goal file
then, and from then on it runs that file, so later changes to the project or the
library don't reach it. **YAML**, in its window, shows that file, or before it starts, the one it would run. Once it has,
**Goal** shows what the file says: the objective, each step's prompt and gates, and each agent's
model, tools and instructions, and its limits. **New goal from this**, there,
puts a goal with the same choices in Backlog and opens it, to try again with something changed.
**Run** shows what happened: how it ended, what it has used, and each round. Its column follows from what it does: In Progress, Needs You (a
question, a reply, an approval, a limit it ran out of, or a failure), Complete, or Stopped (you
stopped it).

**Overview**, at the top, is every project at once: the goals that need you, longest wait first
with questions, replies and approvals before the rest; those that are running; and those that finished in
the last 3 days, with what the agent said and what they used. Its badge counts the ones that
need you, and so does the browser tab's title, within a minute or so when you're in another tab.

**Search** finds goals in one project or all of them by their titles, objectives and results,
with words that start with what you type. That includes finished goals that have left the board.

**Settings** has the library's agents and loops, each as a form or its text; General, below; and Doctor: git and each vendor, whether it's installed, who
it's signed in as, its plan, and what to do if one isn't ready, as `telos doctor` says. The
header says so when no goal can run. A goal whose vendors, models or git aren't ready
stays in Ready and says why, so its agents can still be changed.

**General** has the library's folder, as `telos config library` sets it, and how long finished goals stay on
the board. **Back up now** copies the database into a folder, by default `~/.telos/backups`, and
is safe while goals run. Those copies are never cleared away. To go back to one, stop the
board, then put it in place of `~/.telos/board.db`, and delete `board.db-wal` and `board.db-shm` if
they're there.

## How it's built

- **`src/board.ts`, `Board`:** projects, the library and goals. What a file means is
  the builder's: the library is read and checked with `readLibrary`, and goals are made
  with `buildGoal`. What a goal does is the engine's: the board runs it with `runGoal`,
  waits for a person when the engine asks, and works out a status and a column from
  whether it's running, waiting, or how it ended. Tests drive it with a fake runner.
- **Git is `@telos/git`'s:** whether a folder is a repo, whether a branch name is free,
  what a goal's branch changed, and merging or pushing it. Switching a project's branch
  is the builder's, since it changes the project file too.
- **`src/store.ts`, `Store`:** the database, `~/.telos/board.db`, through `node:sqlite`.
  Projects; goals, with their choices and then the goal file they run, which is never
  changed; their events, in order, as JSON; and the last progress to resume from.
  The board's own settings too: how long finished goals stay, and where backups go.
  `PRAGMA user_version` counts the migrations that have run. The database is copied to
  `~/.telos/backups` before new ones, and the last three of those copies are kept.
- **`src/server.ts`:** the page, a JSON API over `Board`, and server-sent
  events. A goal's stream starts with the goal as it is, so nothing falls between.
- **`web/`:** the page, in React, which Vite builds into `dist/`. It shows what the
  server sends, and decides nothing: what's wrong with a file is the builder's to say,
  and a goal's column and status are the board's. `web/src/rounds.ts` lays a goal's
  events out as rounds and log lines, only for showing. The page shares the server's
  types (`import type`), and has its own `tsconfig.json`.

Each goal's agent runs get a folder in `~/.telos/runs/board/<goal id>`, deleted once the goal is
complete or deleted: what the agents were told is in its events. Worktrees go in
`~/.telos/worktrees`, as with the `telos` command. Settings and the library are the
command's too: `~/.telos/config.yaml`.

## Limits, and going on past one

A project's guardrails are what each goal starts with, not a total for the project. Before a
goal starts, its form can change any of them for that goal. Those it doesn't change follow
the project until it starts.

What a goal has used keeps counting when it's resumed, so a goal that stopped at a
limit stops again at once. Raise or clear it first: **Change** beside Limits on its **Goal** tab, which is
there while the goal isn't running, writes the new numbers into the goal's kept file.
Then **Resume**. An empty one is no limit. Work you send back counts as a round like any
other, so in a step's last one, the goal stops at its limit and keeps your feedback.

## Moving goals

Drag a card to say what happens to its goal:

- **Ready** starts it, or resumes it from Stopped.
- **Stopped** stops it, or sets aside one that needs you. It can still be resumed.
- **Complete** ends one that needs you or is stopped, as it is and for good: its work can
  be merged, but it can't be resumed. **End goal** in its window does the same. The card
  says "Ended", not "Passed". If its worktree has changes that aren't committed,
  it asks whether to commit them first, since merging would miss them.

## Merging, and pull requests

A goal's **Workspace** tab says which folder it works in, while that's there, and **Folder**
and **Terminal** open it on this computer, to try the work. On Linux there's only **Folder**, which needs `xdg-open`.

Below that is what it changed on its branch, with diffs. Once it's
complete, **Merge into** merges the branch into its base, in the project's own folder.
The folder must have the base checked out and no uncommitted changes, so the merge
can't mix with your work. A conflict is aborted, leaving the folder as it was, and
names the files. Merging pushes nothing.

It asks first, and deletes the branch and its worktree too once it's merged, unless you untick
that, such as to try the work there. If the worktree has changes that aren't committed, or
another goal that started from the branch isn't merged into it, the branch stays and the page
says why.

To work with an agent, use a loop with an interactive step, such as the starter loop
`work-together`: each time the agent finishes, you see what it said and changed. **Reply** sends it
on, in the same session. **Done** goes to the gates without running it again. If a gate fails, the
agent works on that and then comes back to you.

To see what one round changed, click its work under the goal's rounds and open **Changes**. An
approval shows the diffs it's for: the whole step's, or only its last round's. The board
reads them from git. After a branch is deleted without being merged, git still has them for a
while, but not for good.

**Delete branch** deletes a complete goal's branch and its worktree, on this computer only.
It asks again if commits are on no other
branch, here or pushed, or the worktree has changes that aren't committed, and says how to
bring the branch back. If a program has the worktree open, nothing is deleted.

Cards in Complete show what's left to clean up: a merge icon while the branch has work its
base doesn't, or a branch icon while there's only the branch to delete. A goal
leaves the board 7 days after it last did anything, or as long as **Settings** says, even if it still has its branch, which
the project's settings list. **Show older**, under the
column, brings those back. The newest are on top, by when they last did anything.

**Delete**, at the top of a goal's window, deletes the goal from the board, and its branch and
worktree too unless you untick that. A running goal has to be stopped first.

Where changes to the base need a pull request, **Push branch** pushes the goal's branch
instead, and links to the page to open one on GitHub. It never forces.

To put several goals in one pull request, make a branch for them in the project's
**Branches** tab. It starts from the repo's default branch unless you choose another. **Create and
switch** checks it out in the project folder and sets `base` in the
project file, so new goals start from it and merge into it. The top of the **Workspace** tab shows it. It also counts the
passed goals still to be merged into it. **Push branch** there, highlighted
when there are changes to push, pushes it with the goals
merged so far, as one commit if you choose.

The project's other settings are forms over its project file, which the **YAML** tab shows as text: one draft,
saved together. A form changes only its own value in the text. **Plugins** says which
skills each folder gives, or why it can't be used.

The **Branches** tab lists the project's branches, with each goal's under the branch it
started from, and what it still has to merge: the merge icon does that, as **Merge into** does, once the goal is
complete and the project's folder is on that branch. The others are listed on their own, since git
doesn't keep where a branch started. A goal's branch can be deleted once the goal is
complete. **Changes** shows what a goal's branch has that its base doesn't, or what another
has that the main branch doesn't, and **Delete** deletes it on this computer, not on the remote.
It asks again if work would be lost, and says how to bring the branch back.

Goals can start from `main` too. Once some are merged into it here, there are two ways to push
them. **Push main** pushes it straight to the remote's `main`, as it is and never forced. Where
changes to `main` need a pull request, the remote refuses that, and **Move to a branch**, at the top of the **Workspace** tab, moves every commit on it
that wasn't pushed to a new branch, and puts `main` back to where the remote's was when git last
fetched. New goals then start from the new branch, those not merged yet merge into it, and
**Push branch** pushes it. Moving is only offered when there's something to move.

## Only for this machine

Agents run commands with your permissions, so anything that can reach the board can
too. It listens on 127.0.0.1 only, refuses requests whose `Host` isn't localhost (which
a web page could use to reach it), and takes changes only as JSON from its own page's
origin.
