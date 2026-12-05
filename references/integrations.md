# Integrations

SAGE prefers integrations in this order. Use the first that works; report which one was used
(`meta.source`) and every gap.

1. Azure DevOps **MCP tools** (if present in the Claude session)
2. **Azure CLI** (Entra ID token)
3. **PAT** in an environment variable
4. **Git-based wiki clone** / local repo docs
5. **Mock** / git-only (fixtures, offline)

`auth.method` in config: `auto` (default), `azure-cli`, `pat`, `mcp`, `mock`.
With `auto`, the engine uses the PAT env var if it is set, otherwise asks the Azure CLI for a token.

---

## 1. MCP tools path

The Node engine cannot call MCP tools; Claude can. So Claude reads via MCP, writes a snapshot, and runs the
engine against it.

### Discover
- List the tools available in the session. Candidates have names/descriptions mentioning Azure DevOps,
  `ado`, `devops`, `boards`, `work item`, `wiql`, `iteration`, `pull request`, `wiki`, `repos`.
- Inspect each candidate's input schema before calling it. **Never invent tool names or parameters.**
- Do a cheap read first (e.g. list projects or get one work item) to confirm auth and scope.

### Map into the snapshot contract (`engine-contract.md` §1)

| Snapshot section | Typical MCP data | Mapping notes |
|---|---|---|
| `meta` | — | `schemaVersion: 1`, `source: "mcp"`, `collectedAt` = now (ISO), org URL/project/team/repo, `lookbackDays`, `warnings[]` for every section you could not fill |
| `processStates` | work item type states | `{ "<Type>": [{ "name", "category" }] }`; category must be one of Proposed/InProgress/Resolved/Completed/Removed. Omit if unavailable (add warning) |
| `sprint`, `iterations` | team iterations (current / all) | `{ id, name, path, startDate, finishDate, timeFrame }` |
| `workItems` | sprint items / WIQL results / batch get | Copy fields per the schema: `System.State` → `state`, `System.AssignedTo` → `assignedTo` **display name only**, tags split on `;`, relations normalized to `kind` (`parent`, `child`, `predecessor`, `successor`, `related`, `commit`, `pullRequest`, `branch`). Set `inSprint` |
| `comments` | work item comments | keyed by ID string; `{ id, text, createdBy, createdDate }` |
| `pullRequests` | repo PR list + linked work items | `status` active/completed/abandoned, branch names without `refs/heads/`, `workItemIds` |
| `wiki` | wiki pages | `{ available, name, pages: [{ path, content, eTag }] }` |
| `pipelines` | pipeline (build) definitions, builds / pipeline runs, build timeline, build work items | `{ available, definitions: [{ id, name, path, queueStatus }], runs: [...] }` per `engine-contract.md` §1: `sourceBranch` keeps the full ref (`refs/heads/main`, `refs/pull/42/merge`), `branch` is the short name, `requestedFor` **display name only**, `durationMinutes` = finish − start, `failedSteps` only for failed runs (first 3 errors). Set `available: false` with a warning if you could not read builds |
| `capacity` | team capacity | `[{ member, capacityPerDay, daysOff }]` or `null` |
| `history.sprints` | past iteration items | only real computed numbers; omit if you cannot compute |
| `git`, `repoScan` | — (local, not MCP) | Produced by the engine's local collectors; merge them in as described below, or omit and accept the gap |

Practical recipe:
1. Collect MCP data → write `.sage/snapshot.json` (UTF-8 JSON).
2. If the local repo is available, get git/repo-scan data from the engine: run
   `sage collect --out .sage/local-snapshot.json --no-wiki --no-prs` (Boards sections will be missing with
   warnings when no live auth exists — that is fine) and copy its `git` and `repoScan` objects into your
   MCP snapshot. Keep both runs' `meta.warnings`.
3. Run `sage <command> --snapshot .sage/snapshot.json`.
4. Writes: the engine's `apply` needs a live adapter. On the MCP-only path, take the approved actions from
   the plan file and perform them with the MCP write tools **one by one**, after the same approval, after
   re-reading the item (rev/state drift check), and record what you did in the report. Never write anything
   that was not in an approved plan.

Never fabricate fields the MCP output did not contain: leave them `null`.

---

## 2. Azure CLI path (preferred non-MCP path)

Requirements: Azure CLI signed in (`az login`, or `az login --allow-no-subscriptions` for tenants without
subscriptions). The `azure-devops` extension is optional for SAGE itself.

The engine runs `az account get-access-token --resource 499b84ac-1321-427f-aa17-267ca6975798 --query accessToken -o tsv`
(the Azure DevOps resource ID), keeps the token **in memory only**, and sends it as a Bearer token. The user's
Azure DevOps permissions apply. Tokens are short-lived; on HTTP 401 re-run `az login`.

Set `auth.method: azure-cli` to force it, or leave `auto` with no PAT env var set.

---

## 3. PAT path

1. Create a PAT in Azure DevOps (User settings → Personal access tokens) scoped to the single organization,
   short expiry, with **least privilege**:
   - **Work Items: Read & Write** (Read only if you never apply)
   - **Code: Read** (repositories, pull requests)
   - **Wiki: Read & Write** (Read only if you never update wiki)
   - **Project and Team: Read** (iterations, team settings, capacity)
   - **Build: Read** (pipelines, runs, failed steps); **Build: Read & execute** only if you approve re-runs
     (`queue_pipeline_run`, `sage run-pipeline`)
2. Put it in the environment, never in a file in the repo:
   - PowerShell: `$env:AZURE_DEVOPS_EXT_PAT = Read-Host -AsSecureString | ConvertFrom-SecureString -AsPlainText` (PS 7) or set it in the user environment.
   - bash: `read -rs AZURE_DEVOPS_EXT_PAT && export AZURE_DEVOPS_EXT_PAT`
3. Optional: change the variable name with `auth.patEnvVar`.

The PAT is sent as HTTP Basic (`:<pat>` base64) and never logged.

---

## 4. Git-based wiki / local docs

Project wikis are backed by a git repository (`<project>.wiki`). Clone it locally and set
`azureDevOps.wiki.localPath`. Use when the wiki REST API is unavailable or the team prefers reviewing wiki
changes as commits:

- Read pages from the clone (`.md` files; `-` in file names = space in page titles; `.order` files define order).
- Make edits on a **new branch** in the wiki clone, commit with a clear message, show the diff, and push /
  open a PR only after user approval. Never force-push, never rewrite history.

Local repo docs (`README.md`, `docs/**`) are always scanned by `repoScan` for drift detection.

---

## 5. Mock / git-only

- `auth.method: mock` + `--snapshot <fixture>` — fully offline; used by tests and `npm run demo`.
- No Azure DevOps access at all → run `sage collect` anyway: git and repo-scan sections are collected,
  Boards sections are absent with warnings; analyzers report `gaps`.

---

## REST endpoints used (`scripts/lib/adapters/azure-devops.js`)

Base: `{organization}/…?api-version=7.1` unless noted (`azureDevOps.apiVersion`).

| Purpose | Method + path |
|---|---|
| Project | `GET _apis/projects/{project}` |
| Work item types | `GET {project}/_apis/wit/workitemtypes` |
| Type states (process discovery) | `GET {project}/_apis/wit/workitemtypes/{type}/states` |
| Repository | `GET {project}/_apis/git/repositories/{repo}` |
| Team iterations | `GET {project}/{team}/_apis/work/teamsettings/iterations[?$timeframe=current]` |
| Iteration work items | `GET {project}/{team}/_apis/work/teamsettings/iterations/{id}/workitems` |
| Capacity | `GET {project}/{team}/_apis/work/teamsettings/iterations/{id}/capacities` |
| WIQL query | `POST {project}/_apis/wit/wiql?$top=N` |
| Work items batch | `POST {project}/_apis/wit/workitemsbatch` (`$expand: Relations`, 200 per call) |
| Work item | `GET {project}/_apis/wit/workitems/{id}?$expand=relations` |
| Comments (read/add) | `GET/POST {project}/_apis/wit/workItems/{id}/comments` — **api-version 7.1-preview.4** |
| Updates (history) | `GET {project}/_apis/wit/workItems/{id}/updates` |
| Update work item | `PATCH {project}/_apis/wit/workitems/{id}` (`application/json-patch+json`, `test /rev` for concurrency) |
| Create work item | `POST {project}/_apis/wit/workitems/${type}` |
| Pull requests | `GET {project}/_apis/git/repositories/{repo}/pullrequests?searchCriteria.status=all` |
| PR work items | `GET {project}/_apis/git/repositories/{repo}/pullRequests/{id}/workitems` |
| Wikis | `GET {project}/_apis/wiki/wikis` |
| Wiki page tree | `GET {project}/_apis/wiki/wikis/{wiki}/pages?path=/&recursionLevel=full` |
| Wiki page (content + ETag) | `GET {project}/_apis/wiki/wikis/{wiki}/pages?path=…&includeContent=true` |
| Wiki page update | `PUT {project}/_apis/wiki/wikis/{wiki}/pages?path=…` with `If-Match: <eTag>` |
| Pipeline definitions | `GET {project}/_apis/build/definitions?$top=N` |
| Pipeline runs (builds) | `GET {project}/_apis/build/builds?minTime=…&$top=N&queryOrder=queueTimeDescending[&definitions=1,2][&branchName=refs/heads/x]` |
| Run | `GET {project}/_apis/build/builds/{id}` |
| Run timeline (failed steps) | `GET {project}/_apis/build/builds/{id}/timeline` |
| Run work items | `GET {project}/_apis/build/builds/{id}/workitems` |
| Queue a run (executor only) | `POST {project}/_apis/build/builds` body `{ definition: { id }, sourceBranch, sourceVersion? }` |

An HTTP 203 with an HTML sign-in page is treated as 401 (credentials not accepted).
