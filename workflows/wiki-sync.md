# Workflow: Wiki Sync

**Purpose:** Keep the Azure DevOps wiki (or repo docs) accurate after code changes with **focused,
structure-preserving** edits — never wholesale rewrites.

**Triggers:** "update the wiki based on latest code changes", "is our documentation out of date",
`/sage wiki`.

**Inputs:** wiki name (`azureDevOps.wiki.name`) or local clone (`azureDevOps.wiki.localPath`), lookback
window, optional page path(s).

## Step 0 — pick the path

- **`azureDevOps.wiki.delegateSkill` is set** (e.g. `"/wiki"`): the project has its own wiki skill. Tell
  the user, hand the task to that skill, and stop here. Do not run both.
- **`azureDevOps.wiki.pageMap` is set**: use the **page-map path** below (exact pages per changed file).
- Otherwise: the drift path (steps 1–6).

## Page-map path (`wiki.pageMap`)

The page map is a repo-relative JSON file `{ "<path prefix>": ["/Wiki/Page", ...] }` (keys starting with
`_` are comments; the longest matching prefix wins). `wiki.ignore` lists regexes of changed files to skip
(tests, lock files, …).

1. **Which pages?**
   ```bash
   sage wiki-pages [--base <ref>] --format json
   ```
   Run `git fetch origin` first. Without `--base`, SAGE compares with `origin/<default>` when it exists,
   so a stale remote ref gives the wrong pages.
   Returns `{ wikiClone, pages: [{ page, files, file, exists }], unmapped, ignored }` for every file changed
   on this branch (committed since the merge-base, plus uncommitted and untracked). `exists: false` means the
   page is not in the local clone yet: create it as a **new page** (below). `exists: null` with
   `wikiClone.found: false` means the clone folder is missing (for example in a worktree): page existence is
   unknown, so clone the wiki or run in the main checkout before you decide a page is new. Edit **only** these pages. For
   `unmapped` files, read the wiki to pick the right page (or say none applies) and suggest a page-map line
   to the user. A new module, route or component folder usually needs a new or extended page plus a page-map
   line in the same change.
2. **What to change?** For each page, read the page and the changed files' diffs. Update **only what became
   untrue or is now missing**: endpoints, statuses / states, entities and fields, routes, business rules,
   tests, and gotchas. Same headings, order and tone; no rewrites of untouched sections; every new statement
   checked against code. If a page says a feature is "in progress on `<branch>`", change it to shipped only
   after that branch is merged.
3. **Show** a diff per page with a one-line summary, then write it through the REST path (steps 4–6) or the
   git-wiki path below.

## New page

Use this for a page that does not exist yet (`exists: false` above, or the user asks for a page about a new
feature, e.g. `/sage wiki new /Features/Billing/Refunds`).

1. When `azureDevOps.wiki.pageTemplate` is set, seed the page from it:
   ```bash
   sage wiki-template --page "/Area/Page name" [--format json]
   ```
   In Git Bash on Windows, put `MSYS_NO_PATHCONV=1` before the command. Without it, Git Bash turns
   `"/Area/Page"` into a Windows path (`C:/Program Files/Git/Area/Page`), and `wiki-template` stops.
   It prints the page content (`{title}` and `{page}` filled in), the file in the local clone, whether it
   already exists, and the `.order` file and line to add. It writes nothing. Keep every heading of the
   template, fill each section from the code, and leave a section empty (or "None yet") rather than invent
   content. If the file already exists, edit it instead. Without `pageTemplate`, write only the drafted content.
2. **Page names:** do not use `-`, `:`, `#`, `?`, `|`, `*`, `<`, `>` or `"` in a page name. Azure DevOps
   encodes them in the file name (a `-` is the encoding of a space). `wiki-template` warns about them.
3. Add the page's name to the `.order` file of its folder, and add a row or link to it on the parent page
   when the parent lists its child pages.
4. REST path: the drafted page is one `update_wiki` action **without** an `eTag` (a 404 on read means "create").

## Writing rules (all paths)

- Every statement comes from code you read. Cite repo paths as inline code (`` `src/billing/refunds.ts` ``),
  never as relative links: the wiki is not the code repository.
- Links between pages are wiki-absolute, with spaces as `-`: `[Refunds](/Features/Billing/Refunds)`.
- If a page lists a gotcha that the change fixed, delete it.
- Project-specific rules (which extra pages a kind of change touches, area tables, status lines) live in the
  project's own rules or docs. Read them when the repo has them.

## Steps

1. **OBSERVE**
   ```bash
   sage collect --out .sage/snapshot.json --days 14
   ```
   The snapshot contains wiki pages (path, content, eTag — up to `wiki.maxPages` under `wiki.rootPath`),
   recent commits/files, and `repoScan` facts (env vars, routes, npm scripts, make targets, docs).
2. **ANALYZE**
   ```bash
   sage wiki --snapshot .sage/snapshot.json --format json
   ```
   Findings: env vars used in code but undocumented (and vice versa), routes not documented, scripts/commands
   in docs that no longer exist, pages untouched while related code changed heavily.
3. **Judgment + drafting (Claude)** for each page to change:
   - Read the **current** page content and keep its `eTag`.
   - Identify the smallest set of edits: add a row to an existing table, fix a command, add a missing env
     var with a description taken from code — not from imagination. Keep headings, order, tone, and
     formatting. Do not reformat untouched sections.
   - Verify each new statement against code (open the file in `repoScan`/git evidence). If uncertain, write
     a TODO for a human rather than inventing behavior.
   - Show the user a unified diff (old vs new) per page plus a one-line summary.
4. **PLAN** — after the user agrees with the diff, write a plan file (contract §3):
   ```json
   { "planId": "20261123T100000Z-wiki", "createdAt": "2026-11-23T10:00:00Z", "module": "wiki",
     "mode": "propose", "snapshotCollectedAt": "<meta.collectedAt>",
     "actions": [{ "id": "A-001", "type": "update_wiki", "workItemId": null, "findingId": "WIKI-002",
       "payload": { "path": "/Setup", "content": "<full new markdown>", "eTag": "<eTag from snapshot>",
                    "summary": "Document NEW_ENV_VAR added in src/config.js" },
       "evidence": ["src/config.js reads process.env.NEW_ENV_VAR (commit abc1234)"], "confidence": 0.9,
       "reason": "Env var used in code but not documented", "approval": "required",
       "idempotencyKey": "update_wiki:/Setup:<short hash of content>" }],
     "skipped": [] }
   ```
   Save as `.sage/plans/<timestamp>-wiki.json`.
5. **APPROVE + EXECUTE**
   ```bash
   sage apply --plan .sage/plans/<file>.json --approve A-001            # dry run
   sage apply --plan .sage/plans/<file>.json --approve A-001 --execute
   ```
   The `If-Match: eTag` header guarantees no one else's edit is overwritten (HTTP 412 → re-read, re-diff).
6. **VERIFY / REPORT** — page path, summary of change, link.

## Git-wiki path (`wiki.localPath`)

Page `/Area/My Page` is the file `<localPath>/Area/My-Page.md` (spaces become `-`; `wiki-pages` prints it).
A page with child pages has both `X.md` and a folder `X/`.

0. **No clone yet?** Clone the wiki repository into `wiki.localPath` (keep that folder in `.gitignore`):
   `git clone <organization>/<project>/_git/<wiki.name> <localPath>`. On HTTP 401, use an Entra token
   for one command: `git -c http.extraHeader="Authorization: Bearer $(az account get-access-token --resource
   499b84ac-1321-427f-aa17-267ca6975798 --query accessToken -o tsv)" <clone | pull | push ...>`.
1. Update the clone first:
   - `wiki.branch` set → `git -C <localPath> checkout <wiki.branch>` then `git -C <localPath> pull --rebase`.
     The team publishes straight from this branch; work on it, do not create another.
   - not set → `git -C <localPath> pull --ff-only`, then create a branch `sage/wiki-<date>-<topic>`.
2. Edit the `.md` files (same minimal-diff rules). A **new** page starts from `sage wiki-template` (see
   "New page") and also needs its name added to the `.order` file of its folder (one name per line, without
   `.md`), or it will not show up in the wiki menu. Show `git diff`.
3. After approval: commit by explicit path with `docs(<area>): <what> (<ticket>, <branch>)`, e.g.
   `docs(billing): document refund endpoint (AB#123, dev/feat/123-refunds)`. Push (or open a PR) only with
   a further, explicit approval. Never force-push; if the push is rejected, `pull --rebase` and show the
   result again.

## Failure handling

- Wiki not configured → analyze repo docs (`README.md`, `docs/**`) only; propose file edits through normal
  code review instead of `update_wiki`.
- HTTP 412 → page changed since read; re-collect and redo the diff.
- Missing eTag → do not send an unconditional overwrite; re-read the page first.
