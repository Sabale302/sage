# Module: Sprint

**Responsibilities:** sprint health, planning data, daily digest, retrospective data, and project pulse
metrics — all derived from real snapshot data.

**Engine files:** analyzers for `health`, `plan-sprint`, `daily`, `retro`, `pulse` in
`scripts/lib/analyze/`; iteration/capacity collection in `scripts/lib/adapters/azure-devops.js`;
`scripts/lib/states.js` for done/in-progress classification.

## Inputs

- `sprint.current` — `auto` (the team's current iteration) or an iteration path/name;
  `sprint.historyCount` (3) or `collect --history N`.
- Snapshot: `sprint`, `iterations`, sprint `workItems` (`inSprint`), item `history` (`collect --updates`),
  `capacity`, `history.sprints`, `pullRequests`, `git`.
- Policies thresholds: `staleDays`, `prStaleDays`, `wipPerPerson`, `overloadFactor`,
  `notStartedAfterSprintFraction`, `deadlineWindowDays`.

## Rules

- Definitions of stale, blocked, scope creep, carryover, workload imbalance, at-risk: see
  `references/scrum-rules.md`.
- Velocity only from `history.sprints`; < 2 sprints → "insufficient history".
- Scope creep / carryover / cycle time require item history; without it they are gaps.
- Capacity math only when `capacity` is present.
- No individual performance ranking; workload signals are about flow.

## Outputs

Findings (modules `health`, `planning`, `daily`, `retro`, `pulse`) and metrics: progress (items/points),
elapsed fraction, WIP per person, blocked/stale counts, velocity series, capacity vs. remaining work,
cycle times, PR wait times.
