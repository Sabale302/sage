# Workflow: Ship (raise the pull request)

**Purpose:** Take finished work on a ticket branch to an open pull request in one guided run: code review
first, commit, catch up with the default branch, push, create the PR with the ticket linked, then check the
PR build. The pair to `start-work.md` (before) and `finish-work.md` (after merge).

**Triggers:** "raise a PR", "ship it", "open a pull request for this branch", "commit and raise PR",
"push and create the PR", `/sage ship`.

**Writes (each one shown first, done only after the user says yes, unless the user's instructions, for
example `CLAUDE.md`, give standing approval for review -> fix -> draft PR; then do them without stops):** a local commit, a merge of the default
branch into the work branch, `git push` of the work branch, one PR (`az repos pr create`). Never push the
default branch, never `--force`, never rebase a pushed branch, never complete or approve the PR.

## 0. Check where we are (read-only)

```bash
git status --porcelain
git branch --show-current
git fetch origin
```

- **Default branch** (`git.defaultBranch`, or auto-detected): do not ship from it. If it has changes, offer
  `sage start` first (it carries uncommitted changes over to a new work branch).
- **Ticket:** take the id from the branch name (`<dev>/<type>/<id>-<slug>`). No id in the name → ask for
  the ticket, or offer `sage start` to create one. A PR without a linked ticket fails the usual
  "work item must be linked" policy.
- **Existing PR:** `az repos pr list --source-branch <branch> --status active`. If one exists, do steps 1–4
  and 7 only, and report that PR.

## 1. Code review (mandatory)

Run the `code-review` skill on the changes that will go into the PR (`git diff origin/<default>...HEAD`
plus uncommitted changes). Show the findings. Fix the ones the user approves (with standing approval: fix
all, verify, and list each fix in the report). If it found nothing, say so.
Do not skip this step, also when the user only said "raise the PR".

## 2. Commit

Show `git status` and propose one Conventional Commits message:
`<type>(<scope>): <description>` + blank line + `Refs: AB#<id>` (type from the branch). Never stage files
that likely hold secrets (`.env`, credentials, keys); warn if the user asks for them. Commit after the user
agrees. Skip if the tree is clean.

## 3. Catch up with the default branch

```bash
git rev-list --count HEAD..origin/<default>
```

If behind, merge (never rebase a branch that is already pushed): `git merge origin/<default>`.

- **Local backlog conflicts** (`localBacklog.path`): both sides usually added or edited different items.
  Keep every item from both sides; for the same item, keep the newer status. Show the result.
- **Other conflicts:** resolve only when the right answer is clear from both sides; else show the conflict
  and ask. Then run the repo's quick checks (lint/type-check/tests as the repo's `CLAUDE.md` says).

## 4. Push

Show the exact command, then run it after the user agrees:

```bash
git push -u origin <branch>
```

## 5. Draft the PR

- **Title:** the Conventional Commits subject (`feat(auth): let users reset their password`).
- **Description** in plain language (same rules as tickets): what changed for the user, how it was tested,
  anything the reviewer must know (migrations, config, breaking changes). Add `Refs: AB#<id>`.
- **Wiki pages:** list the pages the change touches (`sage wiki-pages`) as links under "Docs to update after
  merge". Do not edit the wiki now: an abandoned PR must not change the docs. `finish-work.md` does it.
- **Reviewers:** only the ones the user names (`--reviewers`); never add people on your own.
- Show the title, description, target branch and linked ticket(s). Create after approval (with standing
  approval: create it at once with `--draft`, and report it).

## 6. Create the PR

On Windows, `az` can drop non-ASCII characters (emoji, em dashes) from the text you send and from its
output, also with `PYTHONIOENCODING=utf-8`. If the description has such characters: create the PR, then set
the description from a UTF-8 JSON file (`{"description": "..."}`) with
`az rest --method patch --uri "<org>/<project>/_apis/git/repositories/<repo>/pullrequests/<id>?api-version=7.1" --resource 499b84ac-1321-427f-aa17-267ca6975798 --body @pr.json`.
Check the result with `curl` and a bearer token (`az account get-access-token --resource 499b84ac-1321-427f-aa17-267ca6975798`),
not with `az repos pr show`: the `az` read-back can lose the characters again.

```bash
az repos pr create --source-branch <branch> --target-branch <default> \
  --title "<title>" --description "<description>" --work-items <id> [<related ids>] [--draft]
az repos pr show --id <new id> --query "{id:pullRequestId,status:status,url:url}"
az repos pr work-item list --id <new id>
```

Read back: the PR exists and the ticket is linked. If the link is missing, add it
(`az repos pr work-item add --id <pr> --work-items <id>`) and read back again.

## 7. Check the PR build

```bash
az repos pr policy list --id <pr> --query "[].{name:configuration.type.displayName,status:status}" -o table
```

Or run `sage pipelines` (rules `pr-build-failing`, `pr-build-missing`). Report the state; do not wait in a
loop. If a build failed, triage it with `pipelines.md` (failure triage), fix on the branch, then repeat steps
1–4 (review, commit, push) for the fix. A re-run of a flaky build needs approval (`queue_pipeline_run`).

## Output template

```
Shipped #1234 "Let users reset their password"
- Review: 2 findings, both fixed (or: no findings)
- Commit: feat(auth): let users reset their password (abc1234)
- Branch: alex/feat/1234-reset-password, merged origin/main (1 conflict in docs/backlog.md, both sides kept), pushed
- PR !887: https://dev.azure.com/... (ticket #1234 linked)
- Checks: build running; work item linked ✓; 1 reviewer required
- After merge: /sage finish
```

## Failure handling

- `az` 401/403/404 → see `SKILL.md` error handling; the commit and push already happened, so re-run from step 5.
- Push rejected (non-fast-forward) → someone pushed to the branch: `git fetch`, merge `origin/<branch>`,
  repeat from step 3. Never force-push.
- PR create fails with "an active pull request already exists" → report that PR (step 0 missed it).
