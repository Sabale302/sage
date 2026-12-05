# Module: Governance

**Responsibilities:** decide whether a proposed write may run, enforce limits and protections, keep the
audit trail, and support rollback.

**Engine files:** `scripts/lib/config.js` (`DEFAULT_POLICIES`, validation), `config/policies.yaml`,
`scripts/lib/execute.js` (enforcement, audit log).

## Policy file (`config/policies.yaml`, or `policies.yaml` next to the active config, or `policiesFile`)

| Key | Default | Meaning |
|---|---|---|
| `mode` | `propose` | `read-only` – refuse all writes · `propose` – plans only; execute approved IDs · `apply` – execute approved IDs and `auto` actions |
| `approval.default` | `required` | Fallback for action types not listed |
| `approval.actions.<type>` | `required` | Per type: `required` · `auto` · `never` |
| `approval.autoApproveMinConfidence` | `0.95` | Minimum confidence for `auto` actions |
| `limits.maxActionsPerRun` | `25` | Cap per `apply` run |
| `limits.maxCommentLength` | `4000` | Characters |
| `limits.maxCreatesPerRun` | `5` | New work items per run |
| `approval.actions.queue_pipeline_run` | `required` | Re-run (queue) an Azure Pipelines pipeline |
| `thresholds.*` | see file | Rule thresholds (stale days, WIP, similarity, ...) |
| `thresholds.pipelineFailStreak` | `3` | Failed runs in a row (same pipeline + branch) → `pipeline-failing-repeatedly` |
| `thresholds.pipelineStuckHours` | `6` | Run still queued/running after N hours → `stuck-run` |
| `thresholds.pipelineSlowdownFactor` | `1.5` | Newest 5 green runs vs. the 5 before → `pipeline-slowdown` |
| `evidence.minConfidenceToPropose` | `0.7` | Below → not proposed |
| `evidence.contextualMaxConfidence` | `0.6` | Cap for contextual matches |
| `evidence.contextualMinSimilarity` | `0.3` | Below → not even suggested |
| `protected.neverModifyFields` | Id, CreatedBy, CreatedDate, Rev | Never written |
| `protected.neverTransitionTo` | `[Removed]` | States never written |
| `protected.allowTransitionTo` | `backlog-drop`, `backlog-merge` → `[Removed]` | Exceptions per plan module; each move still needs approval of its action id. Add `local-backlog-migrate` only in a temporary policies file for a migration run. A policies file that sets this map replaces the defaults (list every module you want). `sage apply --plan` never uses these exceptions |
| `protected.neverDelete` | `true` | SAGE has no delete operation |

## Approval matrix

| Mode → / approval ↓ | read-only | propose / apply |
|---|---|---|
| `never` | blocked | blocked |
| `required` | blocked | runs only if ID in `--approve` (or `--approve all`) **and** `--execute` |
| `auto` | blocked | runs with `--execute` when ID approved, or confidence ≥ `autoApproveMinConfidence` |

The executor treats `propose` and `apply` identically; the difference is conversational — in `propose`
Claude always presents the plan and asks before executing, and should not rely on `auto` approvals.

Plus, always: dry run without `--execute`; rev/state drift → skip; duplicate comment → skip; unverified or
protected state → skip; protected field → skip; limits enforced.

Recommended setup: keep `propose` and all `required`. Consider `auto` only for low-risk types
(e.g. `add_link` with explicit PR evidence) after the team has reviewed several runs.

## Audit log

`.sage/logs/actions.jsonl` — append-only JSON lines: timestamp, plan ID, action ID, type, work item / page,
status (`applied`, `skipped`, `failed`, `dry-run`, `not-approved`), reason, before/after summary. No secrets.

## Rollback guidance

SAGE never deletes, so every change is reversible by hand:
- **Comment** – edit or delete it in Azure Boards (comments are versioned).
- **State / fields** – the work item History tab shows previous values; restore them (or ask SAGE to propose
  an `update_fields`/`update_state` back, with approval).
- **Link** – remove the link in the item's Links tab.
- **Created item** – reuse it, or remove it with `sage item drop --id N --reason "..."` (with approval), or
  move it to the process's removed state by hand.
- **Dropped or merged item** – move it back to an open state by hand (SAGE never moves a ticket out of the
  removed state). The reason or "Merged into #N" comment shows why it was removed.
- **Wiki page** – page history → revert to the previous revision; git-wiki → `git revert <commit>`.
- **Queued pipeline run** – nothing to undo in the code; cancel the run by hand in Azure Pipelines if it was
  not wanted (SAGE never cancels runs).
Use the audit log to find exactly what changed, where, and when.
