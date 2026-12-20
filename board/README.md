# Board

A localhost app that runs goals with the engine, in its own process, and keeps them in
SQLite. The plan is in [`docs/board-design.md`](../docs/board-design.md), and the screens
it's heading for are in [`docs/board-mockups/`](../docs/board-mockups/index.html).

```sh
pnpm --filter @telos/board start   # http://localhost:4380, or set TELOS_BOARD_PORT
```

So far it's the first slice: add a goal file, run it, and watch its events live. It
asks you its questions and approvals, stops, and resumes, also after the board was
stopped while a goal ran. Projects, the library, building goals and the columns come
next.

## How it's built

- **`src/board.ts`, `Board`:** runs goals with `runGoal`, and keeps what it's told.
  Everything a goal does is the engine's: the board waits for a person when the engine
  asks, and works out a status from whether the goal is running, waiting, or how it
  ended. Tests drive it with a fake runner.
- **`src/store.ts`, `Store`:** the database, `~/.telos/board.db`, through `node:sqlite`.
  Goals with the goal file they run, which is never changed; their events, in order, as
  JSON; and the last progress to resume from. `PRAGMA user_version` counts the
  migrations that have run.
- **`src/server.ts`:** the page, `/brand/`, a JSON API over `Board`, and server-sent
  events. A goal's stream starts with the goal as it is, so nothing falls between.
- **`public/`:** the page, plain HTML and JavaScript with no build step. It shows what
  the server sends, and decides nothing.

Each goal's agent runs get a folder in `~/.telos/work/<goal id>`, and worktrees go in
`~/.telos/worktrees`, as with the `telos` command.

## Only for this machine

Agents run commands with your permissions, so anything that can reach the board can
too. It listens on 127.0.0.1 only, refuses requests whose `Host` isn't localhost (which
a web page could use to reach it), and takes changes only as JSON from its own page's
origin.
