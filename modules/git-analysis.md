# Module: Git Analysis

**Responsibilities:** read local git history and working-tree status; extract work item references from
commits and branches; detect untracked work; scan the repository for documentation-relevant facts.

**Engine files:** `scripts/lib/collect/git.js` (read-only git commands), `scripts/lib/ids.js` (ID
extraction patterns, ignored branches), `scripts/lib/collect/repo-scan.js` (env vars, routes, scripts, make
targets, docs).

## Inputs

- `git.repoPath` (default `.`), `git.defaultBranch` (auto-detected from `origin/HEAD`, else main/master/
  develop), `git.lookbackDays` (14) or `collect --days N`, `git.maxCommits` (400).
- `git.workItemPatterns.commit` / `.branch` — regexes with exactly one capture group for the ID; empty
  lists mean built-in defaults (`AB#123`, `#123`, `fixes|closes|resolves|refs #123`; branch forms
  `feature/123-x`, `wi-123`, `pbi123`, ...).
- `git.ignoreBranches` — regexes; `null` uses defaults (release/, hotfix/vX., version branches,
  dependabot/, renovate/).

## Rules

- Only read-only git commands (`log`, `status`, `branch`, `for-each-ref`, `rev-parse`, `symbolic-ref`).
  SAGE never commits, resets, or pushes in the code repo. The single exception is `sage start --execute`,
  which creates or switches to the local work branch (`scripts/lib/git-branch.js`); uncommitted changes are
  carried over, never discarded.
- Author names only — no e-mail addresses collected.
- Merge commits are marked `isMerge` and excluded from "untracked work".
- The repo scan never executes repository code; it skips `node_modules`, build output, `.git`, `.sage`,
  large files (> 512 KB).
- A referenced ID is only an association if it exists in the snapshot; otherwise it's an "invalid
  reference" finding.

## Outputs

`snapshot.git` (`status`, `branches`, `commits` with `files`, `branches`, `onDefault`; `tags`; `warnings`)
and `snapshot.repoScan` (`files`, `docs`, `envVars`, `routes`, `scripts`, `makeTargets`). Consumed by sync,
code-to-board, daily, release-notes, wiki, pulse.
