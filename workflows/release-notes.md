# Workflow: Release Notes

**Purpose:** Produce release notes from a git range joined with work items and PRs — accurate,
audience-appropriate, and traceable.

**Triggers:** "generate release notes", "what changed since v1.2.0", "changelog for this release",
`/sage release-notes`.

**Inputs:** `--from <ref>` (tag/branch/SHA; default: latest tag), `--to <ref>` (default: HEAD / default
branch), audience (internal / customer-facing), format (markdown, wiki page).

## Steps

1. **OBSERVE** — `sage collect --out .sage/snapshot.json --days 90` (enough lookback to cover the range).
2. **ANALYZE**
   ```bash
   sage release-notes --snapshot .sage/snapshot.json --from v1.2.0 --to HEAD --format json
   ```
   Output: commits in range, merged PRs, referenced work items with type/title/state, grouping
   (features / fixes / other), commits without work items, referenced items not Done.
3. **Judgment (Claude)**
   - Write user-facing lines from work item titles + PR titles — rewrite for clarity, keep meaning; group by
     Feature/Epic when useful.
   - Internal notes may include IDs and PR links; customer notes omit internal IDs, names and internal
     systems.
   - Flag: items referenced but not Done (shipped partially?), commits with no work item, breaking changes
     (commit/PR text mentions "BREAKING", migrations, removed config/env vars from `repoScan`).
   - Never claim a feature shipped without a commit/PR in range.
4. **REPORT** — the draft. Optional publishing: write to a repo file (user edits it) or a wiki page via
   `wiki-sync.md` (approval required).

## Output template

```
# Release <version> — <date>
## Highlights
## New features
- <Outcome-oriented line> (#123, PR 42)
## Fixes
## Other changes
## Breaking changes / upgrade notes
---
Traceability: <n> commits, <m> PRs, <k> work items. Untracked commits: <list>. Items not Done: <list>.
```

## Failure handling

Unknown ref → list available tags (`git.tags`). No Boards access → git/PR-only notes, say so.
