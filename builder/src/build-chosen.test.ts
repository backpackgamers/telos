import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseGoal } from "@telos/engine";
import { afterEach, beforeEach, expect, it } from "vitest";
import { addStarterSet, buildChosen, type ChosenGoal } from "./index.ts";

let dir: string;
const at = (...parts: string[]) => path.join(dir, ...parts);
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(at(file)), { recursive: true });
  writeFileSync(at(file), text);
};
beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-chosen-")));
  await addStarterSet(at("library"), "claude-code");
  write("app/.telos/loops/ours.yaml", "apiVersion: goals/v1alpha1\nkind: Loop\nsteps:\n  - id: ours\n    agent: coder\n    prompt: Do it.\n    gates: [{ type: approval }]\n");
  write("app/.claude/agents/helper.md", "---\nname: helper\ndescription: Helps.\nmodel: sonnet\ntools: Read, Edit\n---\nYou help.\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const chosen = (changes: Partial<ChosenGoal> = {}): ChosenGoal => ({
  project: { text: "apiVersion: goals/v1alpha1\nkind: Project\nworkspace: { path: ., isolation: none }\nguardrails: { maxRounds: 3 }\nvars: { test: pnpm test }\n", dir: at("app"), name: "the project" },
  library: at("library"),
  title: "Limit logins",
  used: new Set(),
  objective: "Limit them.",
  loop: { library: "approve-only" },
  roles: { coder: { library: "coder" } },
  ...changes,
});
const goalOf = async (goal: ChosenGoal) => {
  const built = await buildChosen(goal);
  const parsed = built.ok ? parseGoal(built.text) : undefined;
  if (!built.ok || !parsed?.ok) throw new Error(JSON.stringify(built));
  return { name: built.name, goal: parsed.goal };
};

it("builds from the library, or the repo, or some of each", async () => {
  expect(await goalOf(chosen())).toMatchObject({ name: "limit-logins", goal: { objective: "Limit them.", agents: { coder: { name: "coder", runner: "claude-code" } }, guardrails: { maxRounds: 3 } } });
  expect(await goalOf(chosen({ loop: { repo: "ours" }, roles: { coder: { repo: "helper" } } }))).toMatchObject({ goal: { steps: [{ id: "ours" }], agents: { coder: { name: "helper", model: "sonnet" } } } });
  expect(await goalOf(chosen({ loop: { repo: "ours" } }))).toMatchObject({ goal: { steps: [{ id: "ours" }], agents: { coder: { name: "coder" } } } });
});

it("gives it a name no other goal has, and its own limits", async () => {
  const { name, goal } = await goalOf(chosen({ used: new Set(["limit-logins"]), limits: { maxRounds: null, maxTokens: 1000 } }));
  expect(name).toBe("limit-logins-2");
  expect(goal.name).toBe("limit-logins-2");
  expect(goal.guardrails).toEqual({ maxTokens: 1000 });
});

it("says which choice is wrong", async () => {
  const wrong = async (changes: Partial<ChosenGoal>) => {
    const built = await buildChosen(chosen(changes));
    return built.ok ? [] : built.errors;
  };
  expect(await wrong({ loop: { repo: "gone" } })).toEqual(['there\'s no loop "gone" in the repo\'s .telos/loops']);
  expect(await wrong({ loop: { library: "../x" } })).toEqual(['"../x" isn\'t a library loop\'s name']);
  expect(await wrong({ roles: { coder: { library: "../x" } } })).toEqual(['"../x" isn\'t a library agent\'s name']);
  // It would be read as an agent file's path.
  expect(await wrong({ roles: { coder: { repo: "../x.md" } } })).toEqual(['"../x.md" isn\'t a repo agent\'s name']);
  expect(await wrong({ roles: {} })).toEqual([expect.stringMatching(/^approve-only\.yaml:\d+ .*"coder" isn't in the team \(the goal's team\)$/)]);
  expect(await wrong({ limits: { maxTokens: 0 } })).toEqual(["maxTokens must be at least 1"]);
});
