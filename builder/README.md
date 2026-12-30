# Builder

Makes a goal file from a project, a team, a loop, a name and an objective. The engine
doesn't know about it: what it makes is a complete goal, like one written by hand.

```ts
import { buildGoal } from "@telos/builder";

const built = await buildGoal({
  project: { file: projectFile }, // each part is { file } or { text }. Every path is absolute
  team: { file: teamFile }, // who plays each role
  loop: { file: loopFile },
  name: "login-rate-limit",
  objective: { text: "Limit failed logins to 5 per minute per IP." }, // or { file }, any text file
  goalDir, // the folder you'll save it in, absolute
});
if (!built.ok) return built.errors; // [{ file, line: 9, path: "steps[0].prompt", message: "is required" }]
built.text; // the goal file. Saving it is up to you
```

**What's copied in and what isn't:** the project, team, loop and agent files are
telos's own, and the goal gets what they say. Every agent is copied in, so a vendor
agent is too, translated from its vendor's format: its instructions are written in its
file, so they come in as text. What those files point to stays a reference, with its
path from the goal's folder: instruction files, skills and plugins. The engine reads
them when the goal runs, a repo's from the commit it started at (see
[the engine's README](../engine/README.md#agents-and-skills)).

The files' fields are in [`project.yaml`](../docs/templates/project.yaml),
[`team.yaml`](../docs/templates/team.yaml), [`agent.md`](../docs/templates/agent.md) and
[`loop.yaml`](../docs/templates/loop.yaml).

- **Variables:** `${test}` in a loop or an agent becomes the project's `vars.test`, so one
  loop fits projects with different commands. One the project doesn't have is an error.
  `$${test}` stays as a plain `${test}`. The objective is never changed.
- **A team's `agents` are the loop's:** a loop says `agent: coder`, and the team's
  `agents.coder` says who that is, as in a goal. The goal gets only the agents its loop
  uses. Every one the loop names must be in the team.
- **Each one** is the agent's fields, an agent file's path (ending in `.md`,
  from the team's folder), or a plain name (letters, digits, `-` and `_`; see
  `isAgentName`). Every agent names its `runner`: there's no default. Its `instructions`
  can name Markdown files, which several agents can share.
- **Agent files** are one agent each, in Markdown: `kind: Agent` and its fields in
  frontmatter, and its instructions below. Each is read once, however many roles it plays, and is among the sources.
- **The repo's agents:** a plain name is one of telos's own, `.telos/agents/<name>.md`,
  which is an agent file like any other, or a vendor's, from the engine's
  `listRepoAgents`: in each vendor's agents folder (`.claude/agents/<name>.md`, or Copilot's
  `.github/agents/<name>.agent.md` or `<name>.md`), as it is in the repo's folder, committed or not.
  The same name in two is an error. A vendor's runs on that vendor, and its fields are translated; one telos can't enforce is an error. Each is read once, however
  many roles it plays. `repoParts(project)` lists the ones a project's goals can use,
  each usable or saying why not, and the repo's loops, in `.telos/loops`.
- **Each agent in the goal can say who it is,** as `name`, under its role. The engine
  passes it on in its events, so what shows a goal can say who did the work, not only
  which role. Where it comes from depends on how the team gives the agent:
  - **Its fields, in the team:** only a `name` written there. Without one there's none.
  - **An agent file:** the file's own `name`, or else its file's name (`code-reviewer`
    for `code-reviewer.md`).
  - **A vendor agent:** the plain name the team wrote, which is its file's name
    (`code-reviewer` for `.claude/agents/code-reviewer.md`). A `name` in its
    frontmatter isn't read: in Claude Code it helps a session choose an agent, and a
    team has already chosen.
- **Plugins** are listed by the project only. A goal's plugins are every agent's, so a
  team or an agent file that lists them is an error.
- **An agent's file as a form:** `agentFields` reads its parts, and `editAgent` and
  `editAgentTool` change one and leave the rest of the text, comments too. A page can
  import them, from `@telos/builder/agent-edit`. `loopSteps`, `editStep`, `editGate` and the
  others in `@telos/builder/loop-edit` do the same for a loop.
- **The library** (`readLibrary`, `saveLibraryFile`, `addStarterSet`) is a folder of
  agent files and loops that the board keeps. `buildGoal` looks nothing up in it.
  `libraryTemplates(runner)` is what a new agent or loop starts
  as. `starterFor` picks the runner, and says which models it has here.
  The starter set is the files in `starter/`: add one there and it's in the set. Its
  agents get the runner's name and a model of its when they're added.
- **From what a person chose:** `buildChosen` takes a title, a loop, an agent for each role
  and any limits, as the board has them. Each loop and agent is `{ library: name }` or
  `{ repo: name }`. It finds them, writes the team, and gives the goal file and its name.
- **New projects:** `inspectProjectFolder` says what's at a folder, with the test and setup
  commands its files are sure about. `prepareProject({ folder, git?, create?, test?, setup? })`
  gets it ready and gives the project's YAML: with git, each goal gets a worktree, so a folder
  that isn't a repo becomes one, and a repo with no commits gets its first. Without, goals work
  in the folder as it is. `newProject` is only the YAML.
- **A form for a project:** `projectSections` reads what a form shows, and `editProject`
  changes one value in the text, leaving the rest as it was, as `addPlugin` and
  `removePlugin` do. `checkPlugins` says what each plugin gives. All but that are also at
  `@telos/builder/project-edit`, which a page can import.
- **A project's branch:** `switchProject` puts its folder on a branch, new or not, and gives
  its file with that as `base`. `projectBranches` says what it can switch to, and
  `pushProject` pushes its `base`, for a pull request or straight to the main branch.
  `projectChanges` is what a branch has that the main one doesn't, and `deleteProjectBranch`
  deletes one, asking first if that would lose work. A goal's goes with its worktree.
- **Parts as text**, such as from a database, build the same goal as their files.
  `{ text, dir, name }`: `dir` is the folder their relative paths start from, and
  without it a relative path is an error. `name` is what errors and the goal's first
  comment call it, and defaults to `project`, `agents` or `loop`. `sources` lists only
  files.
- **Paths** start from the folder of the file they're in, and are rewritten to start from
  `goalDir`. Absolute ones stay as they are.
- **The branch** is `goals/<name>`. To use another, change it in the built goal.
  `buildChosen` makes the name from a title, such as `limit-logins`, with a number on the
  end if another goal has it, or the project's repo has its branch.
- **Errors** have a file, a line and a path where they're known. `buildErrorText` says
  one on a line, the same way for the board and the `telos` command.
- **Comments** in the shared files aren't copied.
- **The user's settings**, in `~/.telos/config.yaml`, are read here too, so the `telos`
  command and the board share them: `readConfig(dir)` gives `library`, and
  `libraryDir(dir, config)` is the library, the file's own folder unless it says
  otherwise. `setLibrary(dir, folder)` changes it. An old `defaultRunner` is ignored, and
  dropped the next time they're saved.
- **It checks the format only.** Whether the repo, agents and skills exist is for
  `resolveGoal`, or `telos check`.
