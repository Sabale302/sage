# Module: Work Items

**Responsibilities:** classify work item states, validate hierarchy and quality, resolve safe target states,
and propose comments/links/field updates/creations backed by evidence.

**Engine files:** `scripts/lib/states.js` (categories, `targetState`, `verifiedStates`),
`scripts/lib/ids.js` (references), `scripts/lib/analyze/*` (sync, audit, backlog, code-to-board rules),
`scripts/lib/execute.js` (writes). Rule catalogue: `references/audit-rules.md`.

## Inputs

- `workItems.types` — which type names are requirement / task / bug / feature / epic.
- `workItems.hierarchy` (child → allowed parents), `workItems.requireParent`, `workItems.parentRule`
  (`warn` | `refuse`: a missing or wrong-type parent at create).
- `workItems.states.categories` (optional explicit state → category mapping).
- `workItems.transitions` (`workStarted`, `workCompleted`, `workDone`, `qaSignOff`, `preferResolved`, `byType`).
- `workItems.fields` — field reference names (story points, effort, size, remaining work, AC, priority, ...).
- `workItems.blockedTags`, `workItems.evidenceRequiredTypes`.
- `team.members` — optional display-name list to scope workload analysis.
- Policies: `thresholds.*`, `evidence.*`, `protected.*`.

## Rules

- Category resolution: config → discovered process → default names (classification only). Writes use only
  verified states. Details: `references/work-item-rules.md`.
- State changes only on explicit evidence (≥ `evidence.minConfidenceToPropose`), never to protected states,
  never backwards (no reopening) unless the user explicitly asks.
- Field updates never touch `protected.neverModifyFields`; always carry `expectedRev`.
- Created items: max `limits.maxCreatesPerRun`, require explicit user request + approval.
- No deletion, ever.

## Outputs

Findings (module `sync`, `audit`, `backlog`, `code-to-board`) and actions: `add_comment`, `update_state`,
`update_fields`, `create_work_item`, `add_link`.
