# Module: Azure DevOps Integration

**Responsibilities:** authenticate, discover project/process/team/repo/wiki, read Boards, Repos (PRs),
Wiki and Pipelines (builds, see `modules/pipelines.md`) data into the snapshot, and perform approved writes.

**Engine files:** `scripts/lib/adapters/index.js` (interface, factory), `adapters/azure-devops.js` (REST
7.1), `adapters/transports.js` (Azure CLI token / PAT, error sanitizing), `adapters/mock.js` (fixtures),
`scripts/lib/collect/*` (snapshot assembly).

## Inputs

- `azureDevOps.organization` (`https://dev.azure.com/<your-org>`), `project`, `team`, `repository`,
  `apiVersion` (7.1), `wiki.{name,type,localPath,rootPath,maxPages}`,
  `pipelines.{enabled,definitions,lookbackDays,maxRuns,maxTimelines,maxDefinitions}`.
- `auth.method`: `auto` | `azure-cli` | `pat` | `mcp` | `mock`; `auth.patEnvVar`.
- `collect.{maxWorkItems,maxComments,maxUpdates,maxPullRequests}` bounds.

## Rules

- `auto`: PAT env var if set, else Azure CLI token. `mcp`: engine has no live adapter — data comes via
  `--snapshot`. `mock`: fixtures only.
- Organization and project are required for live mode; team for sprints/capacity; repository for PRs;
  wiki name for wiki REST.
- Identities normalized to display names; e-mails dropped.
- Relations normalized: parent/child/predecessor/successor/related/duplicate(-of), commit, pullRequest,
  branch, hyperlink.
- Writes use optimistic concurrency: `test /rev` on work items, `If-Match` eTag on wiki pages. Queueing a
  pipeline run (`queue_pipeline_run`) checks first that no run is queued/running and that the commit has not
  already passed; SAGE never cancels, deletes or edits pipelines.
- HTTP 203 + HTML is treated as authentication failure.

## Outputs

Normalized snapshot sections: `processStates`, `sprint`, `iterations`, `workItems`, `comments`,
`pullRequests`, `wiki`, `capacity`, `history`, `pipelines`; `meta.source` and `meta.warnings`.

## Errors

| HTTP | Meaning | Fix |
|---|---|---|
| 401 | Not authenticated | `az login`, or refresh PAT |
| 403 | Missing permission / PAT scope | Add scope (see `references/integrations.md`); pipelines need **Build: Read** (**Read & execute** to queue) |
| 404 | Wrong org/project/team/repo/wiki or missing item | Check names in config |
| 409 | Conflict (e.g. wiki page exists) | Re-read and re-plan |
| 412 | rev/eTag changed since read | Re-collect, re-plan, re-approve |
| 429 | Throttled | Wait and retry later; reduce `collect` limits |
