# Workflow: Sprint Management

Covers sprint planning, sprint start, mid-sprint checks, and sprint end/review. All analysis is
read-only; any write (comments, wiki page, field updates) goes through a plan + approval.

---

## A. Sprint planning

**Triggers:** "plan the next sprint", "are we ready for sprint planning", `/sage plan-sprint`.

1. **OBSERVE**
   ```bash
   sage collect --out .sage/snapshot.json --history 3 --comments
   ```
   `--history N` collects the last N sprints (`sprint.historyCount` default 3) for velocity.
2. **ANALYZE**
   ```bash
   sage plan-sprint --snapshot .sage/snapshot.json --format json
   sage backlog --snapshot .sage/snapshot.json --format json
   ```
3. **Judgment (Claude)**
   - **Velocity:** only from `history.sprints` (completed points per sprint). Report the range and average;
     with < 2 sprints say "insufficient history". Never invent numbers.
   - **Capacity:** from `capacity` (hours/day × working days − days off). If missing, say so; do not assume.
   - **Candidate scope:** top of the ordered backlog that is *ready* (see `work-item-rules.md`), up to the
     velocity range. Flag unready items (no AC, no estimate, too large) separately.
   - **Dependencies:** predecessor/successor links to items not done or not in scope; cross-team items.
   - **Sprint Goal drafts:** 2–3 options, each one sentence, derived from the common theme of the candidate
     items (Feature/Epic parents). The team decides.
   - **Risks:** carryover from current sprint, key-person concentration, unestimated work, external deps.
4. **REPORT** — goal options, proposed scope table (ID, title, points, readiness, dependencies), velocity &
   capacity, risks, unready items with what's missing. No board changes unless the user asks (then use
   `backlog-refinement.md` or a plan with `update_fields` for iteration path — approval required).
5. **RECORD THE GOAL** — Azure Boards has no Sprint Goal field (iterations hold only name, path and dates),
   so the goal lives on the wiki page `/Sprints/<sprint name>` (e.g. `/Sprints/Sprint 5`). Only after the
   team has chosen the goal (never a draft SAGE picked), fill the **Sprint page template** below and follow
   `wiki-sync.md`:
   - REST wiki: one `update_wiki` action on that path; a missing page is created (no `eTag` in the payload).
   - Git wiki (`wiki.localPath`): the file `Sprints/<Sprint-name>.md`, plus its name in `Sprints/.order`.
   If the page exists already, edit only the sections that changed. Show the page, then wait for approval.
   Link the page from the team dashboard or wiki home once, because the sprint board cannot show it.

### Sprint page template

```markdown
# <sprint name>

<start date> – <end date> · Team: <team>

## Sprint Goal
<the one sentence the team chose>

## Scope
| ID | Title | Points |
|---|---|---|

## Capacity and velocity
<capacity from the snapshot; velocity range, or "insufficient history">

## Risks

## Outcome
_Filled at sprint review: goal met? (team judgment), with evidence._
```

---

## B. Sprint start

**Triggers:** "we just started sprint X", "kick off the sprint".

1. `sage collect --out .sage/snapshot.json` then `sage audit --snapshot .sage/snapshot.json`.
2. Validate: every item assigned or intentionally unassigned, estimates present, Tasks broken down for
   committed PBIs, no item already blocked, WIP not front-loaded on one person.
3. Draft a sprint summary (goal, scope, total points vs. velocity, capacity, known risks). Read the goal
   from `/Sprints/<sprint name>`; if the page is missing, ask for the goal and do A.5.
4. Update the Scope and Risks sections of `/Sprints/<sprint name>` to the committed scope (A.5 rules,
   approval required).

---

## C. Mid-sprint check

**Triggers:** "how's the sprint going", "find blockers and dependencies", "analyze the sprint and
recommend improvements", `/sage health`.

1. `sage collect --out .sage/snapshot.json --updates --comments`
2. `sage health --snapshot .sage/snapshot.json` (add `audit` for full hygiene).
3. Judgment: at-risk items with reasons (stale, blocked, not started late, deadline window, overload);
   blockers with owner and age; dependency chains; scope creep since start; burn of remaining work vs.
   elapsed time (only from actual data).
4. Recommendations: concrete and owned ("swarm on #104 — blocks #107 and #110"), max 5, ranked by impact.
   Optional reminder comments → `ticket-commenting.md` with approval.

---

## D. Sprint end / review

**Triggers:** "sprint review prep", "what did we finish this sprint".

1. `sage collect --out .sage/snapshot.json --updates` → `sage health` + `sage release-notes`.
2. Report: completed vs. planned (count and points), Sprint Goal met? (team judgment — present evidence;
   the goal is on `/Sprints/<sprint name>`), increment evidence (merged PRs), carryover list with reasons,
   done-without-evidence items.
3. After the team's verdict, fill the page's Outcome section (A.5 rules, approval required).
4. Hand off to `retrospective.md`.

## Output template (mid-sprint)

```
## Sprint health — <sprint> (day <d> of <n>)
Status: <On track | At risk | Off track> — because <evidence>
### Blockers & dependencies
### At-risk items
### Workload
### Recommendations (ranked)
### Gaps
```

## Failure handling

No team → no iteration data; ask for `azureDevOps.team`. No capacity configured → skip capacity math and
say so. No history → no velocity.
