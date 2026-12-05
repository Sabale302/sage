# Workflow: Smart Ticket Sync

**Purpose:** Bring the board in line with actual development work: link commits/PRs to work items, move
states when evidence supports it, add evidence comments, and verify "Done" items really are done.

**Triggers:** "sync my tickets with today's development work", "update tickets from my commits",
"check whether completed tickets are actually completed", `/sage sync`.

**Inputs:** optional scope — "my" (current git user / assignee display name), time window ("today" →
`--days 1`), specific IDs.

## Steps

1. **OBSERVE**
   ```bash
   sage collect --out .sage/snapshot.json --days 1 --comments
   ```
   Use the window the user implies (`--days 1` for today, default 14). For "my tickets", note the git
   author name / assignee to filter results (display names only).
2. **ANALYZE + PLAN**
   ```bash
   sage sync --snapshot .sage/snapshot.json --plan-out .sage/plans/sync.json
   ```
   Findings cover: commits/branches/PRs referencing items, items InProgress with merged PRs, Done items
   without evidence, work started but item still Proposed, references to unknown IDs.
3. **Judgment (Claude)**
   - Read the plan. For each action check evidence quality (hierarchy in `references/work-item-rules.md`).
   - Rewrite each draft comment into what was implemented in the code (see `ticket-commenting.md`). The
     engine drafts it from commit messages and PR descriptions only; read the diff of the linked commits /
     PR and write the behaviour that changed. No "PR merged", PR numbers, SHAs or branch names — the
     ticket's Development links show them. Edit the plan JSON `payload.html` only; keep the `SAGE ref`
     footer; never change IDs, `expectedRev`, or `idempotencyKey`.
   - Remove/flag actions based only on contextual evidence.
   - For "are completed tickets actually completed": list Done/Resolved items lacking evidence; propose a
     comment asking for the link — **never** propose reopening without the user asking.
   - **Definition of Done** (`quality.definitionOfDone` set → `finding.data.definitionOfDone` is its path):
     before proposing a move to done, read that checklist and say which points the evidence covers and which
     are still open. Open points → propose a comment, not the state change.
   - **Work notes** (`notes.dirs` set → `finding.data.notes`, newest first, each with `path`, `mtime` and the
     note's `outcome` section): draft the closing comment from the newest note's outcome
     (`finding.data.notes[0].outcome`) in plain language, and name the note file. No outcome section → use the
     commits/PRs only.
4. **APPROVE** — present a table: `ID | type | item | change | evidence | confidence`. Ask which IDs to apply.
5. **EXECUTE**
   ```bash
   sage apply --plan .sage/plans/sync.json --approve A-001,A-004          # dry run
   sage apply --plan .sage/plans/sync.json --approve A-001,A-004 --execute
   ```
6. **VERIFY** — the executor reads back every write. Report skipped actions and their reasons (rev drift,
   duplicate comment, policy).
7. **REPORT**

## Approval gates

Every `update_state`, `add_link`, `add_comment` needs explicit approval of its ID (policy default
`required`). Mode `read-only` → present the plan only.

## Output template

```
## Ticket sync — window <since> → now
Evidence found: <n> commits, <m> PRs referencing <k> work items.
### Proposed actions (awaiting approval)
| ID | Action | Item | Change | Evidence | Conf. |
### Done without evidence
### Unmatched work (see /sage code-to-board)
### Gaps
```
After execution: executed / skipped (reason) / failed, plus audit log location `.sage/logs/actions.jsonl`.

## Failure handling

- HTTP 412 on apply → item changed since collection; re-collect and re-plan.
- Target state cannot be resolved (process states not discovered, no transition configured) → no state
  action; tell the user to set `workItems.transitions`.
- `workItems.transitions.qaSignOff: true` (QA signs tickets off) → never move a ticket to done for the dev;
  stop at the hand-off state, or just add the evidence comment and say "QA moves it on".
  `qaSignOff: false` (no QA) → the dev may move it to done.
- No git repo → PR-only evidence; say so.
