// Makes the two sample apps in apps/. Each is a Git repo of its own, because a goal's
// worktree needs one. Leaves apps that are already there alone.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const APPS = {
  calculator: {
    "calculator.mjs": `export const add = (a, b) => a + b;
`,
    "check.mjs": `import assert from "node:assert/strict";
import { add } from "./calculator.mjs";

assert.equal(add(1, 2), 3);
console.log("ok");
`,
  },
  greeter: {
    "greeter.mjs": `export const hello = (name) => \`Hello, \${name}!\`;
`,
    "greeter.test.mjs": `import assert from "node:assert/strict";
import { test } from "node:test";
import { hello } from "./greeter.mjs";

test("says hello", () => assert.equal(hello("Ada"), "Hello, Ada!"));
`,
  },
};

for (const [name, files] of Object.entries(APPS)) {
  const dir = path.join(import.meta.dirname, "apps", name);
  if (existsSync(dir)) {
    console.log(`apps/${name} is there already`);
    continue;
  }
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text);
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-b", "main");
  git("add", ".");
  git("-c", "user.name=Example", "-c", "user.email=example@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "First version");
  console.log(`Made apps/${name}`);
}
