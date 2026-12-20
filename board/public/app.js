// The board's page: the goals, and the one in the URL's #, kept up to date with
// server-sent events. Everything it shows comes from the server; it decides nothing.

const $ = (selector) => document.querySelector(selector);
const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const MOTION = "/brand/motion/continuum";

/** What each status is called, and its tone. */
const STATUS = {
  new: ["New", ""],
  running: ["Running", "working"],
  waiting: ["Needs you", "waiting"],
  interrupted: ["Interrupted", "waiting"],
  passed: ["Passed", "success"],
  limit: ["Stopped at a limit", "error"],
  stopped: ["Stopped", ""],
  needs_input: ["Needs input", "waiting"],
  failed: ["Failed", "error"],
};

function status(goal) {
  const [label, tone] = STATUS[goal.status] ?? [goal.status, ""];
  const loader =
    goal.status === "running" ? "mini" : goal.status === "waiting" ? "pulse" : undefined;
  return `<span class="row">${loader ? `<img class="telos-continuum-loader" src="${MOTION}/continuum-${loader}.svg" alt="">` : ""}<span class="status ${tone}">${label}</span></span>`;
}

async function post(url, body = {}) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return res.ok ? { ok: true, ...data } : { ok: false, errors: data.errors ?? [data.error ?? `${res.status} ${res.statusText}`] };
}

// ---------- The goals ----------

let goals = [];

function renderGoals() {
  const selected = location.hash.slice(1);
  $("#goals").innerHTML = goals
    .map(
      (g) => `<li><a href="#${esc(g.id)}"${g.id === selected ? ' aria-current="true"' : ""}>
        <b>${esc(g.name)}</b>${status(g)}
        <span class="muted small">${new Date(g.createdAt).toLocaleString()}</span></a></li>`,
    )
    .join("");
}

new EventSource("/api/updates").onmessage = ({ data }) => {
  const update = JSON.parse(data);
  if (update.type === "snapshot") goals = update.goals;
  else goals = [update.goal, ...goals.filter((g) => g.id !== update.goal.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  renderGoals();
};

$("#add").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const added = await post("/api/goals", { file: form.file.value.trim() });
  $("#add-errors").innerHTML = added.ok ? "" : added.errors.map((m) => `<li>${esc(m)}</li>`).join("");
  if (added.ok) {
    form.reset();
    location.hash = added.id;
  }
});

// ---------- One goal ----------

let goal;
let stream;

function show() {
  stream?.close();
  goal = undefined;
  renderGoals();
  const id = location.hash.slice(1);
  if (!id) return;
  stream = new EventSource(`/api/goals/${encodeURIComponent(id)}/updates`);
  stream.onmessage = ({ data }) => {
    const update = JSON.parse(data);
    if (update.type === "snapshot") goal = update.goal;
    else if (update.type === "event") goal.events.push(update.event);
    else if (update.type === "stats") goal.stats = update.stats;
    else goal = { ...goal, ...update.goal, ...(!update.goal.waiting && { waiting: undefined }), ...(!update.goal.outcome && { outcome: undefined }) };
    if (update.type === "event" && !keep(update.event)) return;
    renderGoal();
  };
}
window.addEventListener("hashchange", show);
show();

/** Events shown in the log: not token counts, which only add up. */
const keep = (e) => !(e.type === "agent" && e.event.type === "tokens");

function renderGoal() {
  const g = goal;
  const canRun = !["running", "waiting", "passed"].includes(g.status);
  const stats = g.stats ?? {};
  const t = stats.tokens;
  $("#goal").innerHTML = `
    <div class="row"><h2 style="margin:0">${esc(g.name)}</h2>${status(g)}
      <span style="margin-left:auto" class="row">
        ${canRun ? `<button class="btn primary" data-do="run">${g.status === "new" ? "Run" : "Resume"}</button>` : ""}
        ${["running", "waiting"].includes(g.status) ? `<button class="btn danger" data-do="stop">Stop</button>` : ""}
      </span></div>
    <ul id="goal-errors" class="errors"></ul>
    ${waiting(g.waiting)}
    ${g.outcome ? outcome(g.outcome) : ""}
    ${t ? `<div class="numbers">
      <span><b>${(t.input + t.output + t.cacheRead + t.cacheWrite).toLocaleString()}</b>tokens</span>
      ${stats.costUsd === undefined ? "" : `<span><b>$${stats.costUsd.toFixed(2)}</b>estimated</span>`}
      <span><b>${stats.agentRuns}</b>agent runs</span>
      <span><b>${Math.round(stats.workMs / 1000)}s</b>working</span></div>` : ""}
    <div class="panel"><h3>Events</h3><div class="log">${g.events.filter(keep).map(line).join("") || '<span class="muted">None yet.</span>'}</div></div>`;
}

function waiting(w) {
  if (!w) return "";
  if (w.kind === "question") {
    return `<form class="panel ask" data-form="answer"><h3>${esc(w.agent)} asks, in ${esc(w.step)}, round ${w.round}</h3>
      <pre>${esc(w.question)}</pre>
      <textarea class="input" name="answer" required placeholder="Your answer"></textarea>
      <div class="row"><button class="btn confirm">Answer</button></div></form>`;
  }
  return `<form class="panel ask" data-form="approve"><h3>${esc(w.step)}, round ${w.round}, needs your approval</h3>
    <pre>${esc(w.summary)}</pre>
    ${w.changes.length ? `<pre class="muted">${esc(w.changes.map((c) => c.replace("\t", "  ")).join("\n"))}</pre>` : ""}
    <textarea class="input" name="feedback" placeholder="To send it back, say what should change"></textarea>
    <div class="row"><button class="btn confirm" value="approve">Approve</button><button class="btn" value="back">Send back</button></div></form>`;
}

function outcome(o) {
  return `<div class="panel"><h3>How it ended</h3>
    ${o.message ? `<pre>${esc(o.message)}</pre>` : ""}
    ${o.summary ? `<pre class="muted">${esc(o.summary)}</pre>` : ""}
    ${o.branch ? `<span class="small">Branch <code>${esc(o.branch)}</code>${o.path ? ` in <code>${esc(o.path)}</code>` : ""}</span>` : ""}</div>`;
}

function line(e) {
  const time = new Date(e.at).toLocaleTimeString([], { hour12: false });
  const type = e.type === "agent" ? `${e.agent}` : e.type;
  return `<div><time>${time}</time><span class="type">${esc(type)}</span><span class="what">${esc(describe(e))}</span></div>`;
}

function describe(e) {
  const short = (text, n = 300) => (text.length > n ? `${text.slice(0, n)}…` : text);
  switch (e.type) {
    case "goal_started": return `${e.goal}${e.resumed ? ", resumed" : ""}`;
    case "workspace_ready": return `${e.path}${e.branch ? ` on ${e.branch}` : ""}`;
    case "round_started": return `${e.step}: round ${e.round} of ${e.maxRounds}`;
    case "agent_started": return `${e.agent} (${e.role}) on ${e.model}`;
    case "agent": {
      const a = e.event;
      if (a.type === "text") return short(a.text);
      if (a.type === "tool") return `${a.name} ${short(JSON.stringify(a.input), 160)}`;
      if (a.type === "tool_result") return `${a.ok ? "→" : "✗"} ${short(a.text, 200)}`;
      return a.type;
    }
    case "agent_paused": return `${e.agent} paused`;
    case "agent_resumed": return `${e.agent} resumed`;
    case "agent_finished": return `${e.agent}: ${e.status}${e.error ? `, ${e.error}` : ""}`;
    case "command_started": return e.command;
    case "command_output": return short(e.text);
    case "command_finished": return `exit code ${e.exitCode}`;
    case "question_asked": return `${e.agent}: ${e.question}`;
    case "question_answered": return e.answer;
    case "approval_asked": return short(e.summary);
    case "approval_given": return e.approved ? "approved" : `sent back: ${e.feedback}`;
    case "gate_started": return `${e.step}: ${e.gate}`;
    case "gate_finished": return `${e.gate} ${e.passed ? "passed" : "failed"}${e.findings ? `: ${short(e.findings)}` : ""}`;
    case "commit": return e.commit;
    case "step_passed": return e.step;
    case "goal_finished": return `${e.status}${e.message ? `: ${e.message}` : ""}`;
    default: {
      const { runId, seq, at, type, ...rest } = e;
      return short(JSON.stringify(rest));
    }
  }
}

// What the buttons and forms do.
$("#goal").addEventListener("click", async (e) => {
  const action = e.target.closest("[data-do]")?.dataset.do;
  if (!action || !goal) return;
  report(await post(`/api/goals/${encodeURIComponent(goal.id)}/${action}`));
});
$("#goal").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const url = `/api/goals/${encodeURIComponent(goal.id)}/${form.dataset.form}`;
  if (form.dataset.form === "answer") return report(await post(url, { answer: form.answer.value }));
  const approved = e.submitter?.value === "approve";
  report(await post(url, approved ? { approved } : { approved, feedback: form.feedback.value }));
});
function report(done) {
  const list = $("#goal-errors");
  if (list) list.innerHTML = done.ok ? "" : done.errors.map((m) => `<li>${esc(m)}</li>`).join("");
}
