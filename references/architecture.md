# SAGE Architecture

## Layers

| Layer | Who | Responsibility |
|---|---|---|
| Conversation & judgment | Claude (`SKILL.md`, `workflows/`) | Intent routing, clarifying questions, drafting comments / wiki text / ticket rewrites / retros, presenting plans, collecting approval |
| CLI | `scripts/sage.js` | Command parsing, flags, exit codes, output formatting (`md` / `json`) |
| Collection | `scripts/lib/collect/*` | Build the snapshot: Azure DevOps (via adapter), git (`collect/git.js`, read-only git commands), repo scan (`collect/repo-scan.js`) |
| Adapters | `scripts/lib/adapters/*` | Normalized read/write access to a backend: `azure-devops.js` (REST 7.1), `mock.js` (fixtures), `transports.js` (Azure CLI token / PAT) |
| Analysis | `scripts/lib/analyze/*` | Pure functions `snapshot → { findings, metrics, gaps }` per module |
| Planning | analyzers + `--plan-out` | Turn findings into proposed actions with evidence, confidence, approval requirement, idempotency key |
| Execution | `scripts/lib/execute.js` | Policy checks, approval filter, drift checks, dedupe, write, read-back verify, audit log |
| Config & policy | `scripts/lib/config.js`, `config/*.yaml` | Defaults, user config, governance policies, validation |
| Domain helpers | `scripts/lib/states.js`, `scripts/lib/ids.js` | State categories / transitions, work-item ID extraction from commits/branches |

## Data flow

```mermaid
flowchart LR
  U[User] <--> C[Claude / SKILL.md]
  C -->|MCP tools, if present| M[(Azure DevOps MCP)]
  M -->|Claude maps output| S[.sage/snapshot.json]
  C -->|sage collect| COL[Collectors]
  COL --> AD[Azure DevOps adapter]
  AD -->|Azure CLI token or PAT| ADO[(Azure DevOps REST)]
  COL --> G[(local git)]
  COL --> RS[(repo files)]
  COL --> S
  S --> AN[Analyzers]
  AN --> F[Findings + metrics + gaps]
  AN --> P[.sage/plans/*.json]
  F --> C
  P --> C
  C -->|approved IDs| EX[sage apply]
  EX -->|re-read, write, verify| ADO
  EX --> LOG[.sage/logs/actions.jsonl]
```

Text form: `collect` → snapshot → `audit|sync|health|...` → findings (+ optional plan) → Claude reviews
and drafts → user approves IDs → `apply` (dry run) → `apply --execute` → read-back verification → report.

## Snapshot-centric design

Every analyzer takes exactly one input: the snapshot (schema in `engine-contract.md` §1). Consequences:

- **Integration independence.** Azure CLI, PAT, MCP tools, and test fixtures all converge on the same JSON.
  Analysis code never knows where data came from (`meta.source` records it).
- **Reproducibility.** `--snapshot <file> --now <iso>` makes any run deterministic — used by tests and
  `npm run demo`.
- **Honest gaps.** A missing section is absent/empty plus a `meta.warnings` entry; analyzers report the
  resulting `gaps` instead of guessing.
- **Separation of reads and writes.** Collection and analysis are read-only. Only `apply`, `comment`,
  `start` and `run-pipeline` write, and only with `--execute`. `start` is also the only git write (`scripts/lib/git-branch.js`:
  create/switch a local branch, never push).

## Adapter interface

Defined in `scripts/lib/adapters/index.js` (all async, normalized objects):

- Read: `getWorkItem(id)`, `getWorkItems(ids)`, `getComments(id)`, `getWikiPage(path)`
- Write (executor only): `addComment(id, html)`, `updateWorkItem(id, [{field, value}], {expectedRev})`,
  `createWorkItem(type, fields, {parentId})`, `addRelation(id, kind, targetId)`,
  `addPullRequestLink(id, {projectId, repositoryId, prId})`, `updateWikiPage(path, content, eTag)`,
  `queueBuild({definitionId, sourceBranch, sourceVersion})` (queue a pipeline run; never cancel or edit)
- Live adapter extras for collection: `getProject`, `listWorkItemTypes`, `getWorkItemTypeStates`,
  `getRepository`, `listIterations`, `getCurrentIteration`, `getIterationWorkItemIds`, `getCapacities`,
  `queryIds` (WIQL), `getUpdates`, `listPullRequests`, `getPullRequestWorkItemIds`, `listWikis`,
  `listWikiPages`, and for Azure Pipelines `listPipelines`, `listBuilds`, `getBuild`, `getBuildTimeline`,
  `getBuildWorkItemIds` (the mock adapter serves these from `snapshot.pipelines`).

`createAdapter(config, validation)` picks: `mock` → `MockAdapter`; otherwise requires organization + project
and a transport (PAT env var or Azure CLI token) → `AzureDevOpsAdapter`. `auth.method: mcp` deliberately
returns no adapter: MCP data enters through `--snapshot`.

## Why this split

- **Determinism where it matters.** Rule evaluation, plan generation, approval enforcement and auditing are
  code, testable with fixtures, and identical across runs.
- **Judgment where it helps.** Wording a comment, preserving the intent of a ticket rewrite, deciding which
  wiki paragraph actually changed, and explaining trade-offs are language tasks — Claude does them, then
  hands concrete actions back to the engine for safe execution.
- **Zero dependencies.** Node ≥ 18 built-ins only (`fetch`, `child_process`, `node:test`). Nothing to install,
  minimal supply-chain risk.
- **Defense in depth.** Even if Claude drafted a bad action, the executor still enforces mode, approvals,
  protected fields/states, rev drift, dedupe, limits, and logs everything.
