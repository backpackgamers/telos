# telos

Runs goals with coding agents. See [README.md](README.md) for the layout and
[engine/README.md](engine/README.md) for how the engine works.

## What it's for

**Telos makes things; it doesn't operate them.** A goal ends in something that can be
judged and redone: code, a document, an answer. Acting in other apps, such as sending
email, is the job of what it builds. Don't assume that what's made is code.

## Keep it open to other vendors

Claude Code and GitHub Copilot CLI run agents today, and Codex may be added later. Don't
build others until asked. Do keep every change from making them harder to add:

- **Vendor-specific code stays behind two interfaces:** `Runner`
  (`engine/src/runner.ts`) runs an agent, and `Vendor` (`engine/src/vendors.ts`) says
  where its files are and how to read them. CLI flags, output formats, tool names and
  `.claude` paths belong in their vendor's folder, `engine/src/claude/` or
  `engine/src/copilot/`, not in `run-goal.ts`, `cli/`, `builder/` or `event-viewer/`.
- **The goal format, events and saved state are neutral.** Tools are `read`, `write`,
  `shell`, `search` and `fetch`, and the runner translates them.
- **What a vendor may not have is optional**, such as cost, turns and reopening a
  session. Code that uses it must work without it. So the usual limit is
  `maxTokens`, and a goal with `maxCostUsd` doesn't start on a vendor that can't limit cost.
- **A runner refuses what it can't enforce.** Never loosen an agent's tools to fit a
  vendor.

Plugins are the exception for now: `engine/src/plugin.ts` reads only Claude Code's format.

Before changing a runner, a vendor or either interface, read
[engine/docs/other-vendors.md](engine/docs/other-vendors.md). It has what adding a
vendor takes, and what's known about Codex and Copilot. Update it when you learn more.

## People update telos and keep what they have

`~/.telos` outlives every version. Telos upgrades its own data by itself, and never rewrites
files people wrote.

- **Files people write** (goals, agents, loops, teams, projects, `config.yaml`): new fields are
  optional, so old files keep working. A breaking change is a new `apiVersion`, and the old one
  is still read. Files are never rewritten unless the person asks. A setting that goes is
  ignored, not an error.
- **The board's database:** add a migration to the end of `MIGRATIONS` (`board/src/store.ts`),
  and never change one that's there. Test it on a database from before, with rows in it.
- **JSON that's saved** (progress, events, outcomes): old ones must still be read, so new fields
  are optional or have a default. Only if progress can't be, raise `goalState`'s `version`:
  people then have to start those goals again.
- **`telos update` gets the newest release,** a tag such as `v0.2.0` on `main`. Push first,
  then make one, only when asked: `gh release create v0.2.0 --target main --notes "..."`, with
  what changed for the people using it. The last number goes up for fixes, the middle one for
  anything new. Never move or delete a tag that's published.
- **A new step to get telos ready** after a pull goes in `cli/src/update.ts`, and in
  `scripts/setup.mjs` for new installs.
