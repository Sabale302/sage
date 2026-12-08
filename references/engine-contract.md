# SAGE Engine Contract

Authoritative data contracts for the SAGE engine (`scripts/`). Workflows, analyzers, adapters, the CLI and
anything that produces a snapshot by other means (e.g. Azure DevOps MCP tools) must conform to this file.
All dates are ISO-8601 strings (`2026-11-20T12:00:00Z`). Identities are **display names only** (no e-mails).

## 1. Snapshot (`.sage/snapshot.json`)

The single input to every analyzer. Produced by `sage collect` (live), by Claude from MCP tool output, or by
a fixture. Missing sections must be **absent or empty with a warning**, never invented.

```jsonc
{
  "meta": {
    "schemaVersion": 1,
    "source": "azure-cli | pat | mcp | mock | git-only",
    "collectedAt": "2026-11-20T12:00:00Z",
    "organization": "https://dev.azure.com/<org>", "project": "<project>", "team": "<team>", "repository": "<repo>",
    "projectId": "<guid|null>", "repositoryId": "<guid|null>",
    "lookbackDays": 14,
    "warnings": ["string — every collection step that failed or was skipped, with reason"]
  },
  "processStates": { "<WorkItemType>": [{ "name": "Active", "category": "InProgress" }] },
  "sprint": { "id": "<guid>", "name": "Sprint 12", "path": "Proj\\Sprint 12", "startDate": "...", "finishDate": "...", "timeFrame": "current" } | null,
  "iterations": [ /* same shape as sprint, all team iterations */ ],
  "workItems": [{
    "id": 101, "rev": 7, "type": "Product Backlog Item", "title": "...", "state": "Committed", "reason": null,
    "assignedTo": "Display Name" | null, "iterationPath": "Proj\\Sprint 12", "areaPath": "Proj",
    "tags": ["Blocked"], "description": "<html>", "acceptanceCriteria": "<html>",
    "storyPoints": 5 | null, "remainingWork": 3 | null, "originalEstimate": null, "priority": 2 | null,
    "backlogPriority": 1000.5 | null, "blocked": true | false | null, "targetDate": null,
    "createdDate": "...", "createdBy": "...", "changedDate": "...", "changedBy": "...", "stateChangeDate": "...",
    "activatedDate": null, "resolvedDate": null, "closedDate": null, "commentCount": 2 | null,
    "parentId": 50 | null,
    "relations": [
      { "kind": "parent|child|predecessor|successor|related|duplicate|duplicate-of|other", "targetId": 50 },
      { "kind": "commit", "sha": "abc123..." }, { "kind": "pullRequest", "prId": 42 }, { "kind": "branch", "name": "feature/101-x" }
    ],
    "url": "https://dev.azure.com/<org>/<project>/_workitems/edit/101",
    "inSprint": true,
    "history": { "iterationChanges": [{ "date": "...", "from": "...", "to": "..." }],
                 "stateChanges":     [{ "date": "...", "from": "...", "to": "..." }] }
  }],
  "comments": { "101": [{ "id": 1, "text": "<html>", "createdBy": "...", "createdDate": "..." }] },
  "git": {
    "available": true, "repoPath": "...", "currentBranch": "feature/101-x", "defaultBranch": "main", "since": "...",
    "status": { "staged": [], "modified": [], "untracked": [], "deleted": [], "conflicted": [] },
    "branches": [{ "name": "feature/101-x", "ref": "refs/heads/feature/101-x", "isRemote": false, "lastCommitDate": "...", "sha": "..." }],
    "commits": [{ "sha": "...", "author": "Name", "date": "...", "parents": [], "isMerge": false, "subject": "...", "body": "...",
                  "files": ["src/a.js"], "branches": ["feature/101-x"], "onDefault": false }],
    "tags": [{ "name": "v1.2.0", "date": "..." }], "warnings": []
  },
  "pullRequests": [{ "id": 42, "title": "...", "description": "...", "status": "active|completed|abandoned", "isDraft": false,
                     "sourceBranch": "feature/101-x", "targetBranch": "main", "createdBy": "...", "creationDate": "...",
                     "closedDate": null, "mergeStatus": "succeeded", "lastMergeCommit": null,
                     "reviewers": [{ "name": "...", "vote": 10, "isRequired": false }], "workItemIds": [101], "url": "..." }],
  "wiki": { "available": true, "name": "<wiki>", "pages": [{ "path": "/Setup", "content": "markdown", "eTag": null }] },
  "repoScan": { "available": true, "files": [], "docs": [], "envVars": [{ "name": "X", "files": [] }],
                "routes": [{ "method": "GET", "path": "/api/x", "file": "..." }], "scripts": [], "makeTargets": [] },
  "capacity": [{ "member": "Name", "capacityPerDay": 6, "daysOff": [] }] | null,
  "history": { "sprints": [{ "name": "Sprint 11", "path": "...", "startDate": "...", "finishDate": "...",
                             "completedPoints": 21, "totalPoints": 30, "completedCount": 9, "totalCount": 14 }] },
  "pipelines": { "available": true, "truncated": false, "timelinesLimited": false, "workItemsLimited": false,
                 "definitions": [{ "id": 12, "name": "CI", "path": "\\", "queueStatus": "enabled" }],
                 "runs": [{ "id": 345, "buildNumber": "20261120.3", "definitionId": 12, "definitionName": "CI",
                            "status": "notStarted|inProgress|completed|cancelling|postponed",
                            "result": "succeeded|partiallySucceeded|failed|canceled" | null, "reason": "individualCI",
                            "sourceBranch": "refs/heads/main | refs/pull/42/merge", "branch": "main", "sourceVersion": "<sha>",
                            "prId": 42 | null, "requestedFor": "Display Name", "queueTime": "...", "startTime": "...", "finishTime": "...",
                            "durationMinutes": 7.5 | null, "url": "https://dev.azure.com/<org>/<project>/_build/results?buildId=345",
                            "workItemIds": [101],
                            "failedSteps": [{ "name": "Run tests", "type": "Stage|Job|Task", "result": "failed", "errorCount": 3,
                                              "issues": ["first 3 error messages, 300 chars each"] }] }] }
}
```

Optional (present only when configured):
`"localBacklog": { "available": true, "path": "docs/backlog.md", "items": [{ "id": "B-12", "slug": "...", "status": "in-progress", "adoId": 101, "line": 7 }] }`
(`config.localBacklog.path`) and
`"notes": { "available": true, "dirs": ["docs/sessions"], "notes": [{ "path": "...", "ids": [101], "localIds": ["B-12"], "mtime": "...", "outcome": "markdown|null" }], "truncated": false }`
(`config.notes.dirs`). `pipelines` is `{ "available": false, "definitions": [], "runs": [] }` when Azure Pipelines
was not read (`collect --no-pipelines`, `azureDevOps.pipelines.enabled: false`, no live adapter, or an error such as
HTTP 403 — see `meta.warnings`). `failedSteps` is filled only for the newest `maxTimelines` failed runs and
`workItemIds` for at most 60 runs; the flags `truncated` / `timelinesLimited` / `workItemsLimited` say when a cap applied.
`sync` findings that propose closing an item may carry `data.definitionOfDone` (path),
`data.localBacklogId` and `data.notes` (newest first, at most 3).

`inSprint` is set by the collector (item belongs to `snapshot.sprint`). `history` per item is optional
(`collect --updates`). `snapshot.history.sprints` must contain only real data.

## 2. Finding

Every analyzer returns `{ findings: Finding[], metrics: object, gaps: string[] }`.
`gaps` lists data that was missing and therefore NOT analyzed (shown in every report).

```jsonc
{
  "id": "SYNC-003",                    // <PREFIX>-<nnn>, stable within a run
  "module": "audit|sync|health|backlog|code-to-board|wiki|pulse|retro|release|daily|planning|pipelines",
  "rule": "done-without-evidence",     // kebab-case rule id (catalogue in references/audit-rules.md)
  "severity": "critical|high|medium|low|info",
  "title": "PBI 104 is Done but has no linked PR or commit",
  "evidence": ["state=Done since 2026-11-18", "no commit/PR references #104 in last 14 days"],
  "workItemIds": [104],
  "source": "azure-boards|git|pull-requests|wiki|repo-scan|pipelines|combined",
  "recommendation": "Ask the assignee to link the PR or confirm completion.",
  "automatable": false,
  "requiresApproval": true,
  "confidence": 0.9,
  "proposedActions": []
}
```

## 3. Action and Plan

```jsonc
// Action
{ "id": "A-001", "type": "add_comment|update_state|update_fields|create_work_item|add_link|update_wiki|queue_pipeline_run",
  "workItemId": 101, "findingId": "SYNC-003",
  "payload": {
    // add_comment:      { "html": "<p>...</p>" }
    // update_state:     { "from": "Committed", "to": "Done", "expectedRev": 7 }
    // update_fields:    { "fields": { "System.Tags": "a; b" }, "expectedRev": 7 }
    //                   System.AssignedTo: write "Display Name <account>"; a bare account applies but read-back reports verified=false
    // create_work_item: { "type": "Task", "fields": { "System.Title": "..." }, "parentId": 50,
    //                     "state": "Closed|null", "relations": [{ "kind": "related", "targetId": 12 }] }
    //                     (state: create, then move; relations: links added with the create)
    // add_link:         { "kind": "parent|related|predecessor|successor|pullRequest", "targetId": 50, "prId": 42 }
    //                     (kind parent: also "fromParentId": 40|null, the parent the plan saw; the executor replaces
    //                     that parent link in one update, and skips when the parent changed since the plan)
    // update_wiki:      { "path": "/Setup", "content": "full new markdown", "eTag": "\"...\"", "summary": "what changed" }
    // queue_pipeline_run: { "definitionId": 12, "definitionName": "CI", "sourceBranch": "refs/heads/main", "sourceVersion": "<sha>|null" }
    //                     (workItemId is null)
  },
  "evidence": ["..."], "confidence": 0.95, "reason": "PR 42 linked to #101 merged into main 2026-11-19",
  "approval": "required|auto|never",
  "idempotencyKey": "update_state:101:Done" }

// Plan file (.sage/plans/<timestamp>-<module>.json)
{ "planId": "20261120T120000Z-sync", "createdAt": "...", "module": "sync", "mode": "propose",
  "snapshotCollectedAt": "...", "actions": [], "skipped": [{ "action": {}, "reason": "..." }] }
```

Executor guarantees (`scripts/lib/execute.js`): dry-run unless `--execute`; only actions whose id is in
`--approve` (or `approval=auto` and confidence >= `autoApproveMinConfidence`) run; `approval=never` never runs;
mode `read-only` refuses all writes; re-reads the work item first (rev/state drift => skip); comment dedupe
against live comments; never writes a state outside verified process states or in `protected.neverTransitionTo`,
unless `protected.allowTransitionTo[<plan module>]` lists that state (defaults: `backlog-drop` and
`backlog-merge` → `Removed`; the check uses the plan's `module`, also for `create_work_item.payload.state`);
never deletes; verifies every write by reading back; appends JSONL to `.sage/logs/actions.jsonl`.
`queue_pipeline_run`: `sourceBranch` must be `refs/heads/...` and `definitionId` a positive integer (else skipped);
skipped when a run of that pipeline on that branch is queued or running, or when the newest completed run on
`sourceVersion` already passed; read back with `getBuild` (verified = same definition). Pipelines are never
canceled, deleted or edited.

## 4. CLI (`node scripts/sage.js <command> [flags]`)

Config lookup: `--config`, then `<repo>/.sage/config.yaml` and `<repo>/sage.config.yaml` (only with
`--repo <repo>`), `$SAGE_CONFIG`, `./.sage/config.yaml`, `./sage.config.yaml`, `<skill-dir>/config/config.yaml`.
With `--repo`, execution logs go to `<repo>/.sage/logs`; without it, to `./.sage/logs`.

| Command | Purpose | Writes? |
|---|---|---|
| `doctor` | Environment, config, auth and connectivity check | no |
| `init [--dir .sage]` | Copy example config + policies into the target repo | local files only |
| `collect [--out .sage/snapshot.json] [--days N] [--history N] [--comments] [--updates] [--no-wiki] [--no-prs] [--no-pipelines]` | Build a snapshot (`--no-pipelines` skips Azure Pipelines) | local file |
| `audit` | Full audit (all rule families, CI pipelines included) | no |
| `sync` | Smart ticket sync analysis + proposed actions | no |
| `health` | Sprint health | no |
| `pulse` | Project pulse | no |
| `backlog` | Backlog refinement | no |
| `code-to-board` | Code ↔ board associations | no |
| `wiki` | Wiki/documentation drift | no |
| `retro` | Retrospective data pack | no |
| `release-notes [--from <ref>] [--to <ref>]` | Release notes from git range + work items | no |
| `daily [--hours 24]` | Daily scrum digest | no |
| `plan-sprint` | Sprint planning data pack | no |
| `pipelines` | CI pipelines: broken default branch, repeated failures, flaky runs, failing PR builds, PRs with no completed build, done items with a failing build, stuck runs, slowdowns; may propose `queue_pipeline_run` | no |
| `apply --plan <file> [--approve A-001,A-002 \| --approve all] [--execute]` | Execute approved actions. Never uses a `protected.allowTransitionTo` exception (the plan file is not trusted) | **only with --execute** |
| `comment --id N --text "..." [--execute]` | One-off evidence comment with dedupe | **only with --execute** |
| `run-pipeline --definition <id> [--branch main] [--commit <sha>] [--execute]` | Queue one pipeline run (branch default = default branch, normalized to `refs/heads/...`); one-action plan, preview without `--execute` | **only with --execute** |
| `start [--all-sprints]` | List my open tickets (current sprint) | no |
| `start --id N [--take] [--commit-type t] [--scope s] [--dev name] [--no-branch\|--no-sprint\|--no-comment] [--repo path] [--execute]` | Start work: assign, move into sprint, move to the verified "started" state, comment (only if `startWork.comment: true`), create/switch local branch `<dev>/<type>/<id>-<slug>` | **only with --execute** (board actions auto-approved via `policies.startWork.approval`; branch is local, never pushed) |
| `start --new --wi-type T --title "..." [--description ..] [--ac ..] [--parent N] [--force] [--approve A-001] [--execute]` | Create a ticket (duplicate check), then start it | **only with --execute + --approve** |
| `start ... --local-id <id>` | Also write `- **<linkLabel>:** #<N>` under that item of `localBacklog.path` | local file, **only with --execute** |
| `wiki-pages [--base <ref>] [--format json]` | Wiki pages that document the files changed on this branch (`wiki.pageMap`, `wiki.ignore`) → `{pages: [{page, files, file, exists}], unmapped, ignored}` (`file`/`exists` null without `wiki.localPath`) | no |
| `wiki-template --page <path> [--format json]` | Seed for a new page from `wiki.pageTemplate` → `{page, title, file, exists, order: {file, name, listed}, content, warnings}` (`file`/`order` null without `wiki.localPath`); writes nothing | no |
| `local-backlog [--format json]` | Compare `localBacklog.path` with tickets → `{unlinked, missing, mismatches, linked}` | no |
| `local-backlog --sync [--local-id <id>] [--plan-out f] [--approve A-001\|all] [--execute]` | Plan `update_state` actions file → board: `inProgressStatuses` + ticket Proposed → workStarted; `doneStatuses` + ticket open → completion state (`qaSignOff`); `droppedStatuses` → Removed (skipped while `protected.neverTransitionTo` has it). Never moves a ticket back. JSON adds `{sync: {blocked, unchanged}, plan, execution}` | **only with --execute + --approve** |
| `local-backlog --migrate [--local-id <id>] [--plan-out f] [--approve A-001,links\|all] [--execute]` | One-time move of the file to the board (plan module `local-backlog-migrate`): link each unlinked item to the ticket that carries `localBacklog.ticketTags` (first tag required, the rest narrow; a Story with child Tasks counts once, by its root); create a ticket for the rest (`capture.typeByTag`, `migrateTags`, state from the item's status, `done` honours `qaSignOff`; blocked when the description is shorter than `minDescriptionLength`, or when the type is in `workItems.requireParent` and `parentRule` is `refuse` — a warning in the evidence with `warn`); propose file-ahead state moves. Board-ahead drift is reported only. Writes `ado:` links for created tickets only with `--execute`; links to tickets found by tag also need `links` (or `all`) in `--approve`. Reads at most 5000 tickets, newest first (warning when capped); re-runs skip linked items. JSON: `{path, items, alreadyLinked, matched, ambiguous, blocked, boardAhead, plan, execution, links}` | **only with --execute + --approve**; links to found tickets need `--approve links` or `all` |
| `item find --text "..."` | Open tickets ranked by word overlap with the text (`capture.findLimit`, `capture.findMinSimilarity`); judge by meaning | no |
| `item find --parent N [--wi-type T] [--text "..."]` | Only the open children of N (one type with `--wi-type`): all of them by id, or ranked by the text. N must exist (exit 1 if not); a closed N gives a warning | no |
| `item add --title ".." [--description ..] [--tag t \| --wi-type T] [--related 1,2] [--parent N] [--force]` | Plan module `backlog-add`: `create_work_item` (type from `capture.typeByTag` / `defaultType`, `capture.tags`, `iterationPath`, `areaPath`, `related` relations). Refused when an open ticket has a similar title, unless `--force`. The parent checks of `workItems.requireParent` / `hierarchy` / `parentRule` apply; a Removed parent is refused, a finished one warns. A refusal is a "Stopped" report (exit 1, `refused` in JSON) | **only with --execute + --approve** |
| `item add --extend N --title ".." [--description ..] [--related 1,2]` | Plan module `backlog-add`: dated comment on #N + `related` links; no new ticket. `--parent` with `--extend` is a usage error (move a ticket with `item parent`) | **only with --execute + --approve** |
| `item done --id N [--note ".."]` | Plan module `backlog-done`: outcome comment + completion state (`qaSignOff`). Refused for a finished or removed ticket | **only with --execute + --approve** |
| `item drop --id N --reason ".."` | Plan module `backlog-drop`: reason comment + removed state (allowed by `allowTransitionTo`). Reason required | **only with --execute + --approve** |
| `item merge --keep N --ids A,B` | Plan module `backlog-merge`: on N, one comment that copies the title and description of A, B + `related` links; on A, B: "Merged into #N" + removed state | **only with --execute + --approve** |
| `item parent --id N --parent M` | Plan module `backlog-parent`: one `add_link` of kind `parent` (#M replaces the old parent of #N). The `workItems.hierarchy` type check applies: a warning, or refused with `parentRule: refuse`. Refused when #M is removed or already the parent, or when #M sits under #N (loop); warns when #M is finished, or Proposed while #N has started. When the loop check cannot read every ticket above #M: a warning, or refused with `parentRule: refuse` | **only with --execute + --approve** |
| `remind [--hook]` | Reminders: ticket of the current branch, my open tickets, merged-but-not-done, open PR. `--hook`: one short line, time-limited, always exit 0 | no |
| `hooks install\|uninstall [--user] [--repo path]` | Add/remove a Claude Code `SessionStart` hook running `remind --hook` in `<repo>/.claude/settings.json` (or `~/.claude/settings.json` with `--user`); never overwrites unreadable JSON | local file |

`item` flags: `--approve`, `--execute`, `--plan-out <file>`, `--format json` → `{command, warnings, candidates,
items, refused, plan, execution}`. Exit: 1 refused/usage, 2 a write failed or no Azure DevOps.

`start` config (`config.startWork`): `branchTemplate` (default `{dev}/{type}/{id}-{slug}`), `devName`,
`slugMaxLength`, `typeByWorkItemType` (default `Bug: fix`), `defaultType` (`feat`), `createBranch`, `fetchBase`,
`comment`, `moveToCurrentSprint`, `startParents` (default true: parents still in a Proposed state start too, except a parent assigned to someone else, which stays as is with a warning). Policies (`policies.startWork`): `approval` (per action type, layered over
`approval.actions`) and `duplicateCheck`. `--as "<name>"` stands in for the signed-in user with the mock adapter.
`--format json` returns `{mode: list|create|start, me, sprint, items|draft, duplicates, refused, warnings, item,
created, branch, plan, execution, git, commit, next}`. Exit: 1 refused/usage, 2 a write or the branch failed.

Common flags for analysis commands: `--snapshot <file>` (analyze an existing snapshot; otherwise collect live),
`--config <file>`, `--format md|json` (default md), `--out <file>`, `--plan-out <file>` (write proposed actions
as a plan), `--now <iso>` (fixed clock for reproducible runs), `--fail-on-critical`. Exit codes: 0 ok,
1 usage/config error, 2 integration error, 3 critical findings (only with `--fail-on-critical`).
