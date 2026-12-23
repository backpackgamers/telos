// `npm run setup`, once after cloning: installs what telos needs, and the `telos` command.
// Plain JavaScript with only Node.js's own modules, since nothing is installed yet.
// Safe to run again. `telos update` does the rest from then on: see cli/src/update.ts.
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const shell = (command, stdio = "inherit") => spawnSync(command, { cwd: root, shell: true, stdio }).status === 0;
const step = (says, command) => {
  console.log(`\n${says}`);
  if (shell(command)) return;
  console.error(`\n${command} failed. Once that's fixed, run npm run setup again.`);
  process.exit(1);
};

if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error(`telos needs Node.js 24 or later, and this is ${process.versions.node}: https://nodejs.org`);
  process.exit(1);
}
if (!shell("pnpm --version", "ignore")) step("Installing pnpm", "npm install -g pnpm");
step("Installing what telos needs", "pnpm install --frozen-lockfile");
step("Adding the telos command", "npm install -g ./cli");
step("Building the board's page", "pnpm --filter @telos/board build");

console.log("\nIs this computer ready to run goals?\n");
spawnSync(process.execPath, [path.join(root, "cli/src/main.ts"), "doctor"], { stdio: "inherit" });
console.log("\ntelos is installed. Next: telos board, or telos --help");
