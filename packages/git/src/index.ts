export { git, GitError, repoRoot, headCommit } from './git.ts';
export { copyEntry, entryInTree, fileInTree, replaceInTree, snapshotTree, treeChanges, type TreeChange } from './snapshot.ts';
export { commitAll, createWorktree, listChanges, WORKTREES_DIR, type FileChange, type Worktree } from './worktrees.ts';
