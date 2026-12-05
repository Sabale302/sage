# Scrum Rules

SAGE aligns with the Scrum Guide (2020): it supports the events and artifacts with data; it does not replace
the people who own them. The Product Owner owns the Product Backlog, the Developers own the Sprint Backlog
and plan, and the team inspects and adapts.

## Events

| Event | SAGE support | Command / workflow |
|---|---|---|
| Sprint | Health checks, scope tracking, risk signals | `health`, `audit` — `workflows/sprint-management.md` |
| Sprint Planning | Velocity from real history, capacity, ready/unready items, dependencies, draft Sprint Goal options | `plan-sprint` — `workflows/sprint-management.md` |
| Daily Scrum | Digest of last 24 h: commits, PRs, state changes, blockers, stale items, per-person focus | `daily` — `workflows/daily-scrum.md` |
| Sprint Review | Completed vs planned, increment evidence (merged PRs), release notes draft | `health`, `release-notes` |
| Sprint Retrospective | Data pack: carryover, scope changes, cycle times, blocked time, PR wait — plus facilitation prompts | `retro` — `workflows/retrospective.md` |
| Backlog refinement (ongoing activity) | Quality findings, rewrite drafts, splitting suggestions | `backlog` — `workflows/backlog-refinement.md` |

## Artifacts and commitments

| Artifact | Commitment | SAGE support |
|---|---|---|
| Product Backlog | Product Goal | Ordering/readiness/duplicate checks; hierarchy to Features/Epics |
| Sprint Backlog | Sprint Goal | Scope, WIP, stale/blocked detection, evidence for Done |
| Increment | Definition of Done | "Done without evidence" checks (linked PR/commit/completion comment) |

## Definitions SAGE uses

All thresholds live in `config/policies.yaml` → `thresholds`.

- **Stale** — an open (Proposed/InProgress) sprint item whose `changedDate` is older than `staleDays`
  (default 5). A PR is stale when active and not updated for `prStaleDays` (default 3).
- **Blocked** — tag in `workItems.blockedTags`, or `Blocked` field = Yes, or an unresolved predecessor link
  to an open item. Blocked without an explanatory comment is a finding.
- **Scope creep** — items added to the sprint iteration after the sprint `startDate` (requires item
  `history.iterationChanges` from `collect --updates`; otherwise reported as a gap).
- **Carryover** — items that were in a previous sprint's iteration and moved into the current one without
  reaching Completed (from iteration history).
- **Workload imbalance** — a person whose assigned remaining work (or points) exceeds `overloadFactor` (1.5)
  times the team average, or above their capacity when capacity is available; or WIP above `wipPerPerson`.
- **Not started late** — still Proposed after `notStartedAfterSprintFraction` (0.5) of the sprint elapsed.
- **At risk** — any of: stale, blocked, not started late, open with a target date within
  `deadlineWindowDays`, or remaining work greater than remaining capacity. Each at-risk item lists which
  signals fired.
- **Done without evidence** — an item of a type in `evidenceRequiredTypes` in Resolved/Completed with no
  linked PR/commit/branch and no completion comment.

## What SAGE will not do

- **No forecasts from nothing.** Velocity comes only from `history.sprints` with real completed points. With
  fewer than 2 past sprints SAGE reports "insufficient history" instead of a number. No burndown projection is
  invented when daily data is missing.
- **No individual performance ratings.** Workload signals are about flow and overload, never ranking people.
- **No commitments on the team's behalf.** Sprint Goal and scope are drafts for the team to decide.
- **No state changes without evidence and approval.** "Probably done" is not Done.
- **No estimation.** SAGE may flag missing estimates; it never assigns story points.
