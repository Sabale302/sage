# Module: CI Pipelines (Azure Pipelines)

**Responsibilities:** read pipeline definitions and runs (builds) into the snapshot, find CI problems
(broken default branch, repeated failures, flaky runs, failing PR builds, PRs with no completed build, done
tickets with a failing build,
stuck runs, slowdowns), and queue an approved re-run of a pipeline.

**Engine files:** `scripts/lib/adapters/azure-devops.js` (`listPipelines`, `listBuilds`, `getBuild`,
`getBuildTimeline`, `getBuildWorkItemIds`, `queueBuild`, `normalizeBuild`), `adapters/mock.js` (same methods
over `snapshot.pipelines`), `scripts/lib/collect/snapshot.js` (`collectPipelines`),
`scripts/lib/analyze/pipelines.js` (rules, prefix `CI`), `scripts/lib/execute.js` (`queue_pipeline_run`),
`scripts/sage.js` (`pipelines`, `run-pipeline`, `collect --no-pipelines`).

YAML and classic pipelines are both "build definitions" in the REST API; SAGE treats them the same.

## Inputs

- `azureDevOps.pipelines`: `enabled` (true), `definitions` (names or ids to include; `[]` = all),
  `lookbackDays` (null = `git.lookbackDays`), `maxRuns` (200), `maxTimelines` (10), `maxDefinitions` (100).
- Policy thresholds: `pipelineFailStreak` (3), `pipelineStuckHours` (6), `pipelineSlowdownFactor` (1.5).
- Default branch: `snapshot.git.defaultBranch`, else `git.defaultBranch`, else `main`.
- Joins: `snapshot.pullRequests` (active PRs, `prId` / `refs/pull/<id>/merge`) and `snapshot.workItems`
  (done state via the process categories).
- `collect --no-pipelines` skips collection (warning in `meta.warnings`).

## Rules

- Runs are read newest first (`queryOrder=queueTimeDescending`). Failed steps (timeline) are read only for
  the newest `maxTimelines` failed runs; linked work items for at most 60 runs. Every cap becomes a warning
  and an analyzer gap — never a guess.
- Canceled runs never count as a pass or a failure. Pass rate = (succeeded + partiallySucceeded) ÷ completed
  non-canceled runs.
- "Likely flaky" needs evidence: the same pipeline gave a failure and a pass on the same commit.
- The only write is `queue_pipeline_run` (approval `required`): branch refs only (`refs/heads/...`), skipped
  when a run of that pipeline on that branch is already queued or running, or when the newest completed run
  on that commit already passed; read back with `getBuild`.
- SAGE never cancels, deletes or edits pipelines, definitions, variables, approvals or checks.
- Build issue text is truncated (300 chars, 3 per step) and e-mail addresses are masked.

## Outputs

Snapshot section `pipelines: { available, definitions, runs, truncated, timelinesLimited, workItemsLimited }`;
findings (module `pipelines`, ids `CI-nnn`, catalogue in `references/audit-rules.md`); metrics
`{ defaultBranch, totals, definitions }`; `queue_pipeline_run` actions. Workflow: `workflows/pipelines.md`.
`sage audit` runs the same rules as one of its families (ids re-numbered `AUD-nnn`, `sourceModule: pipelines`);
`sage pulse` adds a CI summary line (`metrics.ci`) and repeats the critical/high CI findings.

## Errors

| HTTP | Meaning | Fix |
|---|---|---|
| 401 | Not authenticated | `az login`, or refresh the PAT |
| 403 | The PAT or account cannot read builds | PAT scope **Build: Read**; **Build: Read & execute** to queue a run |
| 404 | Wrong project, or the run / definition does not exist | Check `azureDevOps.project` and the definition id |
| 400 on queue | Branch or commit not valid for that pipeline | Check the branch name and that the commit is on it |
