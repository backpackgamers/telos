# Builder

Makes a goal file from a project, agents, a loop, a name and an objective. The engine
doesn't know about it: what it makes is a complete goal, like one written by hand.

```ts
import { buildGoal } from "@telos/builder";

const built = await buildGoal({
  project: { file: projectFile }, // each part is { file } or { text }. Every path is absolute
  agents: { file: agentsFile },
  loop: { library: "build-and-review" }, // or a part. The library's loops/build-and-review.yaml
  name: "login-rate-limit",
  objective: { text: "Limit failed logins to 5 per minute per IP." }, // or { file }, any text file
  goalDir, // the folder you'll save it in, absolute
  defaultRunner, // optional: when no file names a runner, e.g. from the user's settings
  library, // optional: a folder with agents/, loops/ and skills/, absolute
});
if (!built.ok) return built.errors; // [{ file, line: 9, path: "steps[0].prompt", message: "is required" }]
built.text; // the goal file. Saving it is up to you
```

The files' fields are in [`project.yaml`](../docs/templates/project.yaml),
[`agents.yaml`](../docs/templates/agents.yaml), [`agent.yaml`](../docs/templates/agent.yaml) and
[`loop.yaml`](../docs/templates/loop.yaml).

- **Variables:** `${test}` in a loop or an agent becomes the project's `vars.test`, so one
  loop fits projects with different commands. One the project doesn't have is an error.
  `$${test}` stays as a plain `${test}`. The objective is never changed.
- **Agents are roles:** a loop says `coder`, and the agents file says who that is. The goal
  gets only the agents its loop uses. Every one the loop names must be in the file, since
  agents aren't looked up anywhere else.
- **Agent files** hold one agent each. An agents file names one as a role's value, such
  as `coder: ./team/coder.yaml`, a path from its folder. The goal gets a copy, as it
  is, with the project's vars filled in, and lists the file among its sources. It runs on its own `runner`, or else the
  agents file's, or else `defaultRunner`.
- **The runner** comes from the agents file, or else `defaultRunner`, and the goal always
  states it. With neither, an agent with no runner of its own is an error that says
  `noRunner`, so a caller can ask for a default and build again.
- **Plugins** can be listed by the project, the agents file or both. The goal gets them all,
  so a shared agents file can bring the plugins whose skills its agents use.
- **The library:** a plain name (letters, digits, `-` and `_`; see `isLibraryName`) is
  looked up there. `{ library: name }` is `loops/<name>.yaml`, and `<role>: <name>` in an
  agents file is `agents/<name>.yaml`. When an agent in the goal uses one of its skills,
  the library is added to the goal's plugins, by its absolute path, and must be one the
  engine can load. Its skills are
  `<plugin>:<skill>`, where the plugin's name is the folder's, as the engine names it. In a
  library agent, a plain skill name the library has becomes `<plugin>:<skill>`; others
  stay as they are, for the repo's. A library folder that isn't there is an empty one.
- **Parts as text**, such as from a database, build the same goal as their files.
  `{ text, dir, name }`: `dir` is the folder their relative paths start from, and
  without it a relative path is an error. `name` is what errors and the goal's first
  comment call it, and defaults to `project`, `agents` or `loop`. `sources` lists only
  files.
- **Paths** start from the folder of the file they're in, and are rewritten to start from
  `goalDir`. Absolute ones stay as they are.
- **The branch** is `goals/<name>`. To use another, change it in the built goal.
- **Comments** in the shared files aren't copied.
- **The user's settings**, in `~/.telos/config.yaml`, are read here too, so the `telos`
  command and the board share them: `readConfig(dir)` gives `defaultRunner` and
  `library`, and `libraryDir(dir, config)` is the library, `library` beside the file
  unless it says otherwise. `saveConfig` writes them.
- **It checks the format only.** Whether the repo, agents and skills exist is for
  `resolveGoal`, or `telos check`.
