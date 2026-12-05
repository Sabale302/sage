# Workflow: Project Pulse

**Purpose:** A one-page, executive-readable snapshot of the project: sprint status, delivery flow, quality
signals, risks, and documentation health — every claim backed by data.

**Triggers:** "project pulse", "how is the project doing", "status for leadership", `/sage pulse`.

## Steps

1. **OBSERVE** — `sage collect --out .sage/snapshot.json --updates --history 3`
2. **ANALYZE**
   ```bash
   sage pulse --snapshot .sage/snapshot.json --format json
   ```
   Metrics: sprint progress (items/points done vs. total, elapsed %), velocity trend (history only), WIP,
   blocked/stale counts, PR throughput and review wait, bug inflow vs. closure, done-with-evidence ratio,
   untracked work ratio, wiki drift count, Epic/Feature progress roll-up, CI summary (`metrics.ci`: pass rate,
   pipelines failing on the default branch, failing PR builds, PRs with no completed build, flaky pipelines, stuck runs).
3. **Judgment (Claude)**
   - Overall status **On track / At risk / Off track** with the 2–3 facts that justify it. If data is
     too thin, say "Insufficient data" instead of picking a color.
   - Top 3 risks with owner suggestions; top 3 wins.
   - Trend arrows only when ≥ 2 data points exist.
4. **REPORT** — no writes. Offer to publish to a wiki page (`wiki-sync.md`, approval).

## Output template

```
## Project pulse — <project>, <date>
**Status: At risk** — 40% of points done at 70% of the sprint; 3 blocked items on one dependency.
| Signal | Value | Trend |
|---|---|---|
| Sprint progress | 12/30 pts (40%), day 7/10 | — |
| Velocity (last 3) | 24, 27, 22 | → |
| Blocked / stale | 3 / 5 | ↑ |
| PR review wait (median) | 26 h | ↑ |
| Done with evidence | 85% | → |
| Untracked commits | 6 | — |
| CI pass rate / failing on main | 82% / 1 pipeline | — |
### Wins
### Risks & suggested owners
### Gaps
```
