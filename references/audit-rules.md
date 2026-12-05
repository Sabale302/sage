# SAGE Rule Catalogue

Every `rule` id the engine emits (`scripts/lib/analyze/*`). Findings follow the schema in
[engine-contract.md](engine-contract.md) §2. Severity shown is the default; `audit` merges findings with the same
rule + work items (keeping the highest severity) and re-numbers them `AUD-nnn`.

**Automatable** = the finding carries a proposed action that `apply` can execute. Every action needs approval
according to `policies.approval` (default `required`) and is skipped below `evidence.minConfidenceToPropose`.
Contextual (text-similarity) matches are never automatable.

## Ticket sync (`sync`, Module B)

| Rule | Severity | Trigger | Evidence | Recommended action | Automatable | Approval |
|---|---|---|---|---|---|---|
| `completed-work-not-reflected` | high | Open item linked (PR link / explicit ID) to a PR **merged into the default branch**, no other active PR or open child | PR id, title, merge date, match provenance | `update_state` to `completionTarget()` (`workCompleted`; `workDone` when `qaSignOff: false`) + evidence `add_comment`. If other work is open: progress comment only. If no verified target state: no state action, finding says to configure `workItems.transitions`. `qaSignOff: true`: never a done state — item already in the hand-off state is not a finding; otherwise comment only, QA moves it on. `qaSignOff: false`: Resolved items are checked too | yes | required |
| `work-started-not-reflected` | medium | Proposed-category item has explicit commit/branch/PR activity | commits, branches, PRs with provenance | `update_state` to `targetState('workStarted')` (only if resolvable) | yes | required |
| `progress-not-reflected` | low | In-progress item has explicit dev activity after its last board change | activity list with dates | evidence `add_comment` (progress) | yes | required |
| `stale-in-progress` | medium | In-progress item (not Feature/Epic), no board change and no dev activity for > `thresholds.staleDays` | last change, last activity | Ask assignee whether blocked / re-plan | no | — |
| `done-without-evidence` | high | Done/Resolved item of `workItems.evidenceRequiredTypes`, in sprint or closed within lookback, with no commit/branch/PR/artifact link | state + date, absence of references | Ask assignee to link PR/commit or confirm no-code completion | no | — |
| `activity-after-done` | medium | Explicit commits dated after the item's closed/state-change date | commits after close | Consider a follow-up item instead of reusing a Done item | no | — |
| `unplanned-work` | medium | Commits since sprint start reference an open item **not** in the current sprint | iteration path, commits | Discuss with PO: pull into sprint or pause | no | — |
| `commit-without-work-item` | low | Non-merge commits with no ID in message/branch and no ADO commit link (one finding per author) | commit shas + subjects | Reference work items (`AB#123`) | no | — |
| `duplicate-title` | low | Two open items with title similarity ≥ `thresholds.duplicateTitleSimilarity` | both titles, similarity | Close one as duplicate or clarify | no | — |

## Sprint health (`health`, Module E)

| Rule | Severity | Trigger | Evidence | Recommended action | Automatable | Approval |
|---|---|---|---|---|---|---|
| `blocked-item` | high | Blocked field = Yes or tag in `workItems.blockedTags` (also emitted by `daily`) | field/tags, assignee, state | Raise in Daily Scrum | no | — |
| `dependency-not-done` | high (in progress) / medium | Predecessor link to an item that is not Done | predecessor state, sprint membership | Sequence predecessor or renegotiate | no | — |
| `capacity-overload` | high | Person's remaining work > capacity/day × remaining weekdays × `overloadFactor` (only with capacity data) | remaining h, capacity h | Rebalance / renegotiate scope | no | — |
| `wip-limit-exceeded` | medium | Person has > `thresholds.wipPerPerson` items in progress | item list | Finish before starting; swarm | no | — |
| `unassigned-sprint-item` | medium | Open sprint item without assignee (backlog module: tasks) | state, iteration | Agree an owner | no | — |
| `missing-estimate` | low (sprint) / info (backlog) | Backlog item without story points/effort | empty field | Estimate with the team | no | — |
| `missing-acceptance-criteria` | medium | Requirement-type item with empty Acceptance Criteria (also `backlog`) | empty field | Agree AC with PO (backlog adds a placeholder draft) | no | — |
| `in-progress-no-activity` | medium | In-progress sprint item with no commit/branch/PR evidence on itself, its parent or children (also `code-to-board`) | state, absence of references | Confirm work / link branches | no | — |
| `not-started-late` | medium | Proposed-category sprint item after `notStartedAfterSprintFraction` of the sprint elapsed | elapsed days | Discuss feasibility | no | — |
| `scope-creep` | medium | Sprint item created > 1 day after sprint start, or `history.iterationChanges` into the sprint after start | created/moved dates | Make scope change visible | no | — |
| `carryover` | low | `history.iterationChanges` from a past iteration into the current sprint (needs `collect --updates`) | from-iteration, date | Discuss in Retrospective | no | — |

Health also reports facts in metrics (progress by state category, estimate coverage, elapsed days, workload) and
velocity **only** from `snapshot.history.sprints`; otherwise a gap "insufficient historical data".

## Backlog refinement (`backlog`, Module H)

| Rule | Severity | Trigger | Evidence | Recommended action | Automatable | Approval |
|---|---|---|---|---|---|---|
| `title-quality` | low | Title shorter than `minTitleLength`, longer than `maxTitleLength`, vague (generic verb, ≤ 3 words) or all caps | title, problems | Rewrite (suggestion text only) | no | — |
| `missing-description` | medium | Description shorter than `minDescriptionLength` | length | Describe problem/users/outcome (outline suggestion) | no | — |
| `missing-priority` | low | Priority empty | empty field; parent, blocked-item or backlog-order evidence when present | Confirm the proposed priority (suggestion text, `data.proposedPriority`), else ask the PO | no | — |
| `missing-parent` | low | Type in `workItems.requireParent` without parent | expected parent types | Link to Feature/Epic | no | — |
| `invalid-hierarchy` | medium | Parent type not allowed by `workItems.hierarchy[type]` | parent, allowed types | Re-parent (`sage item parent`) | no | — |
| `parent-behind-child` | low | Parent in a Proposed state while a child is InProgress, Resolved or Completed | child states | Move the parent to its started state; when all the children are done, check if the parent has more work, else close it | no | — |

(`missing-acceptance-criteria`, `missing-estimate`, `unassigned-sprint-item`, `duplicate-title` are shared — see above.)

## Code ↔ board (`code-to-board`, Module G)

| Rule | Severity | Trigger | Evidence | Recommended action | Automatable | Approval |
|---|---|---|---|---|---|---|
| `pr-without-work-item` | medium | Active/completed PR with no linked item and no ID in title/description/branch | status, branch, author | Link PR (enable branch policy) | no | — |
| `pr-link-missing` | low | PR title/description/source branch **explicitly** contains an existing item ID that is not linked | where the ID was found | `add_link` kind `pullRequest` | yes | required |
| `untracked-branch` | low | Local branch with recent commits, no ID in name or commits (ignored branches excluded) | commit count, last commit | Rename or reference item | no | — |
| `reference-to-unknown-item` | medium (low in release) | ID referenced in commits/branches/PRs but not returned by Azure DevOps | referencing commits/PRs | Check ID | no | — |
| `reference-to-removed-item` | medium (low in release) | Code activity references an item in the Removed category | state, commits/PRs | Restore or re-link | no | — |
| `contextual-match` | info | Untracked commit whose subject+files are similar (≥ `contextualMinSimilarity`) to an open item title; confidence ≤ `contextualMaxConfidence` | similarity, files, title | Suggestion only — link manually if correct | **never** | — |
| `docs-relevant-change` | info | Commits touching config/API/env/build files | changed files | Run `sage wiki` | no | — |

## Documentation drift (`wiki`, Module D)

| Rule | Severity | Trigger | Evidence | Recommended action | Automatable | Approval |
|---|---|---|---|---|---|---|
| `undocumented-env-var` | medium | Env var read in code (repoScan) not mentioned in any doc page | files reading it | Document on setup page | no* | — |
| `stale-doc-env-var` | low (confidence 0.5) | `UPPER_SNAKE` token in docs not found in code/.env.example | page paths | Verify and correct docs | no* | — |
| `doc-npm-script-missing` | medium | `npm run X` in docs where X is not a package.json script | page, existing scripts | Fix command | no* | — |
| `doc-broken-file-path` | medium | Backticked repo-relative path in docs that does not exist | page, file count | Fix path | no* | — |
| `undocumented-route` | low | HTTP route declared in code whose path is not mentioned in docs | method, path, file | Document routes | no* | — |
| `undocumented-changed-area` | low | Recently changed top-level area (or `src/<area>`) not mentioned in docs | area, commit count | Consider docs | no* | — |

\* Claude drafts page content per the workflow; `proposeWikiUpdate(page, content, summary)` turns an approved
draft into an `update_wiki` action (approval required, eTag-checked, never for `repo:/` pages).

## CI pipelines (`pipelines`, Module L)

Input: `snapshot.pipelines` (Azure Pipelines runs). Missing → gap "Azure Pipelines data unavailable — CI checks
not performed" and no findings. Default branch = `git.defaultBranch` of the snapshot, else config, else `main`.
Canceled runs are ignored when picking the "newest completed" run.

| Rule | Severity | Trigger | Evidence | Recommended action | Automatable | Approval |
|---|---|---|---|---|---|---|
| `default-branch-broken` | critical (confidence 0.6 when the same commit also passed) | Newest completed run of a pipeline on the default branch failed | run number, finish time, requested-for, commit, failed steps + first error, fail streak, last passing run | Fix forward or revert; ask the person who triggered it (re-run first when the commit also passed) | no | — |
| `pipeline-failing-repeatedly` | high | ≥ `thresholds.pipelineFailStreak` newest completed runs failed for the same pipeline + branch (not the default branch — folded into `default-branch-broken`; not `refs/pull/*` — see `pr-build-failing`) | run numbers, failed steps | Ask the branch owner to look at the failing step | no | — |
| `flaky-pipeline` | medium | Same pipeline + same commit has both a failed and a passed run | commit, failed and passed run numbers | If the newest default-branch run is a failure on such a commit: `queue_pipeline_run` (confidence 0.8, "likely flaky; re-run"); otherwise find and fix the unstable step | yes (re-run case only) | required |
| `pr-build-failing` | high | Active PR whose newest completed PR run (per pipeline; `prId` or `refs/pull/<id>/merge`) failed | pipeline, run, failed steps, PR author | Ask the PR author to fix the build | no | — |
| `pr-build-missing` | high | Active PR with at least one pipeline whose PR runs in the window were **all canceled** (no queued or running run left): the pipeline has no pass or fail result, so the PR would otherwise look green. Not raised for a PR with no run in the window (cannot be told apart from a build older than the window) | pipeline, canceled run numbers and times, PR author | Ask the PR author to queue the PR build again; do not approve or merge until it passes | no | — |
| `done-with-failing-build` | high | Done/Resolved work item whose newest linked run (`run.workItemIds`) failed | state, run, failed steps | Ask the assignee whether the work is really done | no | — |
| `stuck-run` | medium | Run `notStarted`/`inProgress` queued longer than `thresholds.pipelineStuckHours` | status, queue time, branch | Check the agent pool and pending approvals/checks (SAGE never cancels) | no | — |
| `pipeline-slowdown` | low | On the default branch, median duration of the newest 5 succeeded runs > `thresholds.pipelineSlowdownFactor` × median of the 5 before (needs ≥ 10 succeeded runs, else skipped) | both medians, factor | Check what changed in the pipeline | no | — |

`audit` runs these rules as the `pipelines` family (`sourceModule: pipelines`); `pulse` repeats the critical/high
ones and adds `metrics.ci` (runs, pass rate, failed, queued or running, pipelines failing on the default branch,
failing PR builds, PRs with no completed build, flaky pipelines, stuck runs).

Metrics: `totals` (runs, succeeded incl. partially succeeded, failed, canceled, inProgress, pass rate) and per
pipeline (runs, pass rate, failed, median minutes, last default-branch result, last run URL). Gaps are added when
runs, failed-step details or linked work items were capped.

## Audit data quality (`audit`, Module A)

| Rule | Severity | Trigger | Evidence | Recommended action | Automatable | Approval |
|---|---|---|---|---|---|---|
| `collection-warnings` | info | `meta.warnings` not empty | warnings | Review Data gaps | no | — |
| `default-state-classification` | low | A state was classified only by default process names (not config / discovered process) | type: state pairs | Collect live or set `workItems.states.categories`; no state writes for unverified states | no | — |
| `no-current-sprint` | medium | Work items present but no sprint determined | — | Configure team / `sprint.current` | no | — |

## Other modules

| Rule | Module | Severity | Trigger | Automatable |
|---|---|---|---|---|
| `stale-pull-request` | pulse | medium | Active PR open longer than `thresholds.prStaleDays` | no |
| `release-item-not-done` | release | low | Work item in the release range is not Done/Resolved | no |
| `release-untracked-commits` | release | info | Commits in the range reference no work item (listed under "Other changes") | no |
| `not-ready-for-planning` | planning | low | Proposed backlog item missing acceptance criteria, estimate or priority | no |

`pulse` also repeats critical/high audit findings, CI included (`PULSE-nnn`); `retro` repeats health findings (`RETRO-nnn`)
and derives discussion prompts from them; `daily` emits `blocked-item`.

## Board configuration (manual check — not in the engine yet)

| Rule | Severity | Trigger | Evidence | Recommended action | Automatable | Approval |
|---|---|---|---|---|---|---|
| `board-column-state-mismatch` | critical | A team board column maps a state that the process does not have (for example Scrum `Approved`/`Committed`/`Done` on an Agile project), or a backlog type has no column mapping. The board then shows no cards | `GET work/boards/{board}/columns` compared with `wit/workitemtypes/{type}/states` | Map each column to a real process state for every type on that backlog level | no | required |
