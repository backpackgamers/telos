// Pushing a branch, so a pull request can be opened for it, and what its remote has. The only git here that sends anything.
import { addsNothing } from "./branch.ts";
import { branchesOf, commitOf, hasBranch, switchBranch } from "./repo.ts";
import { git, gitOrThrow, runGit } from "./run.ts";

/** `link` opens a pull request for the branch, when the host is known or says how. */
export type Pushed = { ok: true; remote: string; link?: string } | { ok: false; error: string };

/**
 * Pushes `branch` to the repo's remote, under the same name, and never forces. `base` is
 * what a pull request would merge it into: without it, the remote's default branch.
 */
export async function pushBranch(folder: string, branch: string, base?: string): Promise<Pushed> {
  if (!(await hasBranch(folder, branch))) return { ok: false, error: `the repo has no branch ${branch} now` };
  const remote = await remoteFor(folder, base ?? branch);
  if (!remote) return { ok: false, error: NO_REMOTE };
  const there = await commitOf(folder, `refs/remotes/${remote}/${branch}`);
  // The main branch isn't pushed that way: there it's a pull request that was squashed, and git's own refusal says more.
  const main = await isMainBranch(folder, `refs/heads/${branch}`);
  if (!main && there && !(await isAncestor(folder, there, branch)) && (await hasTreeOf(folder, branch, there))) {
    return { ok: false, error: `${branch} was pushed as one commit before, so push it that way again` };
  }
  return push(folder, remote, branch, ["--set-upstream", remote, `refs/heads/${branch}:refs/heads/${branch}`], base);
}

/**
 * Pushes what `branch` has as one commit with this message, and leaves the branch here as
 * it is, since others may have started from it. Pushed again, what's new is one more
 * commit, so it never forces. Refuses if the remote's has work that this one doesn't.
 */
export async function pushSquashed(folder: string, branch: string, message: string): Promise<Pushed> {
  if (!message.trim()) return { ok: false, error: "give the commit a message" };
  if (!(await hasBranch(folder, branch))) return { ok: false, error: `the repo has no branch ${branch} now` };
  const remote = await remoteFor(folder, branch);
  if (!remote) return { ok: false, error: NO_REMOTE };
  const main = await mainAt(folder, remote, branch);
  const left = main && (await git(folder, ["merge-base", main, branch]))?.trim();
  if (!left) return { ok: false, error: `git doesn't know where ${branch} left ${remote}'s main branch: run git remote set-head ${remote} --auto, then git fetch` };
  const tree = async (ref: string) => (await gitOrThrow(folder, ["rev-parse", `${ref}^{tree}`])).trim();
  const there = await commitOf(folder, `refs/remotes/${remote}/${branch}`);
  if (there && !(await isAncestor(folder, there, branch)) && !(await hasTreeOf(folder, branch, there))) {
    return { ok: false, error: `${branch} on ${remote} has commits that it doesn't have here: get them first, with git pull --no-rebase ${remote} ${branch}` };
  }
  const now = await tree(branch);
  if (now === (await tree(there ?? left))) {
    if (!there) return { ok: false, error: `${branch} has no changes to push` };
    return push(folder, remote, branch, [remote, `${there}:refs/heads/${branch}`]);
  }
  // What came from the main branch since stays its own, not part of this commit's changes.
  const parents = there ? [there, ...((await isAncestor(folder, left, there)) ? [] : [left])] : [left];
  const made = await runGit(folder, ["commit-tree", now, ...parents.flatMap((p) => ["-p", p]), "-m", message.trim()]);
  if (!made.ok) return { ok: false, error: `git couldn't make the commit: ${made.stderr.trim()}` };
  // It isn't the branch's upstream: the two have different commits.
  return push(folder, remote, branch, [remote, `${made.stdout.trim()}:refs/heads/${branch}`]);
}

/** Whether `branch` has changes to push: that its remote's doesn't have, or else the remote's main branch, as the repo last knew them. */
export async function hasUnpushed(folder: string, branch: string): Promise<boolean> {
  const remote = (await hasBranch(folder, branch)) && (await remoteFor(folder, branch));
  if (!remote) return false;
  const there = (await commitOf(folder, `refs/remotes/${remote}/${branch}`)) ?? (await mainAt(folder, remote, branch));
  return !there || !(await addsNothing(folder, `refs/heads/${branch}`, there));
}

/** The subjects of the commits `branch` has that its remote's, as the repo last knew it, doesn't: newest first. Undefined if the remote has no such branch. */
export async function unpushedCommits(folder: string, branch: string): Promise<string[] | undefined> {
  const there = await remoteCommit(folder, branch);
  if (!there) return undefined;
  return (await gitOrThrow(folder, ["log", "--format=%s", `${there}..refs/heads/${branch}`])).split("\n").map((line) => line.trim()).filter(Boolean);
}

/**
 * Moves the commits `from` has that its remote's doesn't to a new branch, `to`: `folder`,
 * which must be on `from`, is on `to` afterwards with the same files, uncommitted changes
 * included, and `from` is where its remote's was last seen.
 */
export async function moveCommits(folder: string, from: string, to: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const { current } = await branchesOf(folder);
  if (current !== from) return { ok: false, error: `the project folder is ${current ? `on ${current}` : "not on a branch"}: check out ${from} there first` };
  const there = await remoteCommit(folder, from);
  if (!there) return { ok: false, error: `git doesn't know a ${from} on a remote, to put this one back to` };
  if ((await unpushedCommits(folder, from))?.length === 0) return { ok: false, error: `${from} has no commits that weren't pushed` };
  // The new branch first, so there's never a time when none has the commits.
  const switched = await switchBranch(folder, to, { create: true });
  if (!switched.ok) return switched;
  const reset = await runGit(folder, ["branch", "--quiet", "--no-track", "--force", from, there]);
  if (reset.ok) return { ok: true };
  // As it was.
  if ((await switchBranch(folder, from, { create: false })).ok) await runGit(folder, ["branch", "--quiet", "-D", "--", to]);
  return { ok: false, error: `git couldn't put ${from} back to the remote's: ${reset.stderr.trim()}` };
}

/** Where `branch` was on its remote, as the repo last knew. */
async function remoteCommit(folder: string, branch: string): Promise<string | undefined> {
  const remote = await remoteFor(folder, branch);
  return remote && (await commitOf(folder, `refs/remotes/${remote}/${branch}`));
}

const NO_REMOTE = "the repo has no remote to push to: add one with git remote add origin <url>";

const isAncestor = async (folder: string, commit: string, of: string) => (await runGit(folder, ["merge-base", "--is-ancestor", commit, of])).ok;

/** Whether `branch` has had exactly the files `commit` has, so there's nothing in it that the branch hasn't: as when it was squashed. */
async function hasTreeOf(folder: string, branch: string, commit: string): Promise<boolean> {
  const tree = (await gitOrThrow(folder, ["rev-parse", `${commit}^{tree}`])).trim();
  return (await gitOrThrow(folder, ["log", "--format=%T", branch])).split("\n").some((line) => line.trim() === tree);
}

/** The main branch `branch` would be merged into: the remote's as last known, such as origin/main, or else the one here. */
export async function mainBranchFor(folder: string, branch: string): Promise<string | undefined> {
  const remote = await remoteFor(folder, branch);
  const there = remote && (await mainAt(folder, remote, branch));
  if (there) return there.slice("refs/remotes/".length);
  for (const name of ["main", "master"]) if (name !== branch && (await hasBranch(folder, name))) return name;
  return undefined;
}

/** The remote's main branch, as the repo last knew it. */
async function mainAt(folder: string, remote: string, branch: string): Promise<string | undefined> {
  for (const name of [await defaultBranch(folder, branch), "main", "master"]) {
    const ref = `refs/remotes/${remote}/${name}`;
    if (name !== undefined && name !== branch && (await commitOf(folder, ref))) return ref;
  }
  return undefined;
}

async function push(folder: string, remote: string, branch: string, args: string[], base?: string): Promise<Pushed> {
  // Nobody is at a terminal to answer it. A sign-in window can still open.
  const pushed = await runGit(folder, ["push", ...args], { GIT_TERMINAL_PROMPT: "0" });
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
