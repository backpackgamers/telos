// Whether this computer can run goals, as `telos doctor` says: git and each vendor, and
// who they're signed in as.
import { useEffect, useState, type ReactNode } from "react";
import type { RunnerStatus, Setup } from "./api.ts";
import type { Tone } from "./rounds.ts";
import { Errors, Status } from "./ui.tsx";

const STATES: Record<RunnerStatus["state"] | "no_identity", [Tone, string]> = {
  ready: ["success", "Ready"],
  not_installed: ["idle", "Not installed"],
  signed_out: ["waiting", "Not signed in"],
  no_plan: ["waiting", "No plan"],
  unknown: ["idle", "Couldn't check"],
  no_identity: ["waiting", "No name or email"],
};

/** Why no goal can run, if none can. */
export function setupProblem(setup: Setup | undefined): string | undefined {
  if (!setup || setup.ok) return undefined;
  if (setup.git.state !== "ready") return "Git needs setup";
  // One that couldn't be checked may work.
  return Object.values(setup.runners).some(({ state }) => state === "unknown") ? undefined : "No vendor is ready";
}

export function Doctor({ setup, error, reload }: { setup: Setup | undefined; error: string | undefined; reload: () => Promise<void> }) {
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    await reload();
    setChecking(false);
  };
  // You may have signed in since the page was opened.
  useEffect(() => void check(), []);

  return (
    <div className="stack">
      <div className="spread">
        <p className="muted">What goals need on this computer: git, and at least one vendor. Checking uses no tokens.</p>
        <button className="btn" onClick={check} disabled={checking}>
          {checking ? "Checking…" : "Check again"}
        </button>
      </div>
      {error && <Errors errors={[error]} />}
      {setup && (
        <>
          <Row name="git" state={setup.git.state} version={setup.git.version} problem={setup.git.state === "ready" ? undefined : setup.git.problem}>
            {setup.git.state === "ready" && `Commits as ${setup.git.name} <${setup.git.email}>`}
          </Row>
          {Object.entries(setup.runners).map(([name, { state, version, problem, account, plan, models, moreModels }]) => (
            <Row key={name} name={name} state={state} version={version} problem={problem}>
              {[account, plan && `${plan} plan`].filter(Boolean).join(" · ")}
              {models && (
                <details>
                  <summary>{models.length} models agents can use{moreModels && ", and maybe others"}</summary>
                  <span className="mono">{models.join(", ")}</span>
                </details>
              )}
            </Row>
          ))}
        </>
      )}
    </div>
  );
}

function Row({ name, state, version, problem, children }: { name: string; state: keyof typeof STATES; version: string | undefined; problem: string | undefined; children: ReactNode }) {
  const [tone, label] = STATES[state];
  return (
    <section className="panel">
      <div className="body stack tight">
        <div className="spread">
          <span>
            <b>{name}</b> <span className="muted small">{version}</span>
          </span>
          <Status tone={tone}>{label}</Status>
        </div>
        <div className="muted">{children}</div>
        {problem && <p>{problem}</p>}
      </div>
    </section>
  );
}
