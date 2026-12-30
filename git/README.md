# @telos/git

All the git telos does, so it's in one place and run one way. The engine and the board
use it; neither runs git itself.

- **`run.ts`:** runs git. `runGit` says what git printed and whether it worked; `git`
  gives what it printed or undefined; `gitOrThrow` throws git's own message.
- **`repo.ts`:** what a folder is (`inspectFolder`, `isRepoRoot`), its branches and
  commits (`hasBranch`, `commitOf`), files as a commit has them (`filesAt`,
  `readAt`, `readBytesAt`), and the branch a folder is on (`branchesOf`, `switchBranch`).
- **`worktree.ts`, `Worktree`:** a goal's one folder for its work, on its own branch,
  outside the repo. The engine commits each round there, resets it, and lists what
  changed. `Worktree.find` gets a branch's, and `uncommitted` what isn't committed in it.
  `Worktree.remove` deletes a branch's, only from the folder goals' worktrees are in, and
  leaves it whole if a program has it open. Hooks are off and commits are unsigned, since nobody is there to answer.
- **`branch.ts`:** a goal's branch once it's done. `branchChanges` lists what it
  changed, with diffs, from where the goal started; `mergeBranch` merges it into its
  base in the repo's own folder, refusing if that isn't on the base or has uncommitted
  changes, and aborting a conflict. Nothing is pushed. `deleteBranch` deletes one here, and
  `commitsOnlyOn` says what that would lose. `branchStates` says which of many branches are
  still there, and which have work their base doesn't: a squashed one's is in it.
- **`remote.ts`, `pushBranch`:** pushes a branch, never forcing, and links to GitHub's page
  to open a pull request, or to what another host's reply says. `pushSquashed` pushes it as one commit, and leaves
  the branch here as it is.

It's named for git, not hidden behind an interface: git is in the goal format itself
(worktrees, branches, a base, a commit per round), so another tool would mean a new
format, not a second implementation. It knows nothing of goals: it takes folders,
branches and commits.

`pnpm check` here typechecks it and runs its tests, which make real repos in a temporary
folder.
