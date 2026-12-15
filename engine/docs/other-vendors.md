# Notes for other vendors

Only `claude-code` is built. These notes are for adding another one later. The
paths come from vendor docs read on 2026-12-14, so check them again first.

## What adding a vendor takes

1. **A row in `VENDORS`** (`src/vendors.ts`): its folders, its agent file
   extension, and a function that reads an agent file.
2. **A runner** (`src/runner.ts` has the interface): starts the CLI, reads its output,
   and translates and enforces tools.
3. **Real tests** like `real/claude.test.ts`. They found a site limit the Claude CLI
   doesn't enforce, which its docs wouldn't have shown.

Skills need nothing: their text goes in the agent's instructions for any vendor.

Nothing in a goal's steps changes. Agent files aren't converted between vendors, so
a repo needs one in each vendor's folder.

## Where things are

| | Claude Code | Codex | Copilot CLI |
|---|---|---|---|
| Agents | `.claude/agents/*.md` | `.codex/agents/*.toml` | Not confirmed |
| Instructions | Text after the frontmatter | `developer_instructions` | Text after the frontmatter |
| Tools in the agent file | `tools` | None documented | `tools` |
| Skills | `.claude/skills/` | `.agents/skills/` | `.github/skills/`, `.claude/skills/` or `.agents/skills/` |

Every vendor's skill is a folder; Claude Code and Codex document a `SKILL.md` in it.

## Plugins

- **Copilot** reads Claude's manifest (`.claude-plugin/plugin.json`), as one of
  several places it looks. Its plugin agents must be named `*.agent.md`, where
  Claude reads any `.md`. A `helper.agent.md` may therefore suit both: not tested.
- **Copilot** documents installing a local plugin (`copilot plugin install ./x`).
  No flag for loading one for a single session was found.
- **Codex** has plugins with skills. Its docs don't mention agents in them, and the
  manifest's location wasn't found.

## Open questions

- **Codex tools:** it uses sandbox modes, not a list of tools. Can it enforce a
  scoped `shell`, such as `pnpm *` only? Test the real CLI. If not, the runner must
  refuse those agents.
- **Codex limits:** GroundCTRL's notes (Codex 0.172.0) say it reports tokens but
  not cost. That's why guardrails count tokens.
