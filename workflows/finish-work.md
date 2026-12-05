# Workflow: Finish Work (after the PR is merged)

**Purpose:** Close the loop after a merge in one guided run: confirm the PR really merged, clean up the
worktree and branches, bring the main checkout back to the latest default branch, update the wiki, and
move the ticket on the board. The pair to `start-work.md` and `ship.md`.

**Triggers:** "PR merged", "finish the task", "clean up after merge", "remove the worktree and branch",
"delete merged branches", `/sage finish [PR id | URL]`.

**Writes (all listed in one preview, done only after the user says yes):** `git worktree remove`, `git switch`
+ `git pull --ff-only` on the default branch, local branch delete, remote branch delete, and the board and
wiki actions through the normal SAGE plan → approve → execute path, or the team's `localBacklog.doneCommand`.

## 0. Find the PR (read-only)

- From an id or URL (`.../pullrequest/<id>`), or from the current branch:
  `az repos pr list --source-branch <branch> --status all --top 1`.
- `az repos pr show --id <pr> --query "{status:status,src:sourceRefName,tgt:targetRefName,closed:closedDate,srcSha:lastMergeSourceCommit.commitId,mergeSha:lastMergeCommit.commitId}"`
- `az repos pr work-item list --id <pr>` → the tickets to finish.

## 1. Confirm it merged (stop if not)

- `status` must be `completed`. `active` → "not merged yet". `abandoned` → stop and ask what to do.
- `git fetch --prune origin`, then check the merge reached the target:
  `git merge-base --is-ancestor <mergeSha> origin/<target>`.
- **No lost commits:** `git rev-list <srcSha>..<branch>` must be empty. If the local branch has commits that
  were not in the merged PR, stop: list them and ask (new PR, cherry-pick, or keep the branch).

## 2. Preview the cleanup (one list, one approval)

Collect the facts, then show every step with its exact command:

| Step | Check first | Command |
|---|---|---|
| Remove the worktree | the branch is checked out in a linked worktree (`git worktree list`) and `git -C <path> status --porcelain` is empty | `git worktree remove <path>` |
| Back to the default branch | the main checkout has no uncommitted changes | `git switch <default>` then `git pull --ff-only` |
| Delete the local branch | step 1 passed | `git branch -d <branch>`; after a squash merge `-d` refuses, then `git branch -D <branch>` (safe because step 1 proved no lost commits; say so in the preview) |
| Delete the remote branch | `git ls-remote --heads origin <branch>` still lists it (Azure DevOps often deletes it on completion) | `git push origin --delete <branch>` |

Never use `--force` on a worktree. A worktree or checkout with uncommitted changes → leave it, list the
files, and ask. Never delete the default branch or a branch that is not the PR's source.

Run the approved steps in order and show each result.

## 3. Update the wiki

Now the change is on the default branch, follow `wiki-sync.md` for the merged range
(`<target>` before the merge `..<mergeSha>`); the PR description lists the pages under "Docs to update
after merge". Approval as usual. Nothing to change → say so in one line. Do this before step 4, so a ticket
or local backlog item is done only after its docs are.

## 4. Move the ticket(s)

```bash
sage sync --plan-out .sage/plans/finish.json
```

From that plan, show only the actions for this PR's tickets (merged PR → `workCompleted`, or done when
`qaSignOff` is false). Dry-run, then `sage apply --plan .sage/plans/finish.json --approve <ids> --execute`
after the user approves. If the team keeps a local backlog (`localBacklog.path`), mark the item done: when
`localBacklog.doneCommand` is set (for example `/backlog done {id}`), offer that command with `{id}` filled
in and do not edit the file yourself; else edit the status line in the file. Then run
`sage local-backlog --sync --local-id <id>` (same approval path).

## 5. Repo's own post-merge steps

If the repo's `CLAUDE.md` or its project skills name steps for after a merge (for example a reconcile of a
decision log or a changelog), offer them by name. Also read the rules that `CLAUDE.md` names for the merge
or the wiki: their steps count too (for example "put the pushed wiki page URLs in a PR comment"). Do not
run steps the user has not seen.

## Output template

```
Finished PR !887 (merged into main on 2026-12-04)
- Worktree ../app-wt-1234 removed · now on main, pulled (3 new commits)
- Branch alex/feat/1234-reset-password deleted locally (remote already gone)
- Wiki: /Auth/Password-reset updated
- Board: #1234 In Progress → Committed (QA signs off)
Next: /sage start
```

## Failure handling

- `git pull --ff-only` fails → the local default branch has its own commits; stop and show them. Never reset.
- `git worktree remove` fails (locked, untracked files) → report it; leave the worktree.
- Remote delete rejected (branch policy, permission) → report; the rest of the cleanup still counts.
