# Workflow: Backlog Refinement

**Purpose:** Find poor-quality or unready backlog items and help the Product Owner fix them: clearer titles,
descriptions, acceptance criteria, splitting, duplicates, hierarchy, ordering.

**Triggers:** "review backlog for poor-quality tickets", "prepare refinement", "which items aren't ready",
`/sage backlog`.

## Steps

1. **OBSERVE** — `sage collect --out .sage/snapshot.json --comments`
2. **ANALYZE + PLAN**
   ```bash
   sage backlog --snapshot .sage/snapshot.json --plan-out .sage/plans/backlog.json
   ```
   Findings: missing/short description, missing acceptance criteria, vague or too long/short titles, missing
   priority, missing estimate, missing parent (`requireParent`), near-duplicate titles, oversized items, wrong
   hierarchy, items untouched for a long time, unordered priorities.
3. **Judgment + drafting (Claude)**
   - Prioritize by backlog order: the top ~2 sprints' worth matters most.
   - For each selected item, draft a **rewrite that preserves intent**:
     - Title: outcome-oriented, ≤ `maxTitleLength`.
     - Description: user/value framing ("As a … I want … so that …" if the team uses it) built only from the
       existing text, comments and linked items. Do not add scope.
     - Acceptance criteria: testable bullets / Given-When-Then derived from the description. Mark any
       assumption as "(to confirm)". If `quality.acceptanceCriteriaFormat` is `gherkin`, every criterion must
       be "Given <context>, when <action>, then <observable outcome>"; the `acceptance-criteria-format`
       finding carries a draft in that form to start from.
   - Priority: the `missing-priority` finding proposes a value only from evidence in the snapshot — the
     parent's priority, the highest priority of the items it blocks (successor links), or prioritized
     neighbours in backlog order that agree. Show it as "Proposed priority <n> (to confirm): <evidence>";
     `data.proposedPriority` holds the value. When the finding has no proposal, ask the PO.
   - Suggest splits for large items (by workflow step, data variation, or rule) — as text, not as created
     items, unless the user asks.
   - Duplicates: show both items side by side; recommend which to keep. Match on meaning (same cause, same
     code path, same outcome), not only on near-duplicate titles. Propose the merge as actions: an
     `add_link` of kind `related` between them, and an `add_comment` on the folded item ("Merged into #<keep>:
     <what it added>"). Copy any detail the kept item lacks (blocking questions, repro steps) into the kept
     item's description in the same plan. A state change on the folded item happens only when the user asks
     for it, and never to `Removed`.
   - Related items: for each selected item, look for open items that touch the same module or file, block
     or unblock it, or follow up the same work. Propose `add_link` (`related`) actions with evidence, so the
     developer who picks one sees the others and can take them in the same PR or Task.
   - Local backlog: if the team keeps one (`localBacklog.path`), do the same check there. Report duplicate
     and related items in the file, and propose the matching `related:` lines; edit the file only after
     approval. A local merge sets the folded item to `dropped` with "merged into <keep>", and adds the folded
     ids to the kept item's `related:` line with a dated "Merged in" note.
   - Close candidates: an item whose own text says "superseded", or whose work already shipped (its commit
     or PR is on the main branch). Show the evidence. Close only after the user approves each one.
   - Missing estimates: flag only; SAGE never estimates.
4. **APPROVE** — show old vs. new for every field. The user (ideally the PO) approves per item.
5. **PLAN the update** — `update_fields` actions, e.g.
   `{ "fields": { "System.Title": "...", "System.Description": "<p>...</p>",
   "Microsoft.VSTS.Common.AcceptanceCriteria": "<ul>...</ul>", "Microsoft.VSTS.Common.Priority": 2 },
   "expectedRev": 7 }` (use field reference names from `workItems.fields`). Add them to the plan file.
6. **EXECUTE** — `sage apply --plan .sage/plans/backlog.json --approve A-002` → then `--execute`.
7. **REPORT** — items updated, items still unready (and what's missing), questions for the PO.

## Rules

- Never change items the user didn't approve; never touch protected fields; never change state or iteration
  as part of refinement unless explicitly asked.
- Keep the original author's terminology; don't "improve" domain terms you don't understand.
- If the original intent is unclear, ask instead of rewriting.
- If no evidence supports a priority, ask the PO; never invent a priority. Set a proposed priority only after
  the user approves it for that item.

## Output template

```
## Backlog refinement — top <n> items
Ready: <x> | Not ready: <y> | Duplicates suspected: <z> | Close candidates: <c> | Related links proposed: <r>
### Needs work
| ID | Title | Missing | Suggestion |
### Merge, close and link (awaiting approval)
| Keep | Fold in / close / link | Kind (merge, close, related) | Evidence |
### Proposed rewrites (awaiting approval)
#205 — Title: "Login fix" → "Users can sign in again after password reset"
       AC (new): - Given … When … Then …
       Priority (new): 2 (to confirm) — parent Feature 20 has priority 2
### Questions for the Product Owner
```
