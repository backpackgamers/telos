// Whether git can be used here: commits need a name and an email.
import { git, runGit } from "./run.ts";

export type GitSetup =
  | { state: "ready"; version: string; name: string; email: string }
  /** `problem` says how to fix it. */
  | { state: "not_installed" | "no_identity"; version?: string; problem: string };

/** In the folder `cwd`, since a repo can have a name and email of its own. */
export async function gitSetup(cwd: string): Promise<GitSetup> {
  let version: string;
  try {
    version = (await runGit(cwd, ["version"])).stdout.replace("git version", "").trim();
  } catch {
    return { state: "not_installed", problem: "git isn't installed, or isn't on the PATH" };
  }
  // As a commit would find them, from settings or the environment.
  const [author, committer] = await Promise.all([git(cwd, ["var", "GIT_AUTHOR_IDENT"]), git(cwd, ["var", "GIT_COMMITTER_IDENT"])]);
  const [, name, email] = /^(.*) <(.*)> \d+/.exec(author ?? "") ?? [];
  if (!name || !email || !committer) {
    return { state: "no_identity", version, problem: 'git has no name and email for commits: git config --global user.name "Your Name", and the same with user.email' };
  }
  return { state: "ready", version, name, email };
}
