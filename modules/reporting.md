# Module: Reporting

**Responsibilities:** turn analyzer output into consistent, scannable reports (markdown or JSON) and define
severity and finding semantics.

**Engine files:** `scripts/sage.js` (`--format md|json`, `--out`), report rendering in `scripts/lib/`,
`reports.outputDir` (default `.sage/reports`).

## Report structure

1. **Header** — module, scope (project / sprint / window), `collectedAt`, data source (`meta.source`).
2. **Summary** — 2–4 lines: overall status, counts by severity, top risks.
3. **Findings** — grouped by severity, Critical first. Each: `[ID] title`, work item IDs (linked),
   evidence bullets, recommendation, confidence.
4. **Metrics** — module-specific table.
5. **Proposed actions** — ID, type, target, change, evidence, confidence, approval status.
6. **Gaps** — data not available and therefore **not analyzed**. Always present (may say "none").
7. **Next steps** — concrete, owned, at most 5.

JSON output (`--format json`) returns `{ findings, metrics, gaps }` plus metadata; use it when Claude
post-processes results.

## Severity definitions

| Severity | Definition | Examples |
|---|---|---|
| **Critical** | Sprint goal or delivery integrity at immediate risk, or board state is materially false | Item Done while its PR is abandoned; > 50% of sprint points blocked; release contains referenced items that are not Done |
| **High** | Likely to cause a missed commitment or wrong decision if not addressed this sprint | Done without evidence; blocked > 2 days without owner; person far over capacity; committed item without acceptance criteria |
| **Medium** | Hygiene problem that degrades flow or transparency | Stale item (> `staleDays`); PR waiting review > `prStaleDays`; missing parent; work started but item still Proposed |
| **Low** | Minor quality issue | Vague title; missing tag; short description on a low-priority backlog item |
| **Informational** (`info`) | Context, no action required | Default-process state classification used; statistics; suggestions from contextual matches |

## Finding fields

`id` (`<PREFIX>-<nnn>`), `module`, `rule` (kebab-case, catalogue in `references/audit-rules.md`),
`severity` (`critical|high|medium|low|info`), `title`, `evidence[]`, `workItemIds[]`, `source`,
`recommendation`, `automatable`, `requiresApproval`, `confidence` (0–1), `proposedActions[]`.
Schema: `references/engine-contract.md` section 2.

## Writing rules for Claude

- Lead with what matters; no filler. Use tables for more than 3 similar items.
- Quote evidence, not opinions. Distinguish **findings** (rule-based) from **observations** (Claude's
  pattern reading, still with evidence).
- Never drop a Critical/High finding from the summary. Never present gaps as "all good".
- Display names only; link work items as `#<id>` with their URL when available.
