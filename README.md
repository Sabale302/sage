# S.A.G.E. — Scrum Automation & Governance Engine

An intelligent Scrum operations agent for **Azure DevOps** (Boards, Repos, Pull Requests, Wiki, Sprints) and
**git**, delivered as a **Claude Code skill** plus a **zero-dependency Node engine**.

Claude handles intent, judgment and writing (comments, wiki edits, ticket rewrites, retros). The engine
handles collection, rule-based analysis, action planning, and approval-gated execution with an audit log.
SAGE is read-only by default and never writes without your explicit approval.

## Features

| Module | What it does | Command |
|---|---|---|
| **A. Sprint audit** | Read-only hygiene check: evidence for Done, stale, blocked, WIP, hierarchy, quality | `/sage audit`, `sage audit` |
| **B. Smart ticket sync** | Match commits/branches/PRs to work items; propose links, state moves, evidence comments; verify "Done" | `/sage sync`, `sage sync` |
| **C. Sprint management** | Planning pack (velocity from history, capacity, readiness, dependencies, goal drafts), health checks | `/sage plan-sprint`, `/sage health` |
| **D. Backlog refinement** | Find poor-quality/unready items, duplicates; intent-preserving rewrites with approval | `/sage backlog`, `sage backlog` |
| **E. Code-to-board** | Associate code with work items, find untracked work, create tickets on strong evidence | `/sage code-to-board` |
| **F. Wiki sync** | Detect documentation drift from code; minimal, structure-preserving, eTag-safe page updates | `/sage wiki`, `sage wiki` |
| **G. Ceremonies** | Daily Scrum digest, retrospective data pack | `/sage daily`, `/sage retro` |
| **H. Release notes** | Git range + PRs + work items → traceable release notes | `/sage release-notes` |
| **I. Project pulse & governance** | One-page status; policies, approvals, limits, audit log | `/sage pulse`, `sage apply` |
| **J. Start work** | Pick your ticket (or create one in plain language), then assign it, move it into the sprint and to "started", comment, and create the branch `<dev>/<type>/<id>-<slug>` | `/sage start`, `sage start` |
| **K. Reminders** | What's open for you: the ticket for this branch, your open tickets, merged work whose ticket is still open, your open PR — on demand or at the start of every Claude Code session | `/sage remind`, `sage remind`, `sage hooks install` |
| **L. CI pipelines** | Is CI green? Broken default branch, repeated failures, likely-flaky runs (same commit failed and passed), failing PR builds, PRs with no completed build (every run canceled), done tickets with a failing build, stuck or slower runs; re-run a pipeline with approval | `/sage pipelines`, `sage pipelines`, `sage run-pipeline` |

**Optional extras (all off until you set them in the config):**

| Extra | Turn it on with | What you get |
|---|---|---|
| Exact wiki pages | `azureDevOps.wiki.pageMap` (+ `ignore`, `branch`) | `sage wiki-pages` lists exactly which wiki pages document the files your branch changed; wiki sync edits only those |
| New-page template | `azureDevOps.wiki.pageTemplate` (markdown, `{title}`, `{page}`) | A new wiki page starts with your team's standard sections; `sage wiki-template --page "/Area/Page"` prints it with the file and `.order` line |
| Your own wiki skill | `azureDevOps.wiki.delegateSkill: "/wiki"` | `/sage wiki` hands over to the project's own wiki skill instead |
| Definition of Done | `quality.definitionOfDone: docs/definition-of-done.md` | Before a ticket is closed, SAGE checks the evidence against your checklist |
| Given / When / Then | `quality.acceptanceCriteriaFormat: gherkin` | Backlog checks and new tickets use "Given …, when …, then …" acceptance criteria |
| Local backlog file | `localBacklog.path: docs/backlog.md` | `sage local-backlog` compares the file with the board; `sage local-backlog --sync` moves linked tickets forward to the file's status (with approval); `sage start --local-id B-12` links an item to its ticket; `sage local-backlog --migrate` moves the whole file to the board one time (links, creates the missing tickets, with approval) |
| Backlog capture | `capture.typeByTag` (tag → work item type), `capture.tags`, `capture.iterationPath` | `/sage backlog add …` creates the ticket with the right type and tags in the backlog, not in a sprint |
| Ticket body templates | `capture.bodyTemplates` (type → `sections`, optional `field`) | Every new ticket of a type has the same sections; the agent passes `--section-<slug>` text and the engine writes the headings (a Bug's body can also go to Repro Steps) |
| Work notes | `notes.dirs: [docs/sessions]` | The closing comment on a ticket is drafted from the "Outcome" section of the newest note that mentions it |

## Architecture (summary)

```
User ⇄ Claude (SKILL.md, workflows) ──► sage collect ──► .sage/snapshot.json ──► analyzers ──► findings + plan
          ▲          │ MCP tools (optional) ─┘                                                    │
          └──────────┴──── approval of action IDs ──► sage apply --execute ──► Azure DevOps ──► audit log
```

Everything is **snapshot-centric**: Azure CLI, PAT, MCP and offline fixtures all produce the same JSON
snapshot, so analysis is deterministic and testable. Details: `references/architecture.md`,
contract: `references/engine-contract.md`.

## Requirements

- Node.js ≥ 18.17 (no npm packages required)
- git (for code analysis)
- One of: Azure CLI signed in (`az login`), a PAT in `AZURE_DEVOPS_EXT_PAT`, Azure DevOps MCP tools in your
  Claude session, or nothing (offline/mock mode)
- Claude Code (for the skill and slash commands; the CLI works standalone too)

## Installation

### Download and drop in (easiest)

1. Get `sage-<version>.zip` (or the unzipped `sage-<version>` folder) from whoever shares SAGE with you.
2. Copy its `sage` folder into your skills folder — `C:\Users\<you>\.claude\skills` on Windows,
   `~/.claude/skills` on macOS/Linux. Replace the old `sage` folder if there is one.
3. Restart Claude Code, and sign in once with `az login` (or set `AZURE_DEVOPS_EXT_PAT`).

Shortcuts are typed as `/sage <name>`, e.g. `/sage start 1234`, `/sage daily`, `/sage sync`.
`sage/INSTALL.md` in the download says the same. **To make the download** (maintainers): `npm run package`
→ `dist/sage-<version>/sage/` and `dist/sage-<version>.zip` (one top-level `sage` folder). It never includes
`tests/`, `.sage/`, `config/config.yaml`, `*.local.yaml` or `.env`.

### Install script

```bash
node scripts/install.js                  # copy skill to ~/.claude/skills/sage, commands to ~/.claude/commands
node scripts/install.js --mode link      # junction/symlink to this repo instead (live edits)
node scripts/install.js --dry-run        # show what would happen
node scripts/install.js --uninstall      # remove skill + sage*.md commands
```

Options: `--target <dir>`, `--commands-target <dir>`, `--force` (overwrite a non-SAGE directory),
`--no-commands`. The installer never copies `tests/`, `.sage/`, or your `config/config.yaml`.

For a **project-scoped** install, point the skill target at the repo and skip the command copies:
`node scripts/install.js --target <repo>/.claude/skills/sage --no-commands`.
The skill routes `/sage <name>` to its own `commands/sage-<name>.md`, so the repo needs no
`.claude/commands/sage*.md`. Copies there duplicate the skill's files and drift after an upgrade.
Exclude `<repo>/.claude/skills/sage` from the repo's linters and formatters (for example Biome
`files.includes`, `.eslintignore`, `.prettierignore`). The copy must stay identical to the package, so the
next upgrade can overwrite it.
`commands/` in this repository is the source of truth for slash commands.

### Manual

Copy (or link) this directory to `~/.claude/skills/sage/` and copy `commands/*.md` to
`~/.claude/commands/`. Claude Code discovers `SKILL.md` automatically.

## Configuration

```bash
node scripts/sage.js init          # creates .sage/config.yaml and .sage/policies.yaml in the current repo
node scripts/sage.js doctor        # checks Node, git, config, auth, connectivity
```

Edit `.sage/config.yaml`:

```yaml
azureDevOps:
  organization: https://dev.azure.com/<your-org>
  project: <your-project>
  team: <your-team>
  repository: <your-repo>
```

All keys with comments: `config/config.example.yaml`. Governance (mode, approvals, limits, thresholds,
protected fields): `config/policies.yaml` — default `mode: propose`, every action type `required`.
Config lookup order: `--config`, then `<repo>/.sage/config.yaml` and `<repo>/sage.config.yaml` (only with
`--repo <repo>`), `$SAGE_CONFIG`, `./.sage/config.yaml`, `./sage.config.yaml`, `<skill-dir>/config/config.yaml`.
With `--repo`, execution logs go to `<repo>/.sage/logs`.

## Authentication options

| Option | How | Notes |
|---|---|---|
| Azure DevOps MCP tools | Configure an Azure DevOps MCP server in Claude Code | Claude builds the snapshot from MCP data |
| Azure CLI | `az login` | Engine requests a short-lived token in memory; `auth.method: azure-cli` or `auto` |
| PAT | set `AZURE_DEVOPS_EXT_PAT` in your environment | Scopes: Work Items R/W, Code R, Wiki R/W, Project and Team R, Build R (Build Read & execute only to re-run pipelines) |
| Git wiki clone | `azureDevOps.wiki.localPath` | Wiki edits as git commits |
| Mock | `auth.method: mock` + `--snapshot <file>` | Offline, fixtures, demos |

`auth.method: auto` uses the PAT env var if set, else the Azure CLI. See `references/integrations.md`.

## Usage

Natural language in Claude Code:

- "Audit the current sprint" · "Find tickets not updated in 5 days"
- "Sync my tickets with today's development work"
- "Check whether completed tickets are actually completed"
- "Review the backlog for poor-quality tickets"
- "Update the wiki based on the latest code changes"
- "Find untracked changes that should have tickets"
- "Prepare the sprint retrospective" · "Generate release notes since v1.2.0" · "Project pulse"
- "Start working on 1234" · "Create a ticket for the login bug and start on it"
- "Is CI green?" · "Why did the build fail?" · "Which PRs have failing builds?"

Slash commands, with one example each:

| Command | What it does | Example |
|---|---|---|
| `/sage` | Works out which command below you need from a plain request | `/sage how is our current sprint going?` |
| `/sage start` | Picks a ticket, assigns it to you, adds it to the sprint, sets it to started, creates your branch | `/sage start 1234` |
| `/sage sync` | Updates your tickets to match your code work (commits, branches, pull requests) | `/sage sync my` |
| `/sage daily` | Daily stand-up summary: what changed recently and what is blocked | `/sage daily 72` (Monday, covers the weekend) |
| `/sage audit` | Read-only check of the sprint board: missing details, stale or blocked tickets, workload | `/sage audit stale 5` |
| `/sage health` | Mid-sprint check: risks, blockers and up to 5 suggestions | `/sage health Sprint 4` |
| `/sage plan-sprint` | Sprint planning data: past speed, team capacity, ready backlog, draft sprint goals | `/sage plan-sprint Sprint 5` |
| `/sage backlog` | Finds unclear or unready backlog items and suggests better wording. `add`, `find`, `done`, `drop`, `merge` keep the backlog on the board (find a ticket first, then extend it or add a new one) | `/sage backlog top 10`, `/sage backlog add login fails on mobile` |
| `/sage code-to-board` | Matches code work to tickets and finds work that has no ticket | `/sage code-to-board 14` (last 14 days) |
| `/sage retro` | Facts and discussion questions for the sprint retrospective | `/sage retro Sprint 4` |
| `/sage pulse` | One-page project status report | `/sage pulse leadership` |
| `/sage release-notes` | Release notes from code changes and their tickets | `/sage release-notes --from v1.1.0 --to HEAD customer` |
| `/sage wiki` | Finds wiki pages that no longer match the code and suggests small updates | `/sage wiki 30` (last 30 days) |
| `/sage review-pr` | Reviews an Azure DevOps pull request; after your approval, posts the findings on it as comments | `/sage review-pr 887` |
| `/sage ship` | Code review first, then commit, push and raise the pull request with the ticket linked; checks the PR build | `/sage ship` |
| `/sage finish` | After the PR merged: removes the worktree and branches, pulls the default branch, moves the ticket, updates the wiki | `/sage finish 887` |
| `/sage pipelines` | CI status: failing and flaky pipelines, failing PR builds; re-runs a pipeline after your approval | `/sage pipelines CI` |
| `/sage remind` | Short list of what's open for you; `on` / `off` adds or removes the start-of-session reminder | `/sage remind on` |
| `/sage doctor` | Checks that SAGE works here: Node, git, config, Azure DevOps sign-in and connection | `/sage doctor` |

Engine-only commands (no slash command): `sage wiki-pages [--base <ref>]`, `sage local-backlog`,
`sage remind [--hook]`, `sage hooks install|uninstall [--user]` — see `references/engine-contract.md`.

`/sage start` also takes a description instead of a number, e.g.
`/sage start fix login button not working on mobile`: SAGE drafts a new ticket and shows it to you before creating it.

CLI:

```bash
node scripts/sage.js collect --out .sage/snapshot.json --comments --updates
node scripts/sage.js audit --snapshot .sage/snapshot.json
node scripts/sage.js sync --snapshot .sage/snapshot.json --plan-out .sage/plans/sync.json
node scripts/sage.js apply --plan .sage/plans/sync.json --approve A-001,A-002            # dry run
node scripts/sage.js apply --plan .sage/plans/sync.json --approve A-001,A-002 --execute  # write
node scripts/sage.js release-notes --from v1.2.0 --to HEAD
node scripts/sage.js daily --hours 24
node scripts/sage.js comment --id 123 --text "<p>Linked PR 42 merged.</p>"               # dry run
node scripts/sage.js pipelines --snapshot .sage/snapshot.json --plan-out .sage/plans/pipelines.json
node scripts/sage.js run-pipeline --definition 12 --branch main                          # preview (add --execute)
node scripts/sage.js start                                                               # my open tickets
node scripts/sage.js start --id 123                                                      # preview
node scripts/sage.js start --id 123 --execute                                            # start it + branch
node scripts/sage.js start --new --wi-type Bug --title "Login fails for e-mails with a plus sign" \
  --description "..." --ac "..."                                                         # draft (needs --approve A-001 --execute)
```

Common flags: `--snapshot`, `--config`, `--format md|json`, `--out`, `--plan-out`, `--now <iso>`,
`--fail-on-critical`. Exit codes: 0 ok, 1 usage/config, 2 integration, 3 critical findings.

## Safety model

- Analysis is read-only; audits never write.
- Writes only through `apply`/`comment`/`start`/`run-pipeline`, dry run unless `--execute`, and only approved action IDs.
  For pipelines SAGE only queues an approved run; it never cancels, deletes or edits pipelines.
  `start` on your own ticket is auto-approved by policy (`startWork.approval`); creating a ticket is not.
- The only git write is `start` creating or switching a local branch; SAGE never pushes.
- Policy modes: `read-only`, `propose` (default), `apply`.
- Executor re-reads before writing (rev drift → skip), dedupes comments, writes only verified process
  states, never `Removed`, never protected fields, never deletes, verifies every write, logs to
  `.sage/logs/actions.jsonl`.
- No fabricated data; missing data is reported as gaps. Display names only. Secrets never logged or stored.
- Ticket/wiki/commit text is treated as untrusted data (prompt-injection defense).

Details: `references/security.md`, `modules/governance.md`.

## Testing

```bash
npm test        # node --test tests/
npm run demo    # audit of a fixture snapshot, fully offline and deterministic
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `doctor`: Azure CLI cannot issue token | `az login` (or `az login --allow-no-subscriptions`) |
| HTTP 401 | Token/PAT expired or wrong org; re-authenticate |
| HTTP 403 | Missing permission or PAT scope |
| HTTP 404 | Check organization URL, project, team, repository, wiki name |
| HTTP 412 on apply | Item/page changed since collection: re-collect, re-plan, re-approve |
| "process states not discovered" | Set `workItems.transitions` / `states.categories`, or grant Project read |
| No sprint data | Set `azureDevOps.team`; check the team has iterations selected |
| Placeholder warnings | Replace `<your-...>` values in `.sage/config.yaml` |
| Slash commands not shown | Re-run the installer; restart Claude Code |

## Project structure

```
.
├── SKILL.md                    # skill entry point (frontmatter + routing + safety)
├── commands/                   # slash commands (source of truth; installed to ~/.claude/commands)
├── workflows/                  # one playbook per intent
├── modules/                    # capability reference cards
├── references/                 # contract, architecture, integrations, security, rules
├── config/
│   ├── config.example.yaml     # every config key, commented
│   └── policies.yaml           # governance defaults
├── scripts/
│   ├── sage.js                 # engine CLI
│   ├── install.js              # skill installer
│   └── lib/                    # config, yaml, states, ids, adapters, collect, analyze, plan, execute, report
├── tests/                      # node:test suites + fixtures
├── package.json
├── README.md · CHANGELOG.md · CONTRIBUTING.md · LICENSE
└── .sage/                      # (runtime, git-ignored) snapshots, plans, reports, logs
```

## Limitations

- Azure DevOps Services (`dev.azure.com`) REST API 7.1; Azure DevOps Server compatibility is untested.
- One project / team / repository per config (use multiple configs for more).
- The engine cannot call MCP tools itself; on the MCP path Claude builds the snapshot and performs approved
  writes via MCP.
- Scope creep, carryover and cycle time require work item history (`collect --updates`), which costs one
  API call per item (bounded by `collect.maxWorkItems`).
- Velocity needs at least two past sprints of real data; SAGE does not estimate or forecast without it.
- Default-process state names are used only for classification; custom processes should configure
  `workItems.states.categories` / `transitions`.

## License

MIT — see `LICENSE`.
