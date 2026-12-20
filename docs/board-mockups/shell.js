// Mockup shell: the header, the board behind goal windows, tabs, the theme switch,
// and the bar that moves between mockups. Not how the app would be built.

const BRAND = "../../brand";

const PAGES = [
  ["board.html", "Board"],
  ["goal-new.html", "New goal"],
  ["goal-running.html", "Goal: running"],
  ["goal-question.html", "Goal: a question"],
  ["goal-approval.html", "Goal: an approval"],
  ["goal-limit.html", "Goal: stopped at a limit"],
  ["goal-complete.html", "Goal: complete, merge"],
  ["waiting.html", "Waiting on you"],
  ["search.html", "Search"],
  ["project.html", "Project"],
  ["library-agents.html", "Library: agents"],
  ["library-loops.html", "Library: loops"],
  ["library-skills.html", "Library: skills"],
  ["settings.html", "Settings"],
  ["welcome.html", "First start"],
];

const ICONS = {
  board: '<path d="M3 4h5v16H3zM10 4h5v10h-5zM17 4h4v7h-4z"/>',
  bell: '<path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20h4"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
  library: '<path d="M4 4h4v16H4zM10 4h4v16h-4zM16 5l3.5-1 3 15.5-3.5 1z"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
  moon: '<path d="M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
};
const icon = (name) =>
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

// The board everyone sees: one project's goals.
const GOALS = [
  { id: "g7", col: "backlog", title: "Export reports as CSV", loop: "build-and-review", agents: "platform-engineer" },
  { id: "g8", col: "backlog", title: "Dark mode for the settings page", loop: "build-and-review", agents: "frontend-dev", err: 'Agent "frontend-dev" isn\'t in the library' },
  { id: "g6", col: "ready", title: "Limit login attempts", loop: "build-and-review", agents: "platform-engineer" },
  { id: "g5", col: "progress", title: "Paginate the audit log", loop: "build-and-review", now: "Round 2 of 3 · build · code-reviewer reviewing", tone: "reviewing", tokens: 38 },
  { id: "g4", col: "progress", title: "Retry failed webhooks", loop: "build-test", now: "Round 1 of 3 · build · platform-engineer working", tone: "working", tokens: 12 },
  { id: "g3", col: "input", title: "Rename the billing tables", loop: "build-and-review", wait: "platform-engineer asks a question", tone: "waiting" },
  { id: "g9", col: "input", title: "Add a health check endpoint", loop: "ship", wait: "Waiting for your approval", tone: "waiting" },
  { id: "g10", col: "input", title: "Cache the pricing lookup", loop: "build-and-review", wait: "Stopped at maxTokens", tone: "error" },
  { id: "g2", col: "complete", title: "Fix the timezone in invoices", loop: "build-and-review", done: "Passed in 2 rounds · 41k tokens" },
  { id: "g1", col: "complete", title: "Add request IDs to logs", loop: "build-test", done: "Passed in 1 round · 18k tokens" },
  { id: "g0", col: "stopped", title: "Move to the new queue library", loop: "build-and-review", done: "You stopped it in round 2" },
];
const COLUMNS = [
  ["backlog", "Backlog", "idle"],
  ["ready", "Ready", "ready"],
  ["progress", "In Progress", "working"],
  ["input", "Needs Input", "waiting"],
  ["complete", "Complete", "success"],
  ["stopped", "Stopped", "idle"],
];

function goalCard(g, selected) {
  const link = { g5: "goal-running.html", g3: "goal-question.html", g9: "goal-approval.html", g10: "goal-limit.html", g2: "goal-complete.html", g7: "goal-new.html" }[g.id] ?? "#";
  let body = `<div class="meta"><span>↻ ${g.loop}</span>${g.agents ? ` <span>· ${g.agents}</span>` : ""}</div>`;
  if (g.err) body += `<div class="err">⚠ ${g.err}</div>`;
  if (g.now)
    body += `<div class="now"><span class="telos-loader telos-dots" data-size="xs" aria-hidden="true"><i></i><i></i><i></i><i></i></span><span class="status ${g.tone} plain">${g.now}</span></div><div class="tokens-bar" title="${g.tokens}% of maxTokens"><i style="width:${g.tokens}%"></i></div>`;
  if (g.wait) body += `<div><span class="status ${g.tone}">${g.wait}</span></div>`;
  if (g.done) body += `<div class="meta">${g.done}</div>`;
  return `<a class="goal-card${selected === g.id ? " selected" : ""}" href="${link}"><div class="title">${g.title}</div>${body}</a>`;
}

function renderBoard(el, selected) {
  el.innerHTML = `
    <div class="board-bar">
      <h1>Board</h1><span class="muted small">acme-api · D:\\develop\\acme-api</span>
      <span class="grow"></span>
      <span class="muted small">Finished goals leave the board after 2 days. Search finds them.</span>
    </div>
    <nav class="col-jump" aria-label="Columns">${COLUMNS.map(([id, label, tone]) =>
      `<a href="#col-${id}" data-tone="${tone}">${label} <span>${GOALS.filter((g) => g.col === id).length}</span></a>`).join("")}</nav>
    <div class="board">${COLUMNS.map(([id, label, tone]) => {
      const goals = GOALS.filter((g) => g.col === id);
      return `<section class="column" id="col-${id}" data-tone="${tone}"><header><span class="dot"></span>${label}<span class="n">${goals.length}</span></header>
        <div class="cards">${goals.map((g) => goalCard(g, selected)).join("")}</div>
        ${id === "backlog" ? '<button class="add-goal">+ Add a goal</button>' : ""}</section>`;
    }).join("")}</div>`;
}

function renderHeader(el, page) {
  const empty = document.body.dataset.empty === "yes";
  const nav = [
    ["board.html", "board", "Board", "board"],
    ["waiting.html", "bell", "Waiting", "waiting", empty ? "" : '<span class="count">3</span>'],
    ["search.html", "search", 'Search <span class="kbd">/</span>', "search"],
    ["library-agents.html", "library", "Library", "library"],
    ["settings.html", "gear", "Settings", "settings"],
  ];
  el.className = "app-header";
  el.innerHTML = `
    <a class="brand" href="board.html" aria-label="telos board">
      <img class="dark-logo" src="${BRAND}/assets/logos/telos-dark.svg" alt="telos">
      <img class="light-logo" src="${BRAND}/assets/logos/telos-light.svg" alt="telos">
    </a>
    ${empty ? "" : `<button class="project-picker" title="Switch project">acme-api <span class="path">D:\\develop\\acme-api</span>${icon("chevron")}</button>`}
    <nav class="app-nav" aria-label="Pages">
      ${nav.map(([href, i, label, id, after = ""]) => `<a href="${href}"${page === id ? ' aria-current="page"' : ""} title="${label.replace(/<[^>]+>|\//g, "").trim()}">${icon(i)}<span class="nav-label">${label}</span>${after}</a>`).join("")}
      <button class="btn ghost small" id="theme" title="Switch theme">${icon("moon")}<span class="nav-label">Theme</span></button>
    </nav>`;
}

function renderMockBar() {
  const file = location.pathname.split("/").pop() || "index.html";
  const i = PAGES.findIndex(([f]) => f === file);
  const bar = document.createElement("div");
  bar.className = "mock-bar";
  const prev = PAGES[i - 1], next = PAGES[i + 1];
  bar.innerHTML = `
    <a href="index.html">All mockups</a>
    <span class="note">Mockup ${i + 1} of ${PAGES.length}: ${PAGES[i]?.[1] ?? ""}</span>
    ${prev ? `<a href="${prev[0]}">← ${prev[1]}</a>` : ""}
    ${next ? `<a href="${next[0]}">${next[1]} →</a>` : ""}`;
  document.body.append(bar);
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("telos-mockup-theme", theme);
}

document.documentElement.dataset.theme = localStorage.getItem("telos-mockup-theme") ?? "dark";

document.addEventListener("DOMContentLoaded", () => {
  const page = document.body.dataset.page;
  const header = document.querySelector("[data-header]");
  if (header) renderHeader(header, page);
  document.querySelectorAll("[data-board]").forEach((el) => renderBoard(el, el.dataset.board));
  if (document.body.dataset.mock !== "off") renderMockBar();
  document.getElementById("theme")?.addEventListener("click", () =>
    setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));

  // Tabs: a [data-tabs] list of buttons whose data-tab names a [data-panel].
  document.querySelectorAll("[data-tabs]").forEach((tabs) => {
    const scope = tabs.closest("[data-tab-scope]") ?? document;
    tabs.addEventListener("click", (e) => {
      const button = e.target.closest("button[data-tab]");
      if (!button) return;
      tabs.querySelectorAll("button[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b === button)));
      scope.querySelectorAll(`[data-panel-group="${tabs.dataset.tabs}"]`).forEach((p) =>
        p.classList.toggle("hidden", p.dataset.panel !== button.dataset.tab));
    });
  });
});
