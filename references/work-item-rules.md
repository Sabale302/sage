# Work Item Rules

## State categories

Azure Boards maps every state of every work item type to one of five categories:

| Category | Meaning | Default-process examples (classification only) |
|---|---|---|
| Proposed | Not started | New, To Do, Proposed, Approved |
| InProgress | Being worked on | Active, Committed, In Progress, Doing, Open |
| Resolved | Work done, awaiting verification | Resolved |
| Completed | Finished | Done, Closed |
| Removed | Cut / not doing | Removed |

### How SAGE resolves a state's category (`scripts/lib/states.js`)

1. **Config** — `workItems.states.categories` (explicit mapping, for customized processes).
2. **Discovered process** — `snapshot.processStates[type]` from `GET …/workitemtypes/{type}/states`.
3. **Default names** — the table above, **for classification only**.

When step 3 was used, reports say so (classification may be imprecise on custom processes).

**SAGE only writes state names from (1) or (2).** It never writes a guessed default name.

### Transitions (`workItems.transitions`)

- `workStarted` / `workCompleted`: explicit target state for all types, or per type under `byType`:
  ```yaml
  transitions:
    workStarted: null
    workCompleted: null
    preferResolved: true
    byType:
      Bug:
        workCompleted: Resolved
  ```
- Without explicit config, the target is the first verified state of the category (`InProgress` for
  workStarted; `Resolved` if it exists and `preferResolved`, else `Completed`, for workCompleted;
  `Completed` for workDone).
- `workDone`: the "finished and accepted" state (e.g. `Done`, `Closed`).
- `qaSignOff` — who moves a ticket to done once the dev's work is merged:
  - `true`: QA does. SAGE moves the ticket only as far as `workCompleted` (the hand-off, e.g. `Committed`
    or `Ready for QA`) and never proposes a done state. A ticket already in the hand-off state is "waiting
    for QA", not out of date. If `workCompleted` would be a done state, SAGE only adds the evidence comment.
  - `false`: the project has no QA, so the dev may finish the ticket: SAGE proposes `workDone`, also for
    tickets already handed off (Resolved).
  - `null` (default): SAGE proposes `workCompleted` as is.
- Example — flow New → WIP → Committed → Done, QA moves Committed → Done (states must exist in the process):
  ```yaml
  transitions:
    qaSignOff: true            # false if the project has no QA
    byType:
      Product Backlog Item:
        workStarted: WIP
        workCompleted: Committed
        workDone: Done
  ```
- A configured state that does not exist in the discovered process is rejected.
- If process states were not discovered and nothing is configured, **no transition is proposed** (reported
  as a gap).
- `policies.protected.neverTransitionTo` (default `Removed`) is never written.

## Evidence hierarchy (code ↔ work item matching)

From strongest to weakest:

| # | Evidence | Example | Typical confidence |
|---|---|---|---|
| 1 | Explicit ID in branch name | `feature/1234-login`, `users/x/wi-1234` | 0.9 – 0.95 |
| 2 | Explicit ID in commit message | `AB#1234`, `fixes #1234` | 0.9 – 0.95 |
| 3 | PR linked to the work item | PR `workItemIds` contains 1234 | 0.95 |
| 4 | Existing Azure DevOps link | commit / PR / branch artifact link on the item | 0.95 – 1.0 |
| 5 | Contextual | title / file-path / wording similarity | ≤ `evidence.contextualMaxConfidence` (0.6) |

Rules:
- Patterns come from `git.workItemPatterns.commit` / `.branch` (each regex needs one capture group for the ID);
  defaults recognize `AB#123`, `#123`, `fixes/closes/resolves/refs #123`, and branch forms like
  `feature/123-x`, `bug/123_y`, `wi-123`, `pbi123`.
- An ID that does not exist in the snapshot is reported, never linked.
- **Contextual matches are suggestions only** — never auto-approved, never used for state changes.
- Actions below `evidence.minConfidenceToPropose` (0.7) are not proposed.
- Multiple signals agreeing raise confidence; conflicting signals (two IDs, wrong project) lower it and are
  reported.

## Confidence scale

| Range | Label | Allowed use |
|---|---|---|
| ≥ 0.95 | Certain | Eligible for `approval: auto` if policy allows |
| 0.80 – 0.94 | Strong | Propose; needs approval |
| 0.70 – 0.79 | Moderate | Propose with caveats; needs approval |
| 0.30 – 0.69 | Weak / contextual | Mention as suggestion only, no action |
| < 0.30 | Noise | Do not report |

## Hierarchy

Default (`workItems.hierarchy`, child type → allowed parent types):

```
Epic
 └─ Feature
     └─ Product Backlog Item | User Story | Requirement   (Scrum | Agile | CMMI)
         └─ Task, Bug
Issue (Basic) → Epic
```

Bugs may sit under a Feature or a requirement type (depends on team "bugs as requirements/tasks" setting).
`workItems.requireParent` lists types that must have a parent (default: the requirement types). Adapt
`workItems.types` and `hierarchy` for custom processes. `workItems.parentRule` says what a missing parent,
or a parent of a type that `hierarchy` does not allow, does when SAGE creates a ticket (`sage start --new`,
`sage item add`, `sage local-backlog --migrate`): `warn` (default) shows a warning, `refuse` stops the
create (a "Stopped" report, exit 1; migrate holds the item back). A Removed parent is always refused; a
finished parent gives a warning. Example of a full chain
Epic → Feature → User Story → Task: `requireParent: [Feature, User Story, Task, Bug]`, `parentRule: refuse`.

## Quality rules (backlog readiness)

A requirement-type item is "ready" when it has:
- A clear title: `thresholds.minTitleLength`–`maxTitleLength` characters, describing an outcome, not "fix" / "misc".
- A description ≥ `thresholds.minDescriptionLength` characters explaining the why/who.
- Acceptance criteria (testable, ideally Given/When/Then or a checklist).
- An estimate (story points / effort / size) for items planned into a sprint.
- A parent (when its type is in `requireParent`), area path, and priority/backlog order.
- No near-duplicate title (`thresholds.duplicateTitleSimilarity`).

In-sprint hygiene:
- Assigned owner for InProgress items; WIP per person ≤ `thresholds.wipPerPerson`.
- Remaining work on Tasks kept current; not updated in `thresholds.staleDays` → stale.
- Items in `workItems.evidenceRequiredTypes` marked Done/Resolved need evidence (linked PR/commit, or a
  completion comment).
- Blocked is signalled by tag (`workItems.blockedTags`) or the `Blocked` field; blocked items need a comment
  explaining the blocker and an owner.
