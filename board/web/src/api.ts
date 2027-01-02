// The board's API, and hooks that keep what it says up to date. The page decides
// nothing: what a goal is doing, and what's wrong with a file, come from the server.
import { useCallback, useEffect, useRef, useState } from "react";
import type { GoalStats, Setup } from "@telos/engine";
import type { RepoParts } from "@telos/builder";
import type { GoalDetail, GoalSummary, LibraryView, BranchesView, ProjectSummary, Choice, CompleteGoal, Merged, SettingsView, Update } from "../../src/board.ts";

export type * from "../../src/board.ts";
export type { GoalEvent, GoalStats, RunnerStatus, Setup, Step } from "@telos/engine";
export type { AgentFile, Library, LibraryFile, LibraryLoop, LimitChanges, Problem, ProjectFolder } from "@telos/builder";
export type { Folders } from "../../src/folders.ts";
export type { FirstCommit } from "@telos/git";

/** What a change gives back: done, or why not. */
export type Result<T = {}> = ({ ok: true } & T) | { ok: false; errors: string[] };

export async function get<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** Sends a change. A problem reaching the board is an error too, not a throw. */
export async function send<T = {}>(method: "POST" | "PUT" | "PATCH" | "DELETE", url: string, body: unknown = {}): Promise<Result<T>> {
  try {
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json()) as Result<T>;
    return typeof data === "object" && data !== null && "ok" in data ? data : { ok: false, errors: [`${res.status}`] };
  } catch (err) {
    return { ok: false, errors: [`Couldn't reach the board: ${err instanceof Error ? err.message : String(err)}`] };
  }
}

/** Reads `url` once, and again when `reload` is called. Never gives what another `url` had, or an answer older than the one it has. */
export function useFetched<T>(url: string): { data: T | undefined; error: string | undefined; reload: () => Promise<void> } {
  const [found, setFound] = useState<{ url: string; data?: T; error?: string }>();
  const asked = useRef(0);
  const had = useRef(0);
  const reload = useCallback(async () => {
    const n = ++asked.current;
    let answer: { data: T } | { error: string };
    try {
      answer = { data: await get<T>(url) };
    } catch (err) {
      answer = { error: err instanceof Error ? err.message : String(err) };
    }
    if (n < had.current) return;
    had.current = n;
    // What was there stays beside an error, such as a form that's being filled in.
    setFound((before) => ({ ...("error" in answer && before?.url === url && before), url, error: undefined, ...answer }) as typeof before);
  }, [url]);
  useEffect(() => void reload(), [reload]);
  const now = found?.url === url ? found : undefined;
  return { data: now?.data, error: now?.error, reload };
}

export const useProjects = () => useFetched<ProjectSummary[]>("/api/projects");
export const useLibrary = () => useFetched<LibraryView>("/api/library");
export const useSettings = () => useFetched<SettingsView>("/api/settings");
/** Whether this computer can run goals. Takes a second or so. */
export const useSetup = () => useFetched<Setup>("/api/setup");
/** The agents and loops in a project's repo, which a goal can choose. */
export const useRepoParts = (projectId: string) => useFetched<Result<RepoParts>>(`/api/projects/${projectId}/repo`);
/** The branch a project's goals start from, and what it can switch to. */
export const useBranches = (projectId: string) => useFetched<Result<BranchesView>>(`/api/projects/${projectId}/branches`);
/** What's left to do about a project's complete goals. */
export function useComplete(projectId: string, goals: GoalSummary[]) {
  const found = useFetched<CompleteGoal[]>(`/api/projects/${projectId}/complete`);
  const { reload } = found;
  const complete = goals.filter((g) => g.projectId === projectId && g.column === "complete").map((g) => g.id).join();
  useEffect(() => void reload(), [complete, reload]);
  useOnReturn(reload);
  return found;
}

/** Of these complete goals, those whose work isn't merged, by id, with the branch it isn't in. */
export function useToMerge(goals: GoalSummary[]): Map<string, string> | undefined {
  const [found, setFound] = useState<Map<string, string>>();
  const projects = [...new Set(goals.map((g) => g.projectId))].join();
  const ids = goals.map((g) => g.id).join();
  const reload = useCallback(async () => {
    // Only a mark: without a project's, such as one whose folder is gone, the rest still show.
    const read = await Promise.all(projects.split(",").filter(Boolean).map((id) => get<CompleteGoal[]>(`/api/projects/${id}/complete`).catch(() => [])));
    setFound(new Map(read.flat().flatMap((g) => (g.branch?.unmerged ? [[g.id, g.branch.base]] : []))));
  }, [projects]);
  useEffect(() => void reload(), [ids, reload]);
  useOnReturn(reload);
  return found;
}

/** Reads again when you come back to the page, since you may have used git meanwhile. */
export function useOnReturn(reload: () => Promise<void>): void {
  useEffect(() => {
    const again = () => void reload();
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, [reload]);
}

/** What came of merging a goal's branch, as the page says it. `gone` if the branch was deleted too. */
export type MergeResult = { ok: true; text: string; gone: boolean } | { ok: false; errors: string[]; /** The ones in conflict, or in the way. */ files?: string[] };

/** Merges a complete goal's branch into its base, in the project's folder. With `deleteBranch`, the branch and its worktree go too, unless there's something to lose. */
export async function mergeGoal(id: string, { branch, base }: { branch: string; base: string }, { deleteBranch }: { deleteBranch: boolean }): Promise<MergeResult> {
  const done = await send<Merged>("POST", `/api/goals/${id}/merge`, { deleteBranch });
  if (!done.ok) return done;
  const text = [done.kind === "up-to-date" ? `${base} already has it.` : `Merged into ${base}${done.kind === "fast-forward" ? ", fast-forward" : ", with a merge commit"}. Nothing was pushed.`];
  if (done.deleted) text.push(deletedText(branch, done.deleted));
  if (done.kept) text.push(`${branch} wasn't deleted: ${done.kept.join("; ")}.`);
  return { ok: true, text: text.join(" "), gone: done.deleted !== undefined };
}

const deletedText = (branch: string, commit: string) => `Deleted ${branch}. To bring the branch back: git branch ${branch} ${commit.slice(0, 10)}`;

/**
 * Deletes a branch on this computer, with its worktree if it's a goal's. Asks you first, and
 * again if the server says there's something to lose. Undefined if you say no.
 */
export async function deleteBranch(projectId: string, branch: string, { goals }: { goals: boolean }): Promise<Result<{ text: string }> | undefined> {
  if (!confirm(`Delete the branch ${branch}${goals ? " and its worktree" : ""} on this computer? A pushed branch stays on the remote.`)) return undefined;
  const ask = (force: boolean) => send<{ commit: string }>("DELETE", `/api/projects/${projectId}/branch`, { branch, force });
  let done = await ask(false);
  if (!done.ok && "asks" in done) {
    if (!confirm(`${branch} has work you could lose:\n\n${done.errors.map((e) => `- ${e}`).join("\n")}\n\nDelete it anyway?`)) return undefined;
    done = await ask(true);
  }
  return done.ok ? { ok: true, text: deletedText(branch, done.commit) } : done;
}

export type LoopSteps = NonNullable<RepoParts["loops"][number]["data"]>["steps"];
/** A chosen loop, from the library or the project's repo, once that's loaded. */
export function loopOf(loop: Choice | undefined, library: LibraryView | undefined, repo: Result<RepoParts> | undefined) {
  return loop && ("library" in loop ? library : repo?.ok ? repo : undefined)?.loops.find((l) => l.name === nameOf(loop));
}
/** Whether a role does a step's work, rather than only reviewing it. */
export const works = (role: string, steps: LoopSteps) => steps.some((step) => step.agent === role);

/** What a goal is waiting for, in a few words. */
export const waitingText = (waiting: NonNullable<GoalSummary["waiting"]>) => ({ question: "A question", reply: "Your reply", approval: "Your approval" })[waiting.kind];

export const nameOf = (choice: Choice) => ("library" in choice ? choice.library : choice.repo);

/** An agent or a loop, as the page says it. */
export function choiceText(choice: Choice): string {
  return "library" in choice ? choice.library : `the repo's ${choice.repo}`;
}

/**
 * Server-sent events from `url`, to `onMessage`. Each connection starts with a snapshot.
 * EventSource reconnects by itself when a connection drops, but gives up for good on an
 * error response, as Vite's proxy sends while the board is down: then it's opened again.
 * A tab that's hidden closes it until it's shown: a browser has six connections to a
 * site, for all its tabs together, and with those taken the next tab doesn't load.
 */
function useStream(url: string | undefined, onMessage: (data: Record<string, unknown>) => void): boolean {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!url) return;
    let source: EventSource | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = () => {
      clearTimeout(timer);
      source?.close();
      source = undefined;
    };
    const open = () => {
      close();
      if (document.hidden) return;
      const opened = (source = new EventSource(url));
      source.onopen = () => setConnected(true);
      source.onerror = () => {
        setConnected(false);
        if (opened.readyState === EventSource.CLOSED) timer = setTimeout(open, 3000);
      };
      source.onmessage = (message: MessageEvent<string>) => onMessage(JSON.parse(message.data) as Record<string, unknown>);
    };
    open();
    document.addEventListener("visibilitychange", open);
    return () => {
      document.removeEventListener("visibilitychange", open);
      close();
    };
    // onMessage only sets state, so a new one needn't reconnect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  return connected;
}

/** Every goal on the board, kept up to date. Undefined until the first snapshot. */
export function useGoals(): { goals: GoalSummary[] | undefined; /** Old ones, which it doesn't start with. */ addGoals: (old: GoalSummary[]) => void; connected: boolean } {
  const [goals, setGoals] = useState<GoalSummary[]>();
  // After a dropped connection too: the old ones that were added stay.
  const replace = (goals: GoalSummary[]) => setGoals((had = []) => withGoals(goals, had.filter((g) => g.old)));
  // A hidden tab has no stream, but its title still says how many need you.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.hidden) get<GoalSummary[]>("/api/goals").then((goals) => document.hidden && replace(goals), () => {});
    }, 30_000);
    return () => clearInterval(timer);
  }, []);
  const connected = useStream("/api/updates", (data) => {
    if (data["type"] === "snapshot") return replace(data["goals"] as GoalSummary[]);
    const update = data as Update;
    setGoals((goals = []) => {
      if (update.type === "removed") return goals.filter((g) => g.id !== update.goalId);
      if (update.type !== "goal") return goals;
      const others = goals.filter((g) => g.id !== update.goal.id);
      return goals.some((g) => g.id === update.goal.id) ? goals.map((g) => (g.id === update.goal.id ? update.goal : g)) : [...others, update.goal];
    });
  });
  const addGoals = useCallback((old: GoalSummary[]) => setGoals((goals) => goals && withGoals(goals, old)), []);
  return { goals, addGoals, connected };
}

/** `goals`, and those of `more` that aren't there yet. */
function withGoals(goals: GoalSummary[], more: GoalSummary[]): GoalSummary[] {
  const ids = new Set(goals.map((g) => g.id));
  return [...goals, ...more.filter((g) => !ids.has(g.id))];
}

/** One goal with its events, kept up to date. Null if it's gone. */
export function useGoal(id: string): GoalDetail | null | undefined {
  const [goal, setGoal] = useState<GoalDetail | null>();
  useEffect(() => setGoal(undefined), [id]);
  useStream(`/api/goals/${encodeURIComponent(id)}/updates`, (data) => setGoal((goal) => goalUpdated(goal, data)));
  return goal;
}

/** The goal after one of its updates. */
export function goalUpdated(goal: GoalDetail | null | undefined, data: Record<string, unknown>): GoalDetail | null | undefined {
  switch (data["type"]) {
    case "snapshot":
      return (data["goal"] as GoalDetail | undefined) ?? null;
    case "removed":
      return null;
    case "goal": {
      if (!goal) return goal;
      // Its summary changed: keep the events, the plan and the goal file. A summary
      // doesn't have optional fields that are gone, such as `waiting` once it's answered
      // or given up: those are cleared, so they don't linger from before.
      const cleared = { ...goal };
      for (const key of ["waiting", "now", "outcome", "loop", "limits", "name"] as const) delete cleared[key];
      return { ...cleared, ...(data["goal"] as GoalSummary) };
    }
    case "event":
      return goal && { ...goal, events: [...goal.events, (data as Extract<Update, { type: "event" }>).event] };
    case "file": {
      if (!goal) return goal;
      const { goalText, plan } = data as Extract<Update, { type: "file" }>;
      const { plan: _, ...rest } = goal;
      return { ...rest, goalText, ...(plan && { plan }) };
    }
    case "stats":
      return goal && { ...goal, stats: data["stats"] as GoalStats };
    default:
      return goal;
  }
}
