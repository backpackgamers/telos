# Builder

Makes a goal file from a project, agents, a loop, a name and an objective. The engine
doesn't know about it: what it makes is a complete goal, like one written by hand.

```ts
import { buildGoal } from "@telos/builder";

const built = await buildGoal({
  project, // these three are files. Every path is absolute
  agents, // optional: instead of the ones the project names
  loop, // optional, likewise
  name: "login-rate-limit",
  objective: "Limit failed logins to 5 per minute per IP.", // or { file }, any text file
  goalDir, // the folder you'll save it in, absolute
});
if (!built.ok) return built.errors; // [{ file, line: 9, path: "steps[0].prompt", message: "is required" }]
built.text; // the goal file. Saving it is up to you
```

The files' fields are in [`project.yaml`](../docs/templates/project.yaml),
[`agents.yaml`](../docs/templates/agents.yaml) and
[`loop.yaml`](../docs/templates/loop.yaml).

- **Variables:** `${test}` in a loop or an agent becomes the project's `vars.test`, so one
  loop fits projects with different commands. One the project doesn't have is an error.
  `$${test}` stays as a plain `${test}`. The objective is never changed.
- **Agents are roles:** a loop says `coder`, and the agents file says who that is. The goal
  gets only the agents its loop uses. One that isn't in the file is left for the engine to
  find, in the repo or a plugin.
- **Plugins** can be listed by the project, the agents file or both. The goal gets them all,
  so a shared agents file can bring the plugins its agents need.
- **Paths** start from the folder of the file they're in, and are rewritten to start from
  `goalDir`. Absolute ones stay as they are.
- **The branch** is `goals/<name>`. To use another, change it in the built goal.
- **Comments** in the shared files aren't copied.
- **It checks the format only.** Whether the repo, agents and skills exist is for
  `resolveGoal`, or `telos check`.
