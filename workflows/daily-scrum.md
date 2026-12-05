# Workflow: Daily Scrum Digest

**Purpose:** A short, factual digest for the Daily Scrum: what changed in the last 24 h, what's blocked,
what needs attention. It supports the Developers' conversation; it doesn't replace it.

**Triggers:** "standup", "daily scrum", "what happened yesterday", "what did I do yesterday",
`/sage daily`.

**Inputs:** window (`--hours`, default 24; on Mondays suggest 72), optional person filter.

## Steps

1. **OBSERVE** — `sage collect --out .sage/snapshot.json --days 3 --comments --updates`
2. **ANALYZE**
   ```bash
   sage daily --snapshot .sage/snapshot.json --hours 24
   ```
   Output: commits and PRs in the window grouped by person and work item, state changes, new
   blockers, stale items, PRs waiting for review, sprint progress.
3. **Judgment (Claude)**
   - Per person: "Yesterday" (evidence-backed only), "Today" (in-progress items assigned — as *likely focus*,
     not a commitment), "Blockers".
   - Highlight: blockers older than 1 day, PRs waiting > `prStaleDays`, items with commits but still
     Proposed (sync candidates), work with no linked item (code-to-board candidates).
   - For "what did I do yesterday": filter by the user's git author / assignee display name.
4. **REPORT** — no writes. Offer: "Post progress comments?" → `ticket-commenting.md`, or "Sync states?" →
   `ticket-sync.md`.

## Output template

```
## Daily digest — <sprint>, day <d>/<n> (since <time>)
Sprint: <done>/<total> items, <remaining> remaining work
### By person
**<Display Name>** — Yesterday: PR 42 merged (#101); 3 commits on #104. Likely today: #104. Blockers: none.
### Needs attention
- #107 blocked 2 days (waiting on API key) — no owner for unblock
- PR 45 awaiting review 4 days
### Untracked work
- 2 commits on branch `spike/cache` with no work item
### Gaps
```

## Failure handling

No commits in window → say so (not an error). Weekend/holiday gap → suggest a larger `--hours`. No sprint →
digest of git and PR activity only.
