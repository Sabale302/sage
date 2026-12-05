# Workflow: Sprint / Board Audit

**Purpose:** Read-only governance check of the current sprint and board: hygiene, evidence, staleness,
blockers, workload, hierarchy, quality, CI pipelines. Audits never write.

**Triggers:** "audit the current sprint", "find tickets not updated in 5 days", "check sprint hygiene",
"what's wrong with our board", `/sage audit`.

**Inputs:** config (org/project/team), optional sprint override (`sprint.current`), optional threshold
override from the user's phrasing (e.g. "5 days" → `staleDays`).

## Steps

1. **OBSERVE**
   ```bash
   sage collect --out .sage/snapshot.json --comments --updates
   ```
   (MCP path: build the snapshot instead — `references/integrations.md`.) Note `meta.warnings`.
   `collect` also reads Azure Pipelines runs, so the audit includes the CI rules (`sourceModule: pipelines`,
   `references/audit-rules.md`). Without Build: Read on the PAT, or with `--no-pipelines`, CI is a data gap.
2. **ANALYZE**
   ```bash
   sage audit --snapshot .sage/snapshot.json --format json --out .sage/reports/audit.json
   ```
   Use `--format md` when you want the engine's ready-made report.
   If the user asked for a different stale threshold (e.g. "not updated in 3 days"), filter stale findings by
   their evidence dates yourself, or tell the user to change `thresholds.staleDays` in policies — don't
   edit their policies without asking.
3. **Judgment (Claude)**
   - Group related findings (e.g. the same person's stale items), drop nothing, but order by impact.
   - Spot patterns the rules can't name (e.g. one Feature where all PBIs are blocked) — label these as
     *observations*, with the evidence.
   - Check findings that rely on default-name classification and mention it.
4. **PLAN (optional)** — audits don't write. If the user wants follow-up (e.g. reminder comments), switch to
   `workflows/ticket-commenting.md` or `ticket-sync.md`.
5. **REPORT** — format below.

## Output template

```
## Sprint audit — <sprint name> (<start> → <finish>), collected <collectedAt>
Summary: <n> findings (<c> critical, <h> high, ...). Top risks: <1–3 bullets>.

### Critical / High
- [AUD-001] PBI 104 "…" — Done without evidence (state Done since 2026-11-18; no PR/commit). → Ask owner to link PR.
### Medium / Low / Info
- ...
### Metrics
WIP per person, stale count, blocked count, done-with-evidence %, ...
### Gaps (not analyzed)
- Capacity not available (team capacity not set)
### Suggested next steps
```

## Failure handling

- No sprint found → audit the backlog/board without sprint rules; say so.
- No team configured → sprint rules skipped (gap); ask for the team name.
- Exit code 2 → integration error; show the message (no secrets), suggest `sage doctor`.
