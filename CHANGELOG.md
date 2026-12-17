# Changelog

All notable changes to this project are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning: [SemVer](https://semver.org/).

## [Unreleased]

### Added

- **Ticket body templates (`capture.bodyTemplates`).** A work item type can have fixed body sections. `item add`
  and `start --new` take one `--section-<slug>` flag per section and write the headings, so every ticket of that
  type has the same structure and the agent does not read or write a template. With `field` (for example
  `Microsoft.VSTS.TCM.ReproSteps`), the body also goes to that field, so a Bug shows its text on the form; the
  Description always gets it, for `item find` and the description checks. A missing section warns; an unknown
  one stops (`scripts/lib/body-template.js`, `capture.js`, `start-work.js`, `config.js`, `sage.js`, tests; 2026-12-17).
- **`sage start` (list) shows the free Tasks under your stories.** A new section lists the open, unassigned child
  Tasks of your open requirements, with the story number. Before, the next slice of an Active story (#8296 under
  #7972) did not show, and a separate query was needed (`scripts/lib/start-work.js`, test; 2026-12-11).

### Fixed

- `workflows/backlog-capture.md` says how to set acceptance criteria (or another field) on an existing ticket: a
  one-action `update_fields` plan, `sage apply` dry run, then `--execute`, then a read-back `<li>` count. Before, it
  did not say so, and the AC of #7971 needed a workaround (2026-12-11).
- **The suggested commit message keeps the case of an acronym.** `commitMessage` made the first letter lowercase,
  so "HOTO runs without Pulse" became "hOTO runs …" (#8296). A description that starts with two capitals now keeps
  its case (`scripts/lib/conventional.js`, test; 2026-12-11).
- `workflows/start-work.md` says that `start --new --ac` on a Task goes into the description under "Done when:".
  Before, it did not say so, and a Task was created with its "Done when" list twice (#8286, 2026-12-08).
- **`sage start` no longer moves a parent that belongs to someone else.** It moved every Proposed parent (up to 5
  levels) to the started state with auto approval and no owner check. Now a parent assigned to another person stays
  as is, with a warning (`scripts/lib/start-work.js`, test; review of #8286, 2026-12-08).
- `item add --ac` gives the Given/When/Then warning when `quality.acceptanceCriteriaFormat` is `gherkin`, as
  `start --new` does. Before, it skipped the check (`scripts/lib/capture.js`, test).
- `item add --extend N --ac ..` stops with a usage error, like `--parent`. Before, it dropped `--ac` with no message
  (`scripts/sage.js`, test).

- `item add` takes `--ac`. A requirement type (User Story, PBI) gets it in its acceptance-criteria field; other types
  get it under "Done when:" in the description, as `start --new` does. A requirement type with no `--ac` gets a
  warning. Before, `item add` had no way to set criteria and made a story with an empty field and no warning.
- **A Task or Bug made under a story with empty acceptance criteria gets a warning** (`item add` and `start --new`).
  The AC lives on the story, so the new item had no "done" to work to, and nothing said so. One check,
  `parentAcProblem`, serves both paths (`scripts/lib/hierarchy.js`, `scripts/lib/capture.js`,
  `scripts/lib/start-work.js`, tests).
- **The plan contract says how to write `System.AssignedTo`.** A bare account in an `update_fields` action applied, but the read-back compared it with the display name and reported `verified: false`. Write `"Display Name <account>"` (`references/engine-contract.md`).
- **`sage start` also starts the parents that are still New / To Do.** It moved only the item (and its child Tasks), so a Feature stayed "New" while its Story was in progress. The walk goes up while a parent is in a Proposed state and stops at the first started one. Off with `startWork.startParents: false` (`scripts/lib/start-work.js`, `scripts/lib/config.js`, tests).
- **A start-work test failed on a Windows clone with CRLF line ends.** It edited the test config with a plain `'workItems:\n'` replace, which did nothing on CRLF files; the match is now `/workItems:\r?\n/` (`tests/start-work.test.js`).
- **`.gitattributes` keeps LF line ends on every clone** (`* text=auto eol=lf`; `.cmd`/`.bat` stay CRLF), so a Windows clone with `core.autocrlf=true` checks out the same text the tests expect.

## [1.7.1] — 2026-12-05

### Fixed
- **`--repo` without a config of its own falls back to the cwd config.** In 1.7.0 it dropped to the skill default, so a worktree (no untracked `.sage/`) used the wrong project or none. A `--repo` config now also wins over `$SAGE_CONFIG` (`scripts/lib/config.js`, `scripts/sage.js`, tests).
- **With `--repo`, execution logs go to `<repo>/.sage/logs`**, next to the config they came from (`scripts/sage.js`).
- **`sage item find --parent N` stops when N does not exist** (exit 1) and warns when N is closed. Before, a typo read as "no open children" and start-work proposed a duplicate User Story (`scripts/sage.js`, `scripts/lib/capture.js`, tests).
- **`sage item find --wi-type T`** keeps one type, so start-work step 1a lists only the User Stories, never a Task or Bug as a parent (`scripts/sage.js`, `scripts/lib/capture.js`, `workflows/start-work.md`, tests).
- Help text, `README.md` and `references/engine-contract.md` give the full config lookup order and one description per `item find` form.

## [1.7.0] — 2026-12-05

### Added
- **`sage item find --parent N`** lists the open children of N, by id; with `--text` it ranks only those children. Start-work step 1a uses it to list the open User Stories under a Feature (`scripts/sage.js`, `scripts/lib/capture.js`, `workflows/start-work.md`, `references/engine-contract.md`, tests).

### Fixed
- **`--repo <path>` now also picks the config.** Every command that takes `--repo` reads `<path>/.sage/config.yaml` (or `<path>/sage.config.yaml`). Before, the config came from the current directory, so a call from another folder used the wrong project or none. An explicit `--config` still resolves from the current directory (`scripts/sage.js`, tests).

### Changed
- **Ship honours standing approval.** When the user's instructions (for example `CLAUDE.md`) give standing approval for review -> fix -> draft PR, `workflows/ship.md` and `/sage-ship` fix all review findings, push the work branch and create the PR with `--draft` without stops, then report each fix. The default stays "show first, ask" (`workflows/ship.md`, `commands/sage-ship.md`).

## [1.6.3] — 2026-12-05

### Fixed
- **`sage local-backlog --migrate` honours `workItems.requireParent`.** A migrated ticket has no parent, so with `parentRule: refuse` the item is held back (blocked, with the next step); with `warn` the create carries a warning in its evidence. Before, migrate created parentless tickets in a repo that refuses them (`scripts/lib/local-backlog-migrate.js`, `references/engine-contract.md`, `references/work-item-rules.md`, tests).
- **A Removed parent is refused and a finished parent warns, on every path.** `sage item add --parent` and `sage start --new --parent` now use the same state check as `sage item parent` (`parentStateProblem` in `scripts/lib/hierarchy.js`, `scripts/lib/capture.js`, `scripts/lib/start-work.js`, tests).
- **A refused `sage item add` is a "Stopped" report** (exit 1, `refused` in JSON), the same as `sage start --new`. Before, it was a usage error with no JSON (`scripts/lib/capture.js`, `scripts/sage.js`, tests).
- **The `sage item parent` loop check no longer passes when it cannot finish.** A walk that stops at an unreadable ancestor or after 20 levels gives a warning, or a refusal with `parentRule: refuse` (`scripts/lib/capture.js`, `scripts/sage.js`, tests).
- **`sage item add --extend N --parent M` stops** with a usage error that names `sage item parent`. Before, `--parent` was dropped with no message (`scripts/sage.js`, tests).
- **`parent-behind-child` text:** "children are in progress or done"; when all the children are done, the advice is to check the parent and close it if it has no more work (`scripts/lib/analyze/backlog.js`, `references/audit-rules.md`, tests).
- **Only a missing parent is a parent problem.** `sage start --new --parent N` turns a 404 into "work item N does not exist" (no request URL). A sign-in error or a timeout now shows as itself, not as a wrong parent (`scripts/lib/start-work.js`, tests).
- **`startWork` no longer changes the caller's draft.** It cached the parent on the draft, so a reused draft kept a stale parent (`scripts/lib/start-work.js`, tests).

## [1.6.2] — 2026-12-05

### Fixed
- **`parentRule: refuse` now fails closed.** A parent that cannot be read (wrong id, deleted, network error), or whose type is not known, is now a parent problem: refused with `refuse`, a warning with `warn`. Before, `sage start --parent N` turned a failed read into "no type", and the type check passed it silently (`scripts/lib/hierarchy.js`, `scripts/lib/start-work.js`, tests).
- **A refused `sage start --new` is a normal report.** It shows "Stopped:", exits 1 and gives JSON with `--format json`. Before, it was a thrown error with no JSON (`scripts/lib/start-work.js`, tests).
- **`sage item parent` refuses a loop.** It walks the parents of the new parent and stops when #N is among them (`scripts/lib/capture.js`, `scripts/sage.js`, tests).
- **`setParent` checks the planned old parent in its own read.** The rev test guards that read, so a parent change after the executor's read is no longer removed without a warning (`scripts/lib/adapters/azure-devops.js`, `scripts/lib/adapters/mock.js`, `scripts/lib/execute.js`, `scripts/lib/adapters/index.js`, tests).
- An empty `workItems.parentRule:` key (null) now means the default, not a config error (`scripts/lib/config.js`, tests).
- Format slip `STATUS_WORDS ={` in `scripts/lib/capture.js`.

## [1.6.1] — 2026-12-05

### Added
- **Audit rule `parent-behind-child` (low):** a parent in a Proposed state while a child is in progress, resolved or completed. One finding for each parent, with the started children as evidence. Before, no rule compared a parent's state with its children's states, so a new Epic stayed "New" above an Active Feature and nothing reported it (`scripts/lib/analyze/backlog.js`, `references/audit-rules.md`, tests).
- **`sage item parent --id N --parent M`:** makes #M the parent of #N. A work item has one parent, so the old parent link goes in the same update. The `workItems.hierarchy` type check applies (a warning, or refused with `parentRule: refuse`). Refused when #M is removed or already the parent; warns when #M is finished, or still Proposed while #N has started. The executor skips the move when the parent changed after the plan. Before, a re-parent needed raw `az` calls (`scripts/lib/capture.js`, `scripts/sage.js`, `scripts/lib/execute.js`, `scripts/lib/adapters/azure-devops.js`, `scripts/lib/adapters/mock.js`, `commands/sage-backlog.md`, `SKILL.md`, `references/engine-contract.md`, tests).

### Changed
- **A new parent of started work starts in the started state:** `workflows/start-work.md` (step 1b) and `workflows/backlog-capture.md` say to move a new parent to `workItems.transitions.workStarted` when a child is already in progress or done. Never leave a parent in a Proposed state above started work.
- The plan table shows an `add_link` of kind `related` or `parent` as `<kind> #<id>`, not as "link PR" (`scripts/lib/report.js`).

## [1.6.0] — 2026-12-05

### Added
- **`workItems.parentRule` (`warn` | `refuse`, default `warn`):** what a missing parent, or a parent of a type that `workItems.hierarchy` does not allow, does when SAGE creates a ticket. With `refuse`, `sage start --new` and `sage item add` stop and name the parent type to pass. Before, a missing parent was only a warning in `sage start --new`, `sage item add` did not check the parent at all, and neither checked the parent's type, so a Feature was created with no Epic. A team that wants the full chain Epic → Feature → User Story → Task sets `requireParent: [Feature, User Story, Task, Bug]` and `parentRule: refuse` (`scripts/lib/hierarchy.js`, `scripts/lib/start-work.js`, `scripts/lib/capture.js`, `scripts/sage.js`, `scripts/lib/config.js`, `config/config.example.yaml`, tests).

### Changed
- **New tickets name their parent:** `workflows/start-work.md` (step 1b) and `workflows/backlog-capture.md` say that every type in `requireParent` needs a parent of an allowed type: a new Feature needs an Epic (an open one, or a new one after approval). Never offer "no parent" for such a type (`references/work-item-rules.md`, `modules/work-items.md`).
- **`/sage finish` step 5 reads the repo rules too:** a post-merge step can be in a rule that `CLAUDE.md` only names (for example "put the pushed wiki page URLs in a PR comment"). Before, step 5 read only `CLAUDE.md` and the project skills, so it missed such steps (`workflows/finish-work.md`).

## [1.5.6] — 2026-12-05

### Added
- **`/sage doctor` shortcut:** a new `commands/sage-doctor.md` runs `sage doctor` and explains each WARN or FAIL with one next step. Before, `doctor` was not a shortcut, so the install guide gave the long `node …/sage.js doctor` command. The packaged `INSTALL.md` now says `/sage doctor`. A new test checks that `SKILL.md` lists every `commands/sage-<name>.md` as a shortcut (`commands/sage-doctor.md`, `SKILL.md`, `README.md`, `scripts/package.js`, `tests/package.test.js`).

## [1.5.5] — 2026-12-05

### Added
- **Install guide for a repo copy:** the packaged `INSTALL.md` now starts with "Already in your repo?". It tells a teammate with `<repo>/.claude/skills/sage` to sign in, restart Claude Code and run `sage.js doctor`, and not to copy SAGE again. Before, the guide had only the personal install steps, and a teammate could think SAGE needed a second install (`scripts/package.js`, `tests/package.test.js`).

## [1.5.4] — 2026-12-05

### Fixed
- **Project-scoped install made duplicate commands:** the README now says to use `--no-commands` for a repo copy. Before, it said to copy the commands to `<repo>/.claude/commands`, and buildnova got 18 `sage*.md` files that duplicated the skill's `commands/` (`README.md`).
- **Reminder named commands that a repo copy does not have:** `sage remind` now says `/sage wiki`, `/sage sync my` and `/sage start`. These work in a user install and in a repo copy. Before, it said `/sage-wiki` and the other `/sage-<name>` forms, which exist only in a user install (`scripts/lib/remind.js`, `tests/features-1.3.test.js`).

## [1.5.3] — 2026-12-05

### Added
- **Doctor warns about duplicate local ids:** `sage doctor` shows a WARN when the local backlog file repeats an id and `localBacklog.ticketTags` has only one tag. Before, the user saw the problem only in a migrate dry run, as items listed "ambiguous" (19 in buildnova) (`scripts/lib/doctor.js`, `tests/capture.test.js`).
- **Migrate preview shows the state of every create:** a create without a target state now says "stays in the initial state". Before, the line showed no state, and the user could not tell if a state was missing (`scripts/lib/local-backlog-migrate.js`, `tests/capture.test.js`).

### Fixed
- **Repo copy fails the repo's linters:** the project-scoped install note now says to exclude `.claude/skills/sage` from the repo's linters and formatters. Before, buildnova's CI ran `biome check .` on the copy and the PR build failed with 126 errors (`README.md`).
- **Migration doc gaps:** the dropped-items steps now say to copy the skill's `config/policies.yaml` when the repo has no `.sage/policies.yaml`, that the default map already allows `backlog-drop` and `backlog-merge` (add `local-backlog-migrate`), and that `maxCreatesPerRun` (default 5) means 27 new tickets take 6 runs (`workflows/backlog-capture.md`).

## [1.5.2] — 2026-12-05

### Added
- **Human titles for migrated tickets:** `sage local-backlog --migrate` reads an optional `- **title:** <text>` line per item (`localBacklog.titleLine`) and uses it as the new ticket's title. Without the line, the title still comes from the slug. Before, every new ticket got a slug title ("Wmc only billing") that a PO or tester could not read (`scripts/lib/local-backlog.js`, `scripts/lib/local-backlog-migrate.js`, `scripts/lib/config.js`, `config/config.example.yaml`, `workflows/backlog-capture.md`, `tests/capture.test.js`).

## [1.5.1] — 2026-12-05

### Added
- **Area path on new tickets:** `sage start --new` and `sage item add` take `--area "Project\Area"`. For `item add` it overrides `capture.areaPath`. Before, a new ticket always got the project's default area (or `capture.areaPath`), and the user had to fix it with `az boards work-item update --area` after each create (`scripts/sage.js`, `scripts/lib/start-work.js`, `scripts/lib/capture.js`, `workflows/start-work.md`, `workflows/backlog-capture.md`, `tests/start-work.test.js`, `tests/capture.test.js`).

### Fixed
- **`item add` preview hid the draft:** the Markdown output of `sage item add` now shows a "New ticket" block (type, title, parent, iteration, area, tags, related links) before the board updates. Before, the preview said only "new backlog item: not in --approve list", so the user had to read `--format json` to review the draft before approval (`scripts/lib/capture.js`, `tests/capture.test.js`).

## [1.5.0] — 2026-12-05

### Fixed
- **Remind without config:** `sage remind` now says "Azure DevOps is not set up for this repository" when the config has no organization or project. Before, it said "not reachable", and the user looked at login or the network instead of the config (`scripts/lib/remind.js`, `tests/features-1.3.test.js`).
- **Wiki pages base ref:** without `--base`, `sage wiki-pages` now compares with `origin/<default>` when that ref exists, and `wiki-sync.md` says to run `git fetch origin` first. Before, it used the local default branch; in a worktree with a stale local `master` it listed the wrong pages (`scripts/lib/wiki-pages.js`, `workflows/wiki-sync.md`, `tests/features-1.3.test.js`).
- **Missing wiki clone:** when the `wiki.localPath` folder does not exist (for example in a worktree), `sage wiki-pages` and `sage wiki-template` now report `exists: null`, a top-level `wikiClone: { path, found: false }` and the line "wiki clone <path> not found: page existence unknown". Before, every page showed `NEW PAGE` (`scripts/lib/wiki-pages.js`, `scripts/sage.js`, `workflows/wiki-sync.md`, `tests/features-1.3.test.js`).
- **Finish order:** `/sage finish` now updates the wiki before it moves the tickets and marks the local backlog item done, so an item is done only after its docs are. New optional config `localBacklog.doneCommand` (for example `/backlog done {id}`): finish offers that command instead of editing the backlog file (`workflows/finish-work.md`, `commands/sage-finish.md`, `scripts/lib/config.js`, `config/config.example.yaml`, `tests/features-1.3.test.js`).
- **Git Bash page paths:** `sage wiki-template` now stops with a clear message when Git Bash turned `"/Area/Page"` into a Windows path, and `wiki-sync.md` says to use `MSYS_NO_PATHCONV=1`. Before, it planned a page under `C:/Program Files/Git/...` (`scripts/lib/wiki-pages.js`, `workflows/wiki-sync.md`, `tests/features-1.3.test.js`).
- **az encoding advice:** `ship.md` and `pr-review.md` no longer claim that `PYTHONIOENCODING=utf-8` stops `az` from dropping emoji and em dashes on Windows; it does not. They now say to send such text as a UTF-8 JSON file with `az rest --body @file.json` and to check it with `curl`, not with an `az` read-back (`workflows/ship.md`, `workflows/pr-review.md`).

### Added
- **Backlog capture on the board:** new engine command `sage item find|add|done|drop|merge` and `/sage backlog add|find|done|drop|merge` (no subcommand = refinement, as before). `add` finds open tickets first and refuses a likely duplicate unless `--force`; `--extend N` adds the detail to an existing ticket as a comment; new tickets get their type from `capture.typeByTag`, tags from `capture.tags` and go to `capture.iterationPath` (default: the backlog, not a sprint), with `related` links. `done` adds an outcome comment and the completion state. `drop` (reason required) and `merge` (the kept ticket gets one comment with the folded titles and descriptions plus `related` links) may move a ticket to Removed: new policy `protected.allowTransitionTo` allows it per plan module (`backlog-drop`, `backlog-merge`), and each move still needs approval. A policies file that sets `allowTransitionTo` replaces the default map, and `sage apply --plan` never uses these exceptions (anyone can edit a plan file). The state move goes before the comment and the links, because each write adds a revision and the move checks the revision it was planned on. `--extend` refuses a finished or removed ticket. A merge gives each folded ticket an equal share of `limits.maxCommentLength`, cuts by whole paragraphs and warns when it cut text. Duplicate search reads the newest 5000 tickets and warns when the project has more. `create_work_item` now takes `payload.state` and `payload.relations`. New `workflows/backlog-capture.md` (find, judge by meaning, extend or add, link; suggest on keywords). Before, a team kept a second backlog in a markdown file because SAGE could not capture work, and the two lists drifted (`scripts/lib/capture.js`, `scripts/lib/plan.js`, `scripts/lib/execute.js`, `scripts/lib/adapters/*`, `scripts/lib/config.js`, `scripts/sage.js`, `config/*.yaml`, `workflows/backlog-capture.md`, `commands/sage-backlog.md`, `SKILL.md`, `modules/governance.md`, `references/engine-contract.md`, `README.md`, `tests/capture.test.js`).
- **Move a local backlog file to the board:** new `sage local-backlog --migrate` (one time, safe to re-run). It links each unlinked item to the ticket that carries `localBacklog.ticketTags` (a Story with child Tasks counts once, by its root; an id that occurs twice in the file must narrow by the other tags), creates tickets for the rest (`capture.typeByTag`, `localBacklog.migrateTags`, state from the item's status; `done` honours `workItems.transitions.qaSignOff`; an item with less than `thresholds.minDescriptionLength` characters of text is blocked), proposes state moves where the file is ahead of the board, and reports ambiguous, blocked and board-ahead items. It writes the `ado:` links into the file only with `--execute`; links to tickets found by tag also need `--approve links` (or `--approve all`). It reads the newest 5000 tickets and warns when the project has more. Dropped items need a temporary policies file. New config `localBacklog.tagLine`, `ticketTags` (default `['{id}']`, so a re-run finds the tickets it created), `migrateTags`; `sage local-backlog` items now carry `tag` and `endLine` (`scripts/lib/local-backlog-migrate.js`, `scripts/lib/local-backlog.js`, `scripts/sage.js`, `config/config.example.yaml`, `workflows/backlog-capture.md`, `references/engine-contract.md`, `tests/capture.test.js`).
- **New wiki page template:** new config `azureDevOps.wiki.pageTemplate` (markdown; `{title}` = last part of the page path, `{page}` = full path) and the read-only command `sage wiki-template --page "/Area/Page" [--format json]`. It prints the seeded page, its file in the local clone, and the `.order` line to add, and warns about page names that Azure DevOps encodes (`-`, `:`, `#`, …). `sage wiki-pages` now reports `exists` per page (`NEW PAGE` in text output). `workflows/wiki-sync.md` has a "New page" section, generic writing rules (inline-code repo paths, wiki-absolute links), and the clone and HTTP 401 token steps for a git wiki. Before, a page that SAGE created had no standard sections, so a project kept its own wiki skill only for that (`scripts/lib/wiki-pages.js`, `scripts/lib/config.js`, `scripts/sage.js`, `config/config.example.yaml`, `workflows/wiki-sync.md`, `commands/sage-wiki.md`, `modules/wiki.md`, `README.md`, `references/engine-contract.md`, `tests/features-1.3.test.js`).
- **Ship and finish:** new `workflows/ship.md` + `/sage ship` (code review first, commit, merge the default branch in, push, `az repos pr create --work-items`, read back the link, PR build check; wiki pages listed for after merge) and `workflows/finish-work.md` + `/sage finish` (confirm the PR merged and no commits are lost, remove the clean worktree, `pull --ff-only`, delete the source branch locally and remotely, move tickets through `sage sync`, wiki sync, the repo's own post-merge steps). The `SKILL.md` git rule now allows these writes for these two workflows only, each after approval. Found by a scan of past sessions: about 20 manual "raise pr" runs and 12 manual post-merge cleanups (`workflows/*.md`, `commands/sage-ship.md`, `commands/sage-finish.md`, `SKILL.md`, `README.md`).
- **CI pipelines (Module L):** new `sage pipelines` command and `/sage pipelines`. `collect` now reads Azure Pipelines definitions and runs (YAML and classic), the failed steps of the newest failed runs and the work items linked to runs (`--no-pipelines` or `azureDevOps.pipelines.enabled: false` skips it). Rules: `default-branch-broken`, `pipeline-failing-repeatedly`, `flaky-pipeline`, `pr-build-failing`, `done-with-failing-build`, `stuck-run`, `pipeline-slowdown`, plus per-pipeline pass rate and median duration. New action type `queue_pipeline_run` (approval required), proposed only for a likely-flaky failure on the default branch, and the one-off `sage run-pipeline --definition <id> [--branch] [--commit] [--execute]`; the executor skips it when a run is already queued or running or the commit already passed, and reads the new run back. SAGE never cancels, deletes or edits pipelines. New config `azureDevOps.pipelines`, thresholds `pipelineFailStreak`, `pipelineStuckHours`, `pipelineSlowdownFactor`; PAT scope Build: Read (Read & execute to re-run) (`scripts/lib/adapters/*`, `scripts/lib/collect/snapshot.js`, `scripts/lib/analyze/pipelines.js`, `scripts/lib/execute.js`, `scripts/lib/plan.js`, `scripts/lib/config.js`, `scripts/lib/report*.js`, `scripts/sage.js`, `config/*.yaml`, `modules/pipelines.md`, `workflows/pipelines.md`, `commands/sage-pipelines.md`, `SKILL.md`, `README.md`, `references/*`, `tests/pipelines.test.js`).
- **PRs with no completed build:** new rule `pr-build-missing` (high). It reports an active PR when one of its pipelines has only canceled PR runs in the window, so no build gave a pass or fail result. Before, `pr-build-failing` skipped canceled runs and then said nothing, and the PR looked the same as one with a green build. The PR build check now works per pipeline. `pulse` counts these PRs in its CI line (`metrics.ci.prsWithoutBuild`). A PR with no run in the window is still not reported (`scripts/lib/analyze/pipelines.js`, `scripts/lib/analyze/pulse.js`, `scripts/lib/report-modules.js`, `references/audit-rules.md`, `references/engine-contract.md`, `modules/pipelines.md`, `workflows/pipelines.md`, `workflows/project-pulse.md`, `README.md`, `tests/pipelines.test.js`).
- **CI in audit and pulse:** `sage audit` now runs the pipelines rules as one of its families (findings keep `sourceModule: pipelines`; the flaky re-run action stays in the plan, approval required) and prints a `pipelines` metrics row. `sage pulse` adds a CI line (`metrics.ci`: runs, pass rate, failed, queued or running, pipelines failing on the default branch, failing PR builds, flaky pipelines, stuck runs) and repeats critical/high CI findings. Without pipelines data, both report a data gap (`scripts/lib/analyze/audit.js`, `scripts/lib/analyze/pulse.js`, `scripts/lib/report-modules.js`, `references/audit-rules.md`, `references/engine-contract.md`, `modules/pipelines.md`, `workflows/audit.md`, `workflows/project-pulse.md`, `tests/pipelines.test.js`).
- **Related work at start:** `workflows/start-work.md` step 2a lists the ticket's open `related` links and the local backlog's `related:` items, and asks which to take on in the same branch, PR or Task. New tickets: step 1c extends an existing ticket first; step 4a proposes `related` links after creation.
- **Merge and link in refinement:** `workflows/backlog-refinement.md` finds duplicates by meaning, proposes merges (link, comment, detail copied to the kept item), close candidates (superseded or already shipped, with evidence) and `related` links, in Azure DevOps and the local backlog. `commands/sage-start.md` and `commands/sage-backlog.md` point to the new steps.
- **Raise a pull request:** `SKILL.md` intent table now routes "raise a PR" (code review first, push, `az repos pr create --work-items`, wiki URLs in the description). Before, no route covered it, and the PR was made with raw `az` calls.

## [1.4.0] — 2026-12-04

### Fixed
- **Start work with a dirty tree:** `workflows/start-work.md` now says to stop and ask (stash, carry over, or
  no branch) when the tree has uncommitted changes and the current branch belongs to a different ticket.
  Before, the preview only noted it, and the changes went onto the new work branch.
- **Pull request review on Windows:** `workflows/pr-review.md` now sets `PYTHONIOENCODING=utf-8` before the
  `az` calls. Without it, `az` dropped non-cp1252 characters (em dashes, arrows) from thread text, which broke
  the read-back and the dedupe against existing threads.

### Added
- **Pull request review:** new `workflows/pr-review.md` and `/sage review-pr <id | URL>`. Reviews an Azure
  DevOps PR read-only (`az repos pr`, `git diff` at the PR head, the repo's must-rules), reports verified
  findings by severity, and after approval posts one comment thread per finding (inline where possible)
  through `az devops invoke ... pullRequestThreads`. Never votes, completes or changes the PR.
- **Local backlog status sync:** `sage local-backlog --sync [--local-id <id>]` moves linked tickets forward
  to match the file (in-progress → started state, done → completion state honouring `qaSignOff`, dropped →
  Removed, which the default policies block). File → board only; never moves a ticket back. Goes through the
  normal plan: dry-run by default, `--approve` + `--execute` to write. New config keys
  `localBacklog.inProgressStatuses` and `localBacklog.droppedStatuses`; new state event `workRemoved`
  (`scripts/lib/local-backlog-sync.js`, `scripts/sage.js`, `scripts/lib/states.js`). With `--local-id`, the
  text output shows only the sync result, not the full list of items without a ticket.
- **Board column check (manual):** new `board-column-state-mismatch` rule in the catalogue for a team board
  whose columns map states the process does not have, which makes the board show no cards. Manual check only;
  the engine does not run it yet (`references/audit-rules.md`).
- **Start work on a User Story (docs):** `workflows/start-work.md` now says that starting a story also starts
  its child Tasks, and how to keep the branch on the Task (`--no-branch` on the story, then start the Task).

### Fixed
- **`hooks install` survives a removed repo copy:** the SessionStart hook now points at the stable
  `~/.claude/skills/sage/scripts/sage.js` when it exists, not at the copy that ran the install. A hook that
  pointed at a per-repo copy failed with `MODULE_NOT_FOUND` on every session start after that copy was
  removed (`scripts/lib/hooks.js`).

### Changed
- **Sprint Goal lives on a "Sprint N" wiki page:** Azure Boards has no Sprint Goal field, so after the team
  chooses the goal, sprint planning (new step A.5) records it on `/Sprints/<sprint name>` from a page
  template (goal, scope, capacity, risks, outcome). Sprint start updates scope and risks; sprint review reads
  the goal and fills the outcome. All writes need approval (`workflows/sprint-management.md`,
  `commands/sage-plan-sprint.md`).
- **Backlog refinement proposes a priority from evidence:** the `missing-priority` finding now carries
  "Proposed priority <n> (to confirm): <evidence>" and `data.proposedPriority` when the parent has a
  priority, the item blocks prioritized items (highest wins), or its prioritized backlog-order neighbours
  agree. With no evidence it says to ask the Product Owner and proposes nothing. Proposal confidence is 0.7
  (linked items) or 0.5 (backlog order); the rule name is unchanged. The workflow adds priority to drafting
  and to the `update_fields` example (`scripts/lib/analyze/backlog.js`, `workflows/backlog-refinement.md`,
  `references/audit-rules.md`).
- **No ticket without a description:** `sage start --new` stops, and the executor skips any
  `create_work_item` (from any plan), when the description (or a Bug's repro steps) is shorter than
  `thresholds.minDescriptionLength` (30). The start-work and code-to-board workflows tell Claude to ask the
  user when the work is unclear and never to invent a description (`scripts/lib/start-work.js`,
  `scripts/lib/execute.js`, `workflows/start-work.md`, `workflows/code-to-board.md`).
- **`startWork.comment` is now `false` by default:** `sage start` no longer posts "Work started on branch …",
  because the ticket's branch link already shows it. Set `startWork.comment: true` to turn it back on;
  `--no-comment` still wins (`scripts/lib/config.js`, `scripts/lib/start-work.js`).
- Ticket comments say **what was implemented in the code**, not git bookkeeping. `composeComment` drafts
  "What was implemented" / "Still in progress" from commit subjects and bodies (PR title and description
  when no commit is in the evidence), drops conventional-commit prefixes, `AB#` IDs and trailers, and no
  longer lists PR numbers, merge dates, SHAs or authors (the ticket's Development links show them).
  Evidence entries now carry commit `body` and PR `description`. The commenting and sync workflows tell
  Claude to rewrite the draft from the diff (`scripts/lib/comments.js`, `scripts/lib/analyze/evidence.js`,
  `workflows/ticket-commenting.md`, `workflows/ticket-sync.md`).
- Start-work workflow: a spike is a **Task** under the User Story it serves, titled `Spike: <question>`.
  Its outcome is a findings report (comment on the Task, or a linked ADR / wiki page) and, only if the
  findings show work to do, a follow-up Task under the same story after approval
  (`workflows/start-work.md`, step 1).
- `sage start` on a requirement (User Story / PBI) also starts its open child Tasks that are unassigned or
  yours, and warns with the create command when it has none. Turn off with `startWork.startChildTasks: false`
  (`scripts/lib/start-work.js`, report field `children`, new "Child Tasks" section).

### Fixed
- `update_wiki` can now **create** a page: a 404 on the first read means a new page, written without
  `If-Match`. A payload `eTag` for a page that no longer exists skips the action. Before, any new path
  failed with HTTP 404 (`scripts/lib/execute.js`).

## [1.3.0] — 2026-11-25

All new features are optional and off until configured.

### Added
- **Exact wiki pages:** config `azureDevOps.wiki.pageMap` (repo-relative JSON `{"<path prefix>": ["/Page"]}`,
  longest prefix wins, `_` keys are comments) and `wiki.ignore` (regexes). `sage wiki-pages [--base <ref>]`
  lists the pages that document the files changed on this branch (committed, uncommitted and untracked) plus
  unmapped files (`scripts/lib/wiki-pages.js`, read-only git).
- Wiki sync workflow: step 0 hands over to `wiki.delegateSkill` (a project's own wiki skill) when set;
  page-map path updates only what became untrue (endpoints, states, entities, routes, rules, tests, gotchas);
  git-wiki path works on `wiki.branch` with `pull --rebase`, adds new pages to `.order`, commits
  `docs(<area>): <what> (<ticket>, <branch>)` and pushes only after approval, never forced.
- **Definition of Done:** config `quality.definitionOfDone` (markdown checklist). `sync` closing findings
  carry `data.definitionOfDone`; doctor checks the file exists.
- **Given / When / Then:** config `quality.acceptanceCriteriaFormat: free | gherkin`. `backlog` reports
  `acceptance-criteria-format` with a draft; `start --new` warns (`scripts/lib/quality.js`).
- **Local backlog:** config `localBacklog` (path, heading/status regexes, link label, done statuses).
  Snapshot `localBacklog`; `sage local-backlog` compares it with tickets (unlinked, missing, open/done
  mismatches); `sage start --local-id <id>` writes `- **ado:** #<N>` under the item (`scripts/lib/local-backlog.js`).
- **Work notes:** config `notes.dirs`, `notes.maxFiles`. Snapshot `notes` (ticket ids, local ids, outcome
  section); `sync` closing findings carry the newest notes as evidence (`scripts/lib/collect/notes.js`).
- **Reminders:** `sage remind [--hook]` (branch ticket, my open tickets, merged-but-not-done, open PR;
  `--hook` prints one line, is time-limited and always exits 0) and `/sage-remind`.
  `sage hooks install|uninstall [--user]` adds/removes a Claude Code `SessionStart` hook; refuses to touch a
  settings file that isn't valid JSON (`scripts/lib/remind.js`, `scripts/lib/hooks.js`).
- Mock adapter: `listPullRequests`, `getPullRequestWorkItemIds`.
- `tests/features-1.3.test.js` (19 tests).

### Changed
- **One folder download:** `npm run package` now builds a single `sage/` folder (zip top level `sage/`) that
  is copied into `.claude/skills`. Shortcuts are `/sage <name> [args]` (e.g. `/sage start 1234`); `SKILL.md`
  routes the first word to `commands/sage-<name>.md`, which now ship inside the skill.
- Docs refer to `/sage <name>` instead of `/sage-<name>`.

### Fixed
- Local backlog: items inside code blocks (e.g. a template) are no longer read as real items.

## [1.2.0] — 2026-11-25

### Added
- Config `workItems.transitions.qaSignOff` — who moves a ticket to done after the dev's work is merged.
  `true`: QA does; SAGE stops at the hand-off state (`workCompleted`) and never proposes a done state, and a
  ticket already in the hand-off state is not reported as out of date. `false`: the project has no QA, so
  SAGE proposes the done state for the dev (also for tickets already handed off). `null` (default): unchanged.
- Config `workItems.transitions.workDone` — the "finished and accepted" state; default the first verified
  Completed state. `states.completionTarget()` combines it with `qaSignOff`.
- `config.example.yaml`: commented example for a custom flow (New → WIP → Committed → Done, QA signs off).
- Config check: `qaSignOff` must be true, false or null.
- **Drop-in download:** `npm run package` (`scripts/package.js`, no dependencies) builds
  `dist/sage-<version>.zip` and the same as a folder, laid out like a `.claude` folder (`skills/sage/`,
  `commands/`, `INSTALL.md`). Users copy `skills` and `commands` into their `.claude` folder — no installer.
  `tests/package.test.js` checks the layout, the zip and that no user data or tests are included.

### Changed
- `sage init` prints the full path to `sage.js` for the next step (works from an installed skill).

## [1.1.0] — 2026-11-23

### Added
- **Start work** (`sage start`, `/sage-start`, `workflows/start-work.md`): list my open tickets in the current
  sprint, or start one by ID, or create one from a plain-language draft (duplicate check, needs approval) and
  start it. Starting assigns the ticket to me, moves it into the current sprint, moves it to the verified
  "started" state (never a guessed name), comments "Work started on branch …" and creates/switches the local
  branch `<dev>/<type>/<id>-<slug>` (never pushes). Refuses finished/removed tickets and other people's
  tickets unless `--take`. Prints a Conventional Commits message with `Refs: AB#<id>`.
- `scripts/lib/conventional.js` (Conventional Commits 1.0.0 types, slugs, branch names, commit validation),
  `scripts/lib/git-branch.js` (the only git write), `scripts/lib/start-work.js`.
- Config `startWork` (branch template, dev name, type mapping, branch/fetch/comment/sprint switches) and
  policies `startWork` (per-action approval — board changes on your own ticket `auto`, creating `required` —
  and `duplicateCheck`).
- Adapter `getMe()` and `listMyItemIds()`; mock equivalents (`--as "<name>"`).
- `tests/start-work.test.js` (14 tests).

### Fixed
- Executor read-back for `System.AssignedTo` compares display names, so "Name <account>" writes verify.

### Added
- Claude Code skill `sage` (`SKILL.md`) with intent routing, safety rules, tool discovery and the
  OBSERVE → ANALYZE → PLAN → APPROVE → EXECUTE → VERIFY → REPORT operating model.
- Zero-dependency Node engine (`scripts/sage.js`) with commands `doctor`, `init`, `collect`, `audit`, `sync`,
  `health`, `pulse`, `backlog`, `code-to-board`, `wiki`, `retro`, `release-notes`, `daily`, `plan-sprint`,
  `apply`, `comment`.
- Snapshot contract (`references/engine-contract.md`) shared by live collection, MCP-built snapshots and
  fixtures.
- Azure DevOps REST 7.1 adapter with Azure CLI (Entra token) and PAT transports; mock adapter.
- Read-only git collector and repository scanner (env vars, routes, scripts, docs).
- State-category resolution (config → discovered process → default names for classification only) and
  verified-state transitions.
- Approval-gated executor: dry run by default, approved IDs only, rev drift checks, comment dedupe,
  protected fields/states, limits, read-back verification, JSONL audit log.
- Governance policies (`config/policies.yaml`) and fully commented `config/config.example.yaml`.
- Workflows: audit, ticket sync, wiki sync, sprint management, ticket commenting, backlog refinement, daily
  scrum, retrospective, release notes, project pulse, code-to-board.
- Module reference cards, references (architecture, integrations, security, work item rules, Scrum rules,
  tool discovery).
- Twelve slash commands and a cross-platform installer (`scripts/install.js`, copy or junction/symlink).
