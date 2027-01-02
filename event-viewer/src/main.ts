// Shows a goal's events as they happen, keeps them in a file, and adds up the stats.
//
//   node event-viewer/src/main.ts my-goal.yaml       runs the goal
//   node event-viewer/src/main.ts <run id>.jsonl     only the stats, from a file it made
//
// The smallest wrapper around the engine, to copy from for a board. It can't resume
// a goal: use `telos` (cli/) for real work.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseGoal, resolveGoal, runGoal, summarize, type GoalEvent, type Usage } from "@telos/engine";

const [file] = process.argv.slice(2);
if (!file) {
  console.error("Give a goal file, or a .jsonl file of events.");
  process.exitCode = 2;
} else if (file.endsWith(".jsonl")) {
  const lines = readFileSync(file, "utf8").trim().split("\n");
  showStats(lines.map((line) => JSON.parse(line) as GoalEvent));
} else {
  await run(file);
}

async function run(goalFile: string): Promise<void> {
  const parsed = parseGoal(readFileSync(goalFile, "utf8"));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors, null, 2));
  const resolved = await resolveGoal(parsed.goal, { goalDir: path.dirname(path.resolve(goalFile)) });
  if (!resolved.ok) throw new Error(JSON.stringify(resolved.errors, null, 2));

  const folder = path.join(tmpdir(), "telos-events");
  mkdirSync(folder, { recursive: true });
  // What each agent run was told, and its skills. Kept, like the events.
  const agentRunsDir = mkdtempSync(path.join(folder, `${resolved.goal.name}-`));
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const stop = new AbortController();
  terminal.on("SIGINT", () => stop.abort());

  const events: GoalEvent[] = [];
  const result = await runGoal(resolved.goal, {
    worktreesDir: path.join(homedir(), ".telos", "worktrees"),
    agentRunsDir,
    signal: stop.signal,
    onEvent: (event) => {
      events.push(event);
      console.log(oneLine(event));
      appendFileSync(path.join(folder, `${event.runId}.jsonl`), `${JSON.stringify(event)}\n`);
    },
    answer: ({ question, signal }) => terminal.question(`\n${question}\n\nYour answer: `, { signal }),
    respond: async ({ summary, signal }) => {
      const reply = await terminal.question(`\n${summary}\n\nEnter if it's done, or reply: `, { signal });
      return reply.trim() ? { done: false, reply } : { done: true };
    },
    approve: async ({ summary, signal }) => {
      const feedback = await terminal.question(`\n${summary}\n\nEnter to approve, or say what should change: `, { signal });
      return feedback.trim() ? { approved: false, feedback } : { approved: true };
    },
  });
  terminal.close();

  showStats(events);
  if (result.message) console.log(`\n${result.message}`);
  if (result.eventError) console.log(`\nSome events were lost: ${result.eventError}`);
  console.log(`\nEvery event is in ${path.join(folder, `${events[0]?.runId}.jsonl`)}`);
  console.log(`What each agent run was told is in ${agentRunsDir}`);
}

function oneLine({ runId: _, seq, at, type, ...rest }: GoalEvent): string {
  const details = JSON.stringify(rest);
  return `${String(seq).padStart(4)}  ${at.slice(11, 19)}  ${type.padEnd(17)}  ${details.length > 150 ? `${details.slice(0, 150)}…` : details}`;
}

function showStats(events: GoalEvent[]): void {
  const stats = summarize(events);
  if (!stats) return;
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  const row = (name: string, u: Usage, gates = "") => ({
    what: name,
    "agent runs": u.agentRuns,
    tokens: u.tokens.input + u.tokens.output + u.tokens.cacheRead + u.tokens.cacheWrite,
    cached: u.tokens.cacheRead,
    "est. cost": u.costUsd === undefined ? "" : `$${u.costUsd.toFixed(4)}`,
    turns: u.turns ?? "",
    "agent time": seconds(u.agentMs),
    gates,
  });
  console.log(`\n${stats.goal}: ${stats.status}${stats.tokens.complete ? "" : " (an agent was cut off, so its numbers are low)"}`);
  console.log(`working ${seconds(stats.workMs)}, waiting for you ${seconds(stats.waitingMs)}`);
  console.log(`${stats.questions} questions, ${stats.approvals.asked} approvals (${stats.approvals.sentBack} sent back)`);

  // Who each agent is, by its role, as the events that start its runs say.
  const names = new Map(events.flatMap((e) => ((e.type === "agent_started" || e.type === "agent_resumed") && e.name ? [[e.agent, e.name] as const] : [])));
  const who = (agent: string) => (names.has(agent) ? `${names.get(agent)} as ${agent}` : agent);

  console.log("\nEach agent run, from its agent_finished event:");
  console.table(
    events.flatMap((e) => {
      if (e.type !== "agent_finished") return [];
      const { agentRun, agent, role, model, step, round, status, tokens, costUsd, turns, ms } = e;
      return {
        "agent run": agentRun,
        agent: `${who(agent)} (${role})`,
        model,
        where: `${step}, round ${round}`,
        status,
        tokens: tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite,
        cached: tokens.cacheRead,
        "est. cost": costUsd === undefined ? "" : `$${costUsd.toFixed(4)}`,
        turns: turns ?? "",
        time: seconds(ms),
      };
    }),
  );

  console.log("\nAdded up by summarize(events):");
  console.table([
    ...stats.steps.flatMap((s) => [
      ...s.rounds.map((r) => row(`${s.step}, round ${r.round}`, r, r.gates.map((g) => `${g.gate} ${g.passed ? "passed" : "failed"}`).join(", "))),
      ...s.agents.map((a) => row(`${s.step}, ${who(a.agent)} (${a.role})`, a)),
    ]),
    row("everything", stats),
  ]);
}
