# Workflow: Code-to-Board

**Purpose:** Associate code activity (commits, branches, PRs, uncommitted changes) with work items, find
untracked work, and — only on strong evidence and with approval — link or create tickets.

**Triggers:** "untracked changes that should have tickets", "which commits have no work item",
"create tickets for untracked work", "link my branch to the right ticket", `/sage code-to-board`.

## Steps

1. **OBSERVE** — `sage collect --out .sage/snapshot.json --days 14` (git status includes uncommitted
   staged/modified/untracked files on the current branch).
2. **ANALYZE + PLAN**
   ```bash
   sage code-to-board --snapshot .sage/snapshot.json --plan-out .sage/plans/code-to-board.json
   ```
   Output: per commit/branch/PR the matched work item with evidence type and confidence; unmatched commits
   grouped by branch/topic; references to non-existent IDs; PRs without linked work items; proposed
   `add_link` actions (PR → item) where evidence is explicit.
3. **Judgment (Claude)**
   - Review each association using the evidence hierarchy (`references/work-item-rules.md`). Explicit
     ID (branch / commit / PR link) → propose link. Contextual only → **suggest** to the user, no action.
   - Ignore noise: merge commits, version bumps, dependency bots, formatting-only changes, ignored branches.
   - Group untracked work into coherent units (same branch, same files, same topic).
4. **Creating tickets for untracked work** — only when **all** hold:
   - A coherent unit of real work (not a typo fix), ≥ 1 non-trivial commit or uncommitted change set.
   - No existing work item plausibly covers it (search titles; show near matches to the user first).
   - The user explicitly asks to create tickets.
   Draft per unit: type (`Task` or the team's requirement type — ask if unsure), title, description built
   from commit messages and changed files (as evidence list), parent (only if the user names it or explicit
   evidence exists), iteration (current sprint only if the user agrees). Add `create_work_item` actions to
   the plan. `limits.maxCreatesPerRun` applies.
   **No ticket without a real description** (what the work is and why, ≥ `thresholds.minDescriptionLength`
   characters; the executor refuses shorter ones). If the commits do not make the purpose clear, ask the
   user. Never invent the purpose, scope or acceptance criteria.
   Suggest afterwards: reference the new ID in future commits (`AB#<id>`) — SAGE never rewrites git history.
5. **APPROVE** — table of links and creations with evidence; user approves IDs.
6. **EXECUTE** — `sage apply --plan .sage/plans/code-to-board.json --approve A-001,A-002` → `--execute`.
7. **REPORT**

## Output template

```
## Code ↔ board — last <n> days
Tracked: <x>/<y> commits (<pct>%), <p>/<q> PRs linked.
### Proposed links (awaiting approval)
| ID | PR/commit | → Item | Evidence | Conf. |
### Untracked work
- Branch `feature/cache-layer`: 4 commits, files src/cache/*. Possible match: #212 "Add caching" (contextual, 0.5) — confirm?
### Proposed new work items (only if requested)
### Invalid references
- Commit a1b2c3d references #9999 (not found in project)
```

## Failure handling

No git repo → PR-only analysis. Repository not configured → PR links unavailable (gap). Linking a PR needs
`projectId` and `repositoryId` in the snapshot; otherwise the action is skipped with that reason.
