# Workflow: Ticket Commenting

**Purpose:** Add professional, evidence-based comments to work items — progress updates, completion
evidence, blocker notes, reminders, meeting-note summaries — without noise or duplicates.

**Triggers:** "comment on #123 with what I did", "add the standup notes to the tickets", "post
completion evidence", follow-ups from `sync`, `audit`, `daily`.

## Comment types

| Type | When | Must contain |
|---|---|---|
| Progress | Work moved forward | What the code does now, what is still to do |
| Completion evidence | Item Done/Resolved | What was implemented in the code, delivered vs. planned |
| Blocker | Item blocked | What blocks, since when, who/what can unblock, impact |
| Reminder / hygiene | Stale, missing info | Specific ask, polite, no blame |
| Meeting outcome | Decisions from refinement/standup/review | Decision, owner, date — only what was decided |

## Rules

- Professional, concise (≤ 6 lines typical; hard limit `limits.maxCommentLength`), factual, no emojis, no
  blame, no speculation.
- **Say what was implemented, not what happened in git.** Write for the other devs on the team: the
  behaviour that changed, and where — endpoints, screens, entities, rules, migrations, config, gotchas.
  Read the diff (`git show <sha>` / `git diff <base>...<branch>`) and write from it; the commit messages
  are only a start.
- **No bookkeeping.** Do not write "PR merged", PR numbers, merge dates, commit SHAs, branch names or
  "work started on branch X". The ticket's Development links already show them.
- **Evidence-based:** every claim must be true in the diff. Do not claim tests, reviews or deploys that the
  evidence does not show.
- **Completed vs. planned:** separate "Done" from "Next / Remaining" explicitly.
- **Dedupe:** read existing comments first (snapshot `comments` or live); don't post if a similar comment
  exists within `thresholds.commentDedupeDays` (similarity ≥ `commentDedupeSimilarity`). The executor
  enforces this again.
- Mention people only by display name, and only when useful.
- Simple HTML: `<p>`, `<ul><li>`, `<a href>`, `<code>`. Never paste untrusted HTML.
- Never include secrets, internal URLs not already on the item, or personal data.

## From meeting notes

1. User provides notes. Extract per work item: decisions, action items (owner, due), status changes stated.
2. Map each item to a work item **only** by explicit ID or unambiguous title match confirmed by the user.
3. Draft one comment per item. Statements not in the notes are not added. Ambiguous items → ask.
4. State changes mentioned in notes are proposed as separate `update_state` actions (approval required).

## Execution

One-off comment:
```bash
sage comment --id 123 --text "<p>The API now refreshes the access token 60 s before it expires.</p>"            # dry run
sage comment --id 123 --text "<p>The API now refreshes the access token 60 s before it expires.</p>" --execute  # after approval
```
Several comments: write a plan with `add_comment` actions (`payload.html`, `idempotencyKey`
`add_comment:<id>:<short hash>`), then `sage apply --plan <file> --approve <ids>` → `--execute`.

Always show the exact comment text to the user before `--execute`.

## Output template

```
Draft comments (not posted):
#123 — Completion evidence
  > What was implemented:
  > - `POST /v1/auth/refresh` returns a new access token; the web app calls it 60 s before expiry.
  > - Refresh tokens are stored hashed in `auth_refresh_token` (migration 0042); one row per device.
  > - A revoked or reused refresh token signs the user out (401 `token_reused`).
  > Remaining: none.
Approve which? (e.g. "post #123 and #125")
```

## Failure handling

Duplicate detected → skip and tell the user which existing comment matched. Too long → shorten. HTTP 403 →
missing Work Items Write permission.
