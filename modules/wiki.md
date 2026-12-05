# Module: Wiki & Documentation

**Responsibilities:** read wiki pages (REST or local git clone) and repo docs, detect documentation drift
against code facts, and apply approved, minimal page updates.

**Engine files:** `scripts/lib/adapters/azure-devops.js` (`listWikis`, `listWikiPages`, `getWikiPage`,
`updateWikiPage`), `scripts/lib/collect/repo-scan.js` (code facts), wiki analyzer in
`scripts/lib/analyze/`, `scripts/lib/execute.js` (`update_wiki`).

## Inputs

- `azureDevOps.wiki.name` (REST), `wiki.type` (`project` | `code`), `wiki.localPath` (git clone),
  `wiki.rootPath` (default `/`), `wiki.maxPages` (60).
- Optional: `wiki.pageMap` (repo-relative JSON `{ "<path prefix>": ["/Page"] }`, read by
  `scripts/lib/wiki-pages.js` / `sage wiki-pages`), `wiki.ignore` (regexes of changed files to skip),
  `wiki.branch` (the git-wiki branch the team publishes from), `wiki.delegateSkill` (a project skill that
  owns wiki sync — SAGE hands over to it), `wiki.pageTemplate` (markdown skeleton for a new page, `{title}`
  and `{page}` filled in; `sage wiki-template --page <path>` prints it with the file and `.order` line).
- `repoScan` facts: env vars read by code, HTTP routes, npm scripts, make targets, docs files.
- Recent commits/files (for "code changed, docs didn't").
- `collect --no-wiki` skips wiki collection.

## Rules

- Drift findings require a verifiable fact on both sides (e.g. `process.env.X` in `src/a.js` and no
  mention of `X` in any doc page).
- Updates are **focused and structure-preserving**: smallest diff, same headings/order/style; content
  verified against code; uncertain points become TODO notes, not guesses.
- `update_wiki` payload carries the full new content, the page `eTag`, and a `summary`; the executor sends
  `If-Match` so concurrent edits are never overwritten (412 → re-read).
- Git-wiki path: branch + commit in the wiki clone, push/PR only with approval; never force-push.
- Code wikis (`type: code`) are published from a repo branch — prefer editing through a normal PR.

## Outputs

Findings (module `wiki`), `update_wiki` actions, and diffs presented by Claude. See
`workflows/wiki-sync.md`.
