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
  `.claude` paths belong in their vendor's implementation, not in `run-goal.ts`, `cli/`,
  `builder/` or `event-viewer/`.
- **The goal format, events and saved state are neutral.** Tools are `read`, `edit`,
  `shell`, `search` and `fetch`, and the runner translates them.
- **What a vendor may not have is optional**, such as cost, turns and reopening a
  session. Code that uses it must work without it. Limits count tokens, not cost, for
  this reason.
- **A runner refuses what it can't enforce.** Never loosen an agent's tools to fit a
  vendor.

Plugins are the exception for now: `engine/src/plugin.ts` reads only Claude Code's format.

Before changing a runner, a vendor or either interface, read
[engine/docs/other-vendors.md](engine/docs/other-vendors.md). It has what adding a
vendor takes, and what's known about Codex and Copilot. Update it when you learn more.
