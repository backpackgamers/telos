// Pushing a branch, so a pull request can be opened for it. The only git here that sends anything.
import { commitOf, hasBranch } from "./repo.ts";
import { git, runGit } from "./run.ts";

/** `link` opens a pull request for the branch, when the host is known or says how. */
export type Pushed = { ok: true; remote: string; link?: string } | { ok: false; error: string };

/**
 * Pushes `branch` to the repo's remote, under the same name, and never forces. `base` is
 * what a pull request would merge it into: without it, the remote's default branch.
 */
export async function pushBranch(folder: string, branch: string, base?: string): Promise<Pushed> {
  if (!(await hasBranch(folder, branch))) return { ok: false, error: `the repo has no branch ${branch} now` };
  const remote = await remoteFor(folder, base ?? branch);
  if (!remote) return { ok: false, error: "the repo has no remote to push to: add one with git remote add origin <url>" };
  const ref = `refs/heads/${branch}`;
  // Nobody is at a terminal to answer it. A sign-in window can still open.
  const pushed = await runGit(folder, ["push", "--set-upstream", remote, `${ref}:${ref}`], { GIT_TERMINAL_PROMPT: "0" });
  if (!pushed.ok) return { ok: false, error: `git couldn't push ${branch} to ${remote}: ${pushed.stderr.trim() || pushed.stdout.trim()}` };
  const url = (await git(folder, ["remote", "get-url", "--push", remote]))?.trim() ?? "";
  // A base that was never pushed can't be merged into there.
  const known = base !== undefined && (await commitOf(folder, `refs/remotes/${remote}/${base}`)) !== undefined;
  const link = compareLink(url, branch, known ? base : undefined) ?? printedLink(pushed.stderr);
  return { ok: true, remote, ...(link && { link }) };
}

/** The default branch of the remote `branch` would be pushed to, as the repo last knew it. Missing if it doesn't. */
export async function defaultBranch(folder: string, branch: string): Promise<string | undefined> {
  const remote = await remoteFor(folder, branch);
  const head = remote && (await git(folder, ["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`]))?.trim();
  return head ? head.slice(`refs/remotes/${remote}/`.length) : undefined;
}

/**
 * Whether `ref` is the repo's main branch: main, master or the remote's default branch,
 * here or as a remote has it, or HEAD on one. A tag or a commit isn't a branch, so isn't.
 */
export async function isMainBranch(folder: string, ref: string): Promise<boolean> {
  const full = (await git(folder, ["rev-parse", "--symbolic-full-name", "--verify", "--quiet", ref]))?.trim() || ref;
  const name = full.replace(/^refs\/(heads|remotes\/[^/]+)\//, "");
  return ["main", "master", (await defaultBranch(folder, name))?.toLowerCase()].includes(name.toLowerCase());
}

/** Where git is set to push, or else where `branch` comes from, or else origin or the only one. */
async function remoteFor(folder: string, branch: string): Promise<string | undefined> {
  const remotes = ((await git(folder, ["remote"])) ?? "").split("\n").map((r) => r.trim()).filter(Boolean);
  const set = [await git(folder, ["config", "remote.pushDefault"]), await git(folder, ["config", `branch.${branch}.remote`]), "origin"];
  return set.map((r) => r?.trim()).find((r) => r && remotes.includes(r)) ?? (remotes.length === 1 ? remotes[0] : undefined);
}

/** GitHub's page to open a pull request, from a remote's URL. Undefined for other hosts. */
export function compareLink(url: string, branch: string, base?: string): string | undefined {
  // https://host/owner/repo.git, ssh://git@host:22/owner/repo.git or git@host:owner/repo.git
  const [, host, repo] =
    /^(?:https?|ssh):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url) ?? /^(?:[^@/:]+@)?([^/:]+):([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url) ?? [];
  if (!host || !repo || !/^(github\..+|.+\.ghe\.com)$/i.test(host)) return undefined;
  const name = (ref: string) => ref.split("/").map(encodeURIComponent).join("/");
  return `https://${host}/${repo}/compare/${base !== undefined ? `${name(base)}...` : ""}${name(branch)}?expand=1`;
}

/** What the host's reply to a push links to, as GitLab and Bitbucket do for a new branch. */
function printedLink(stderr: string): string | undefined {
  return /^remote:.*?(https?:\/\/\S+)/m.exec(stderr)?.[1];
}
