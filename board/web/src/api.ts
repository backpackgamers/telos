// The board's API, and hooks that keep what it says up to date. The page decides
// nothing: what a goal is doing, and what's wrong with a file, come from the server.
import { useCallback, useEffect, useState } from "react";
import type { GoalStats } from "@telos/engine";
import type { RepoAgentEntry } from "@telos/engine";
import type { GoalDetail, GoalSummary, LibraryView, ProjectSummary, RoleChoice, Update, Used } from "../../src/board.ts";

export type * from "../../src/board.ts";
export type { GoalEvent, GoalStats, RepoAgentEntry, Step } from "@telos/engine";
export type { AgentFile, Library, LibraryFile, LibraryLoop, Problem } from "@telos/builder";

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

/** Reads `url` once, and again when `reload` is called. */
export function useFetched<T>(url: string): { data: T | undefined; error: string | undefined; reload: () => Promise<void> } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const reload = useCallback(async () => {
    try {
      setData(await get<T>(url));
      setError(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [url]);
  useEffect(() => void reload(), [reload]);
  return { data, error, reload };
}

export const useProjects = () => useFetched<ProjectSummary[]>("/api/projects");
export const useLibrary = () => useFetched<LibraryView>("/api/library");
/** The vendor agents in a project's repo, which a role can choose. */
export const useRepoAgents = (projectId: string) => useFetched<RepoAgents>(`/api/projects/${projectId}/agents`);
export type RepoAgents = { ok: true; agents: RepoAgentEntry[] } | { ok: false; errors: string[] };

/** A role's agent, as the page says it. */
export function choiceText(choice: RoleChoice): string {
  return "library" in choice ? choice.library : `the repo's ${choice.repo}`;
}

/** Server-sent events from `url`, to `onMessage`. EventSource reconnects by itself, and each connection starts with a snapshot. */
function useStream(url: string | undefined, onMessage: (data: Record<string, unknown>) => void): boolean {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!url) return;
    const source = new EventSource(url);
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.onmessage = (message: MessageEvent<string>) => onMessage(JSON.parse(message.data) as Record<string, unknown>);
    return () => source.close();
    // onMessage only sets state, so a new one needn't reconnect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  return connected;
}

/** Every goal, kept up to date. Undefined until the first snapshot. */
export function useGoals(): { goals: GoalSummary[] | undefined; connected: boolean } {
  const [goals, setGoals] = useState<GoalSummary[]>();
  const connected = useStream("/api/updates", (data) => {
    if (data["type"] === "snapshot") return setGoals(data["goals"] as GoalSummary[]);
    const update = data as Update;
    setGoals((goals = []) => {
      if (update.type === "removed") return goals.filter((g) => g.id !== update.goalId);
      if (update.type !== "goal") return goals;
      const others = goals.filter((g) => g.id !== update.goal.id);
      return goals.some((g) => g.id === update.goal.id) ? goals.map((g) => (g.id === update.goal.id ? update.goal : g)) : [...others, update.goal];
    });
  });
  return { goals, connected };
}

/** One goal with its events, kept up to date. Null if it's gone. */
export function useGoal(id: string): GoalDetail | null | undefined {
  const [goal, setGoal] = useState<GoalDetail | null>();
  useEffect(() => setGoal(undefined), [id]);
  useStream(`/api/goals/${encodeURIComponent(id)}/updates`, (data) => {
    switch (data["type"]) {
      case "snapshot":
        return setGoal((data["goal"] as GoalDetail | undefined) ?? null);
      case "removed":
        return setGoal(null);
      case "goal":
        // Its summary changed: keep the events, the plan and the goal file.
        return setGoal((goal) => goal && { ...goal, ...withoutMissing(goal, data["goal"] as GoalSummary) });
      case "event":
        return setGoal((goal) => goal && { ...goal, events: [...goal.events, (data as Extract<Update, { type: "event" }>).event] });
      case "stats":
        return setGoal((goal) => goal && { ...goal, stats: data["stats"] as GoalStats, used: data["used"] as Used });
    }
  });
  return goal;
}

/**
 * A summary doesn't have optional fields that are gone, such as `waiting` once it's
 * answered: those are cleared, so they don't linger from before.
 */
function withoutMissing(goal: GoalDetail, summary: GoalSummary): GoalDetail {
  const cleared = { ...goal };
  for (const key of ["waiting", "now", "outcome", "loop", "name"] as const) delete cleared[key];
  return { ...cleared, ...summary };
}
