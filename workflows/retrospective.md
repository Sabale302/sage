# Workflow: Sprint Retrospective

**Purpose:** Prepare a data-backed retrospective: what happened (facts), patterns, and discussion prompts.
The team owns the conclusions; SAGE provides evidence, not verdicts.

**Triggers:** "prepare the sprint retrospective", "retro data", `/sage retro`.

## Steps

1. **OBSERVE**
   ```bash
   sage collect --out .sage/snapshot.json --updates --comments --history 3
   ```
   `--updates` is essential: scope changes, carryover and cycle times need item history.
2. **ANALYZE** — `sage retro --snapshot .sage/snapshot.json --format json`
   Data pack: planned vs. completed (count/points), scope added/removed after start, carryover,
   cycle time (activated → resolved/closed) distribution, time blocked, PR review wait and size, stale
   periods, done-without-evidence, comparison with previous sprints (only if history exists).
3. **Judgment (Claude)**
   - Turn data into 3–5 **observations**, each with evidence ("4 of 6 carried-over items were blocked on
     external API access for > 3 days").
   - Separate *went well* / *didn't go well* / *puzzles* — neutral language, no names in negative
     observations (talk about the system, not individuals).
   - Propose discussion questions and 1–3 candidate improvement experiments (small, measurable, owned by
     the team). Check last retro's action items if they exist in the wiki or as work items.
   - Optional: draft a wiki page for the retro notes → `wiki-sync.md` (approval required).
4. **REPORT**

## Output template

```
## Retrospective pack — <sprint>
### Facts
Planned <p> pts / <n> items → completed <c> pts / <m> items. Scope +<a>/−<r> after start. Carryover <k>.
Median cycle time <x> d (range ...). PR median wait <y> h.
### Observations
1. <observation> — evidence: ...
### Went well / To improve / Puzzles
### Discussion prompts
### Candidate experiments
- <experiment> — measure: <metric> next sprint
### Gaps (e.g. no item history → scope change not measured)
```

## Failure handling

No history (`--updates` failed or MCP snapshot without history) → present only end-state facts and say
scope/carryover could not be measured. Never estimate missing numbers.
