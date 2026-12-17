#!/usr/bin/env node
'use strict';
/**
 * SAGE CLI — see references/engine-contract.md §4.
 * Exit codes: 0 ok, 1 usage/config error, 2 integration error, 3 critical findings (--fail-on-critical).
 */
const fs = require('fs');
const path = require('path');
const { loadConfig, SKILL_ROOT } = require('./lib/config');
const { createAdapter } = require('./lib/adapters');
const { collectSnapshot } = require('./lib/collect/snapshot');
const { logRange, detectDefaultBranch } = require('./lib/collect/git');
const { buildPlan, compactTs } = require('./lib/plan');
const { executePlan } = require('./lib/execute');
const { render, renderExecution } = require('./lib/report');
const { composeTextComment } = require('./lib/comments');
const { makeAction } = require('./lib/analyze/findings');
const { doctor } = require('./lib/doctor');
const { startWork, renderStart, gatherContext, ensureStates, findDuplicates } = require('./lib/start-work');
const capture = require('./lib/capture');
const { sectionFlags } = require('./lib/body-template');
const migrate = require('./lib/local-backlog-migrate');
const wikiPages = require('./lib/wiki-pages');
const localBacklog = require('./lib/local-backlog');
const lbSync = require('./lib/local-backlog-sync');
const states = require('./lib/states');
const { readLocalBacklog } = require('./lib/collect/snapshot');
const { runRemind, renderRemind } = require('./lib/remind');
const { manageHook } = require('./lib/hooks');

const ANALYZERS = {
  audit: ['audit', './lib/analyze/audit'],
  sync: ['sync', './lib/analyze/ticket-sync'],
  health: ['health', './lib/analyze/sprint-health'],
  pulse: ['pulse', './lib/analyze/pulse'],
  backlog: ['backlog', './lib/analyze/backlog'],
  'code-to-board': ['code-to-board', './lib/analyze/code-to-board'],
  wiki: ['wiki', './lib/analyze/wiki-drift'],
  retro: ['retro', './lib/analyze/retro'],
  'release-notes': ['release', './lib/analyze/release-notes'],
  daily: ['daily', './lib/analyze/daily'],
  'plan-sprint': ['planning', './lib/analyze/planning'],
  pipelines: ['pipelines', './lib/analyze/pipelines'],
};
const BOOLEAN_FLAGS = new Set(['comments', 'updates', 'no-wiki', 'no-prs', 'no-pipelines', 'execute', 'fail-on-critical', 'help', 'force',
  'new', 'take', 'no-branch', 'no-sprint', 'no-comment', 'all-sprints', 'hook', 'user', 'sync', 'migrate']);

const HELP = `SAGE — Scrum Automation & Governance Engine

Usage: node scripts/sage.js <command> [flags]

Commands:
  doctor                         Environment, config, auth and connectivity check
  init [--dir .sage]             Copy example config + policies into the target repo (no overwrite)
  collect [--out .sage/snapshot.json] [--days N] [--history N] [--comments] [--updates] [--no-wiki] [--no-prs] [--no-pipelines]
  audit | sync | health | pulse | backlog | code-to-board | wiki | retro | daily [--hours 24] | plan-sprint | pipelines
  release-notes [--from <ref>] [--to <ref>]
  apply --plan <file> [--approve A-001,A-002 | --approve all] [--execute]
  comment --id N --text "..." [--execute]
  run-pipeline --definition <id> [--branch main] [--commit <sha>] [--execute]
                                 Queue one run of an Azure Pipelines pipeline (preview unless --execute)
  start                          List your open tickets in the current sprint [--all-sprints]
  start --id N [--take] [--commit-type fix] [--scope s] [--dev name] [--execute]
                                 Start work: assign to you, move into the sprint and to "started",
                                 comment, create branch <dev>/<type>/<id>-<slug> (never pushes)
  start --new --wi-type Task --title "..." [--description ..] [--ac ..] [--parent N] [--area "Project\\Area"]
        [--approve A-001] [--execute] [--force]
                                 Create a ticket (needs --approve), then start work on it
        Other start flags: --no-branch --no-sprint --no-comment --as "<name>" (mock only) --repo <path>
        --local-id <id>          Also link the ticket to this item in the local backlog file (localBacklog.path)
  wiki-pages [--base <ref>] [--format json]
                                 Wiki pages affected by this branch's changes (needs azureDevOps.wiki.pageMap)
  wiki-template --page "/Area/Page" [--format json]
                                 Seed a NEW wiki page from azureDevOps.wiki.pageTemplate; prints the file and
                                 the .order line to add (read-only: writes nothing)
  local-backlog [--format json]  Compare the local backlog file with Azure DevOps tickets (needs localBacklog.path)
  local-backlog --sync [--local-id <id>] [--plan-out <file>] [--approve A-001|all] [--execute]
                                 Move linked tickets forward to match the file's status (in-progress, done,
                                 dropped). File → board only; never moves a ticket back
  local-backlog --migrate [--local-id <id>] [--plan-out <file>] [--approve A-001,links|all] [--execute]
                                 Make the board the only backlog: link each item to the ticket that carries
                                 its localBacklog.ticketTags, create tickets for the rest, propose drift moves.
                                 Writes "ado:" links into the file only with --execute; links to found
                                 tickets also need "links" (or all) in --approve. Safe to re-run
  item find --text "..." [--parent N] [--wi-type T]
                                 Open tickets that share words with the text (judge by meaning)
  item find --parent N [--wi-type T]
                                 All open children of N, by id (N must exist); --wi-type keeps one type
  item add --title ".." --description ".." [--ac ".."] [--tag feature | --wi-type T] [--related 1,2] [--parent N] [--force]
        [--area "Project\\Area"] New backlog ticket (type from capture.typeByTag; refuses a likely duplicate);
                                 --area overrides capture.areaPath
        [--section-<name> ".."]  A type with capture.bodyTemplates takes one flag per section in place of
                                 (or after) --description, e.g. --section-steps; the engine writes the headings
                                 (also for start --new)
  item add --extend N --title ".." [--description ..] [--related 1,2]
                                 Add the detail to an existing ticket as a comment instead
  item done --id N [--note "outcome"]      Outcome comment + completion state
  item drop --id N --reason "why"          Reason comment + Removed (approval needed)
  item merge --keep N --ids 2,3            Copy 2,3 into N (comment + related links); 2,3 → Removed
  item parent --id N --parent M            Make M the parent of N (replaces the old parent; hierarchy type check)
        item flags: [--approve A-001|all] [--execute] [--plan-out <file>] [--format json]
  remind [--hook]                Short read-only reminders: branch ticket, open tickets, merged-but-open, open PR
  hooks install|uninstall [--user]
                                 Add/remove a Claude Code SessionStart hook that runs "remind --hook"
                                 (in <repo>/.claude/settings.json, or ~/.claude/settings.json with --user)

Common analysis flags:
  --snapshot <file>   analyze an existing snapshot (otherwise collect live; falls back to git-only)
  --config <file>     config file (default: .sage/config.yaml, sage.config.yaml, <skill>/config/config.yaml)
  --format md|json    output format (default md)      --out <file>       write report to file
  --plan-out <file>   write proposed actions as a plan --now <iso>        fixed clock
  --fail-on-critical  exit 3 when critical findings exist

Nothing is written to Azure DevOps unless you run apply/comment/start/run-pipeline with --execute.
Exit codes: 0 ok, 1 usage/config error, 2 integration error, 3 critical findings.`;

class UsageError extends Error {}

function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') out.flags.help = true;
    else if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (eq > 0) out.flags[key] = a.slice(eq + 1);
      else if (BOOLEAN_FLAGS.has(key)) out.flags[key] = true;
      else {
        const v = argv[i + 1];
        if (v === undefined || v.startsWith('--')) throw new UsageError(`flag --${key} needs a value`);
        out.flags[key] = v;
        i++;
      }
    } else out._.push(a);
  }
  return out;
}

function parseNow(flags) {
  if (!flags.now) return new Date();
  const d = new Date(flags.now);
  if (Number.isNaN(d.getTime())) throw new UsageError(`--now is not a valid date: ${flags.now}`);
  return d;
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, content);
}

/** Absolute --repo path, or null. */
const repoDirOf = (flags) => (flags.repo && flags.repo !== true ? path.resolve(String(flags.repo)) : null);
/** Execution logs go to the project that --repo names (else the current directory), like its config. */
const logDirOf = (flags) => path.join(repoDirOf(flags) || '.', '.sage', 'logs');

function loadCfg(flags) {
  let loaded;
  try {
    // --repo <path> is the project to work on: its config wins over $SAGE_CONFIG and the cwd one; without a
    // config of its own, the cwd lookup applies. An explicit --config resolves from the current directory.
    loaded = loadConfig({ configPath: flags.config, repo: repoDirOf(flags) });
  } catch (e) {
    throw new UsageError(e.message);
  }
  if (loaded.validation.errors.length) throw new UsageError(`invalid configuration:\n  - ${loaded.validation.errors.join('\n  - ')}`);
  return loaded;
}

function readJson(file, what) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new UsageError(`cannot read ${what} ${file}: ${e.message}`);
  }
}

async function getSnapshot(flags, loaded, now) {
  if (flags.snapshot) return readJson(flags.snapshot, 'snapshot');
  const { config, policies, validation } = loaded;
  const opts = { days: flags.days ? Number(flags.days) : undefined, history: flags.history !== undefined ? Number(flags.history) : undefined,
    comments: Boolean(flags.comments), updates: Boolean(flags.updates), wiki: !flags['no-wiki'], prs: !flags['no-prs'],
    pipelines: !flags['no-pipelines'] };
  const { adapter, method, live, reason } = await createAdapter(config, validation);
  const snap = await collectSnapshot({ config, policies, adapter: live ? adapter : null, method, now, opts });
  if (!live) {
    const msg = `Azure DevOps not available (${reason || method}); using a git-only snapshot`;
    process.stderr.write(`WARNING: ${msg}\n`);
    snap.meta.warnings.unshift(msg);
  }
  return snap;
}

async function cmdAnalyze(command, flags) {
  const loaded = loadCfg(flags);
  const now = parseNow(flags);
  const snapshot = await getSnapshot(flags, loaded, now);
  const [module, modPath] = ANALYZERS[command];
  const analyzer = require(modPath);
  const ctx = { config: loaded.config, policies: loaded.policies, now };
  let result;
  if (command === 'release-notes') {
    let commits;
    let range = null;
    if (flags.from || flags.to) {
      range = { from: flags.from || null, to: flags.to || 'HEAD' };
      try {
        commits = logRange(loaded.config.git.repoPath || '.', range.from, range.to);
      } catch (e) {
        throw Object.assign(new Error(`git range ${range.from || ''}..${range.to}: ${e.message}`), { exitCode: 2 });
      }
    }
    result = analyzer.analyze(snapshot, ctx, { commits, range });
  } else if (command === 'daily') {
    result = analyzer.analyze(snapshot, ctx, { hours: flags.hours ? Number(flags.hours) : 24 });
  } else result = analyzer.analyze(snapshot, ctx);

  const hasActions = result.findings.some((f) => (f.proposedActions || []).length);
  const plan = hasActions || flags['plan-out'] ? buildPlan(result.findings, { module, policies: loaded.policies, snapshot, now }) : null;
  if (flags['plan-out'] && plan) {
    writeFile(flags['plan-out'], JSON.stringify(plan, null, 2));
    process.stderr.write(`Plan written to ${flags['plan-out']} (${plan.actions.length} action(s), ${plan.skipped.length} skipped)\n`);
  }
  const text = render({ module, snapshot, result, plan, format: flags.format === 'json' ? 'json' : 'md', now });
  if (flags.out) {
    writeFile(flags.out, text);
    process.stderr.write(`Report written to ${flags.out}\n`);
  } else process.stdout.write(text + '\n');
  if (flags['fail-on-critical'] && result.findings.some((f) => f.severity === 'critical')) return 3;
  return 0;
}

async function cmdCollect(flags) {
  const loaded = loadCfg(flags);
  const now = parseNow(flags);
  const snap = await getSnapshot({ ...flags, snapshot: undefined }, loaded, now);
  const out = flags.out || path.join('.sage', 'snapshot.json');
  writeFile(out, JSON.stringify(snap, null, 2));
  process.stdout.write(`Snapshot written to ${out}: ${snap.workItems.length} work item(s), ${(snap.git.commits || []).length} commit(s), ` +
    `${snap.pullRequests.length} PR(s), ${((snap.pipelines || {}).runs || []).length} pipeline run(s), ${(snap.wiki.pages || []).length} doc page(s); source ${snap.meta.source}; ${snap.meta.warnings.length} warning(s)\n`);
  for (const w of snap.meta.warnings) process.stdout.write(`  - ${w}\n`);
  return 0;
}

function cmdInit(flags) {
  const dir = path.resolve(flags.dir || '.sage');
  fs.mkdirSync(dir, { recursive: true });
  const pairs = [[path.join(SKILL_ROOT, 'config', 'config.example.yaml'), path.join(dir, 'config.yaml')], [path.join(SKILL_ROOT, 'config', 'policies.yaml'), path.join(dir, 'policies.yaml')]];
  for (const [src, dst] of pairs) {
    if (!fs.existsSync(src)) process.stdout.write(`SKIP  ${path.basename(src)} not found in the skill (${src})\n`);
    else if (fs.existsSync(dst)) process.stdout.write(`KEEP  ${dst} already exists (not overwritten)\n`);
    else {
      fs.copyFileSync(src, dst);
      process.stdout.write(`CREATE ${dst}\n`);
    }
  }
  process.stdout.write(`Edit ${path.join(dir, 'config.yaml')} (organization, project, team, repository), then run: node "${path.join(__dirname, 'sage.js')}" doctor\n`);
  return 0;
}

async function adapterForWrites(loaded, flags) {
  const snapshot = flags.snapshot ? readJson(flags.snapshot, 'snapshot') : undefined;
  const { adapter, method, reason } = await createAdapter(loaded.config, loaded.validation, { snapshot });
  if (!adapter) throw Object.assign(new Error(`cannot execute: Azure DevOps not available (${reason || method})`), { exitCode: 2 });
  return { adapter, snapshot };
}

async function cmdApply(flags) {
  if (!flags.plan) throw new UsageError('apply requires --plan <file>');
  const loaded = loadCfg(flags);
  const now = parseNow(flags);
  const plan = readJson(flags.plan, 'plan');
  const approve = flags.approve === 'all' ? 'all' : flags.approve ? String(flags.approve).split(',').map((s) => s.trim()).filter(Boolean) : [];
  let adapter = null;
  let snapshot = flags.snapshot ? readJson(flags.snapshot, 'snapshot') : {};
  if (flags.execute) ({ adapter, snapshot = {} } = await adapterForWrites(loaded, flags));
  // The plan module comes from the plan file, which anyone can edit: a policy exception (e.g. backlog-drop →
  // Removed) never applies here. Those moves run only through the command that builds the plan.
  const prot = loaded.policies.protected || {};
  const policies = { ...loaded.policies, protected: { ...prot, allowTransitionTo: {} } };
  const exception = (prot.allowTransitionTo || {})[plan.module];
  const exec = await executePlan(plan, { adapter, policies, approve, execute: Boolean(flags.execute), snapshot, config: loaded.config,
    logDir: logDirOf(flags), now });
  if (exception && exception.length) {
    process.stdout.write(`Note: apply ignores the protected.allowTransitionTo exception for ${plan.module} (${exception.join(', ')}). ` +
      `For those moves run the command that builds the plan (e.g. sage item drop|merge, sage local-backlog --migrate).\n`);
  }
  process.stdout.write(renderExecution(exec));
  return exec.results.some((r) => r.status === 'failed') ? 2 : 0;
}

async function cmdComment(flags) {
  const id = parseInt(flags.id, 10);
  if (!Number.isInteger(id) || id <= 0) throw new UsageError('comment requires --id <work item id>');
  if (!flags.text || !String(flags.text).trim()) throw new UsageError('comment requires --text "..."');
  const loaded = loadCfg(flags);
  const now = parseNow(flags);
  const { html, ref } = composeTextComment(id, flags.text, loaded.policies.limits.maxCommentLength);
  const action = { ...makeAction({ type: 'add_comment', workItemId: id, payload: { html }, evidence: ['requested via sage comment'], confidence: 1,
    reason: 'one-off comment requested by user', idempotencyKey: `add_comment:${id}:${ref}` }), id: 'A-001', findingId: null, approval: 'required' };
  const plan = { planId: `comment-${id}-${ref}`, createdAt: now.toISOString(), module: 'comment', mode: loaded.policies.mode, actions: [action], skipped: [], context: {} };
  let adapter = null;
  let snapshot = {};
  if (flags.execute) ({ adapter, snapshot = {} } = await adapterForWrites(loaded, flags));
  else process.stdout.write(`Comment preview for #${id}:\n${html}\n\n`);
  const exec = await executePlan(plan, { adapter, policies: loaded.policies, approve: 'all', execute: Boolean(flags.execute), snapshot, config: loaded.config, logDir: logDirOf(flags), now });
  process.stdout.write(renderExecution(exec));
  return exec.results.some((r) => r.status === 'failed') ? 2 : 0;
}

/** One-off pipeline run, modelled on cmdComment: a one-action plan through the executor (preview unless --execute). */
async function cmdRunPipeline(flags) {
  const raw = String(flags.definition === undefined ? '' : flags.definition).trim();
  const definitionId = /^\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
  if (!Number.isInteger(definitionId) || definitionId <= 0) throw new UsageError('run-pipeline requires --definition <pipeline definition id>');
  const loaded = loadCfg(flags);
  const now = parseNow(flags);
  const branch = String(flags.branch || detectDefaultBranch(repoPathOf(flags, loaded.config), loaded.config.git.defaultBranch) || 'main').trim();
  if (/^refs\//.test(branch) && !/^refs\/heads\/\S+$/.test(branch)) throw new UsageError('--branch must be a branch name (e.g. main) or refs/heads/<name>');
  const sourceBranch = branch.startsWith('refs/heads/') ? branch : `refs/heads/${branch}`;
  const commit = flags.commit ? String(flags.commit).trim() : null;
  if (commit && !/^[0-9a-f]{7,40}$/i.test(commit)) throw new UsageError('--commit must be a commit SHA (7-40 hex characters)');
  const payload = { definitionId, definitionName: null, sourceBranch, sourceVersion: commit };
  const action = { ...makeAction({ type: 'queue_pipeline_run', payload, evidence: ['requested via sage run-pipeline'], confidence: 1,
    reason: 'one-off pipeline run requested by user', idempotencyKey: `queue_pipeline_run:${definitionId}:${sourceBranch}:${commit || 'head'}` }), id: 'A-001', findingId: null, approval: 'required' };
  const plan = { planId: `run-pipeline-${definitionId}-${compactTs(now)}`, createdAt: now.toISOString(), module: 'run-pipeline', mode: loaded.policies.mode, actions: [action], skipped: [], context: {} };
  let adapter = null;
  let snapshot = {};
  if (flags.execute) ({ adapter, snapshot = {} } = await adapterForWrites(loaded, flags));
  else process.stdout.write(`Pipeline run preview: definition ${definitionId} on ${sourceBranch}${commit ? ` at ${commit}` : ' (latest commit)'}\n\n`);
  const exec = await executePlan(plan, { adapter, policies: loaded.policies, approve: 'all', execute: Boolean(flags.execute), snapshot, config: loaded.config, logDir: logDirOf(flags), now });
  process.stdout.write(renderExecution(exec));
  return exec.results.some((r) => r.status === 'failed') ? 2 : 0;
}

async function cmdStart(flags) {
  const loaded = loadCfg(flags);
  const now = parseNow(flags);
  const id = flags.id !== undefined ? parseInt(flags.id, 10) : null;
  if (flags.id !== undefined && (!Number.isInteger(id) || id <= 0)) throw new UsageError('--id must be a work item number');
  if (flags.new && id) throw new UsageError('use either --id (existing ticket) or --new (create one), not both');
  let draft = null;
  if (flags.new) {
    if (!flags['wi-type']) throw new UsageError('start --new needs --wi-type (e.g. Task, Bug, "Product Backlog Item")');
    if (!flags.title) throw new UsageError('start --new needs --title "..."');
    const parentId = flags.parent !== undefined ? parseInt(flags.parent, 10) : null;
    if (flags.parent !== undefined && (!Number.isInteger(parentId) || parentId <= 0)) throw new UsageError('--parent must be a work item number');
    draft = { type: flags['wi-type'], title: flags.title, description: flags.description || '', acceptanceCriteria: flags.ac || '', parentId,
      areaPath: areaFlag(flags), sections: sectionFlags(flags) };
  }
  const snapshot = flags.snapshot ? readJson(flags.snapshot, 'snapshot') : {};
  const { adapter, method, reason } = await createAdapter(loaded.config, loaded.validation, { snapshot });
  if (!adapter) throw Object.assign(new Error(`start needs Azure DevOps (${reason || method})`), { exitCode: 2 });
  const approve = flags.approve === 'all' ? 'all' : flags.approve ? String(flags.approve).split(',').map((s) => s.trim()).filter(Boolean) : [];
  const report = await startWork({
    adapter, config: loaded.config, policies: loaded.policies, snapshot, id, draft,
    opts: {
      execute: Boolean(flags.execute), approve, now, take: Boolean(flags.take), as: flags.as, dev: flags.dev,
      commitType: flags['commit-type'], scope: flags.scope, noBranch: Boolean(flags['no-branch']), noSprint: Boolean(flags['no-sprint']),
      noComment: Boolean(flags['no-comment']), allSprints: Boolean(flags['all-sprints']), force: Boolean(flags.force),
      repoPath: flags.repo, logDir: logDirOf(flags), localId: flags['local-id'],
    },
  });
  const text = flags.format === 'json' ? JSON.stringify(report, null, 2) + '\n' : renderStart(report);
  if (flags.out) writeFile(flags.out, text);
  else process.stdout.write(text);
  if (report.refused) return 1;
  const failed = (report.execution && report.execution.results.some((r) => r.status === 'failed')) || (report.git && report.git.status === 'failed');
  return failed ? 2 : 0;
}

const repoPathOf = (flags, config) => flags.repo || (config.git && config.git.repoPath) || '.';

function emit(flags, text) {
  if (flags.out) writeFile(flags.out, text);
  else process.stdout.write(text);
}

function cmdWikiPages(flags) {
  const { config } = loadCfg(flags);
  const wiki = config.azureDevOps.wiki || {};
  if (!wiki.pageMap) throw new UsageError('wiki-pages needs azureDevOps.wiki.pageMap in the config (a JSON file: {"<path prefix>": ["/Wiki/Page"]})');
  const repoPath = repoPathOf(flags, config);
  let result;
  let changed;
  try {
    const map = wikiPages.loadPageMap(path.resolve(repoPath, wiki.pageMap));
    changed = wikiPages.changedFiles(repoPath, flags.base || null);
    result = wikiPages.mapFiles(changed.files, map, wiki.ignore || []);
  } catch (e) {
    throw new UsageError(e.message);
  }
  const found = wikiPages.cloneFound(wiki.localPath, repoPath);
  const fileOf = (page) => {
    if (!wiki.localPath) return { file: null, exists: null };
    const file = wikiPages.pageToFile(page, wiki.localPath);
    return { file: file.replace(/\\/g, '/'), exists: found ? fs.existsSync(path.resolve(repoPath, file)) : null };
  };
  const text = flags.format === 'json'
    ? JSON.stringify({ base: changed.base, mergeBase: changed.mergeBase,
      ...(wiki.localPath ? { wikiClone: { path: wiki.localPath, found } } : {}), ...result,
      pages: result.pages.map((p) => ({ ...p, ...fileOf(p.page) })) }, null, 2) + '\n'
    : wikiPages.renderPages(result, { base: changed.base, localPath: wiki.localPath, repoPath });
  emit(flags, text);
  return 0;
}

function cmdWikiTemplate(flags) {
  const { config } = loadCfg(flags);
  const wiki = config.azureDevOps.wiki || {};
  if (!flags.page || flags.page === true) throw new UsageError('wiki-template needs --page "/Area/Page name"');
  if (!wiki.pageTemplate) throw new UsageError('wiki-template needs azureDevOps.wiki.pageTemplate in the config (markdown; {title} and {page} are filled in)');
  const repoPath = repoPathOf(flags, config);
  let plan;
  try {
    plan = wikiPages.newPagePlan(flags.page, { template: wiki.pageTemplate, localPath: wiki.localPath, repoPath });
  } catch (e) {
    throw new UsageError(e.message);
  }
  emit(flags, flags.format === 'json' ? JSON.stringify(plan, null, 2) + '\n' : wikiPages.renderNewPage(plan));
  return 0;
}

async function cmdLocalBacklog(flags) {
  const loaded = loadCfg(flags);
  const { config } = loaded;
  const lb = config.localBacklog || {};
  if (!lb.path) throw new UsageError('local-backlog needs localBacklog.path in the config');
  if (flags.migrate) {
    if (flags.sync) throw new UsageError('use either --migrate or --sync, not both');
    return migrateLocalBacklog(flags, loaded);
  }
  let local;
  try {
    local = readLocalBacklog(repoPathOf(flags, config), config);
  } catch (e) {
    throw new UsageError(`local backlog: ${e.message}`);
  }
  const linkedIds = [...new Set(local.items.filter((i) => i.adoId).map((i) => i.adoId))];
  const snapshot = flags.snapshot ? readJson(flags.snapshot, 'snapshot') : {};
  const { adapter, reason, method } = await createAdapter(config, loaded.validation, { snapshot });
  const workItems = new Map();
  let ctx = null;
  let isDone = () => false;
  if (adapter) {
    ctx = await gatherContext({ adapter, snapshot });
    if (linkedIds.length) for (const w of await adapter.getWorkItems(linkedIds)) workItems.set(w.id, w);
    for (const t of new Set([...workItems.values()].map((w) => w.type))) await ensureStates(ctx, t);
    isDone = (wi) => states.isDone(wi, ctx.snap, config);
  } else {
    process.stderr.write(`Azure DevOps not available (${reason || method}); comparing the file only\n`);
  }
  const live = Boolean(ctx);
  const result = localBacklog.compare(local.items, workItems, isDone, lb);
  if (!flags.sync) {
    emit(flags, flags.format === 'json' ? JSON.stringify({ path: lb.path, live, ...result }, null, 2) + '\n' : localBacklog.render(result, { path: lb.path, live }));
    return 0;
  }
  if (!ctx) throw Object.assign(new Error(`local-backlog --sync needs Azure DevOps (${reason || method})`), { exitCode: 2 });
  return syncLocalBacklog({ flags, loaded, lb, local, workItems, ctx, adapter, result });
}

/** local-backlog --sync: plan update_state actions file → board, then dry-run or execute them like `apply`. */
async function syncLocalBacklog({ flags, loaded, lb, local, workItems, ctx, adapter, result }) {
  const { config, policies } = loaded;
  const onlyId = flags['local-id'] || null;
  if (onlyId && !local.items.some((i) => i.id === onlyId)) throw new UsageError(`local backlog item "${onlyId}" not found in ${lb.path}`);
  const now = parseNow(flags);
  const targetFor = (event, wi) => {
    if (event === 'done') return states.completionTarget(wi.type, ctx.snap, config);
    return states.targetState(event === 'started' ? 'workStarted' : 'workRemoved', wi.type, ctx.snap, config);
  };
  const sync = lbSync.syncFindings(local.items, workItems, { categoryOf: (wi) => states.categoryOf(wi.state, wi.type, ctx.snap, config), targetFor, cfg: lb, onlyId });
  const plan = buildPlan(sync.findings, { module: 'local-backlog', policies, snapshot: ctx.snap, now });
  if (flags['plan-out']) writeFile(flags['plan-out'], JSON.stringify(plan, null, 2));
  const approve = flags.approve === 'all' ? 'all' : flags.approve ? String(flags.approve).split(',').map((s) => s.trim()).filter(Boolean) : [];
  const exec = await executePlan(plan, { adapter: flags.execute ? adapter : null, policies, approve, execute: Boolean(flags.execute), snapshot: ctx.snap, config,
    logDir: logDirOf(flags), now });
  if (flags.format === 'json') emit(flags, JSON.stringify({ path: lb.path, live: true, ...result, sync: { blocked: sync.blocked, unchanged: sync.unchanged }, plan, execution: exec }, null, 2) + '\n');
  else {
    const listing = onlyId ? '' : localBacklog.render(result, { path: lb.path, live: true });
    emit(flags, listing + lbSync.renderSync(sync, plan, lb.path) + '\n' + renderExecution(exec));
  }
  return exec.results.some((r) => r.status === 'failed') ? 2 : 0;
}

const approveList = (flags) => (flags.approve === 'all' ? 'all' : flags.approve ? String(flags.approve).split(',').map((s) => s.trim()).filter(Boolean) : []);
function idFlag(flags, name, required = true) {
  if (flags[name] === undefined) {
    if (required) throw new UsageError(`--${name} <work item id> is required`);
    return null;
  }
  const id = parseInt(flags[name], 10);
  if (!Number.isInteger(id) || id <= 0 || String(id) !== String(flags[name]).trim().replace(/^#/, '')) throw new UsageError(`--${name} must be a work item number`);
  return id;
}
function idList(flags, name) {
  if (flags[name] === undefined) return [];
  const ids = String(flags[name]).split(',').map((s) => s.trim().replace(/^#/, '')).filter(Boolean).map(Number);
  if (ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new UsageError(`--${name} must be a comma-separated list of work item numbers`);
  return [...new Set(ids)];
}
/** `--area "Project\Area"` for a new ticket; null when not given. */
function areaFlag(flags) {
  if (flags.area === undefined) return null;
  const area = typeof flags.area === 'string' ? flags.area.trim() : '';
  if (!area) throw new UsageError('--area needs an area path, e.g. --area "MyProject\\Platform"');
  return area;
}

/** `item find|add|done|drop|merge|parent`: the backlog lives on the board. */
async function cmdItem(flags, sub) {
  if (!['find', 'add', 'done', 'drop', 'merge', 'parent'].includes(sub)) throw new UsageError('usage: item find|add|done|drop|merge|parent [flags] (see --help)');
  if (sub === 'parent') {
    idFlag(flags, 'id');
    idFlag(flags, 'parent');
  }
  const loaded = loadCfg(flags);
  const { config, policies } = loaded;
  const now = parseNow(flags);
  const snapshot = flags.snapshot ? readJson(flags.snapshot, 'snapshot') : {};
  const { adapter, method, reason } = await createAdapter(config, loaded.validation, { snapshot });
  if (!adapter) throw Object.assign(new Error(`item needs Azure DevOps (${reason || method})`), { exitCode: 2 });
  const ctx = await gatherContext({ adapter, snapshot });
  const opts = { config, policies, snap: ctx.snap, now };
  const report = { command: sub, warnings: [] };
  const fetch = async (ids) => {
    const got = await adapter.getWorkItems(ids);
    const missing = ids.filter((i) => !got.some((w) => w.id === i));
    if (missing.length) throw new UsageError(`work item(s) not found: ${missing.map((i) => `#${i}`).join(', ')}`);
    for (const t of new Set(got.map((w) => w.type))) await ensureStates(ctx, t);
    return ids.map((i) => got.find((w) => w.id === i));
  };
  const short = (w) => ({ id: w.id, type: w.type, title: w.title, state: w.state });
  const openItems = async () => {
    const all = await capture.listProjectItems(adapter);
    if (all.capped) report.warnings.push(capture.capWarning());
    for (const t of new Set(all.map((w) => w.type))) await ensureStates(ctx, t);
    return all.filter((w) => states.isOpen(w, ctx.snap, config));
  };
  let built;
  if (sub === 'find') {
    const parentId = idFlag(flags, 'parent', false);
    const hasText = Boolean(flags.text) && flags.text !== true;
    if (!hasText && !parentId) throw new UsageError('item find needs --text "what the work is" or --parent <id>');
    const wiType = flags['wi-type'] && flags['wi-type'] !== true ? String(flags['wi-type']) : null;
    if (parentId) {
      // A typo or a deleted id must not read as "no children" (start-work would then add a duplicate story).
      const [parent] = await fetch([parentId]);
      report.parentId = parentId;
      if (!states.isOpen(parent, ctx.snap, config)) report.warnings.push(`#${parentId} ${parent.type} is ${parent.state}: do not add work under it`);
    }
    let open = await openItems();
    if (parentId) open = open.filter((w) => w.parentId === parentId);
    if (wiType) {
      report.wiType = wiType;
      open = open.filter((w) => String(w.type).toLowerCase() === wiType.toLowerCase());
    }
    if (hasText) {
      report.text = flags.text;
      report.candidates = capture.findCandidates(flags.text, open, { isOpen: () => true, cfg: config.capture });
    } else {
      report.candidates = open.sort((x, y) => x.id - y.id).map((w) => ({ id: w.id, type: w.type, state: w.state, title: w.title, similarity: null, url: w.url || null }));
    }
  } else if (sub === 'add') {
    if (!flags.title) throw new UsageError('item add needs --title "..."');
    const extendId = idFlag(flags, 'extend', false);
    const related = idList(flags, 'related');
    const draft = { tag: flags.tag || null, title: flags.title, description: flags.description || '', wiType: flags['wi-type'] || null, related, acceptanceCriteria: flags.ac || '',
      parentId: idFlag(flags, 'parent', false), extendId, areaPath: areaFlag(flags), sections: sectionFlags(flags) };
    if (extendId && Object.keys(draft.sections).length) {
      throw new UsageError(`--section-* flags do not work with --extend (an extend only adds a comment). Put the text in --description.`);
    }
    if (extendId && draft.parentId) {
      throw new UsageError(`--parent does not work with --extend (an extend only adds a comment). To move #${extendId}, run: sage item parent --id ${extendId} --parent ${draft.parentId}`);
    }
    if (extendId && draft.acceptanceCriteria) {
      throw new UsageError(`--ac does not work with --extend (an extend only adds a comment). Put the criteria in --description, or edit them on #${extendId} on the board.`);
    }
    if (extendId) {
      const [ext] = await fetch([extendId]);
      draft.extendItem = ext;
      report.items = [short(ext)];
    }
    if (draft.parentId && !extendId) [draft.parentItem] = await fetch([draft.parentId]);
    if (related.length) await fetch(related);
    try {
      built = capture.buildAddPlan(draft, opts);
    } catch (e) {
      throw new UsageError(e.message);
    }
    if (!extendId && !built.refused) {
      const open = await openItems();
      report.candidates = capture.findCandidates([draft.title, draft.description, ...Object.values(draft.sections)].join(' '), open, { isOpen: () => true, cfg: { ...config.capture, findLimit: 5 } });
      const dups = findDuplicates(draft.title, open, policies);
      if (dups.length && !flags.force) report.refused = `this looks like an existing ticket (#${dups[0].id} "${dups[0].title}"). Extend it with --extend ${dups[0].id}, or pass --force to create anyway.`;
    }
  } else if (sub === 'done' || sub === 'drop') {
    const [wi] = await fetch([idFlag(flags, 'id')]);
    report.items = [short(wi)];
    try {
      built = sub === 'done' ? capture.buildDonePlan(wi, flags.note, opts) : capture.buildDropPlan(wi, flags.reason, opts);
    } catch (e) {
      throw new UsageError(e.message);
    }
  } else if (sub === 'parent') {
    const id = idFlag(flags, 'id');
    const parentId = idFlag(flags, 'parent');
    if (id === parentId) throw new UsageError(`#${id} cannot be its own parent`);
    const [wi, parent] = await fetch([id, parentId]);
    report.items = [short(wi), short(parent)];
    const old = wi.parentId && wi.parentId !== parentId ? (await adapter.getWorkItems([wi.parentId]))[0] : null;
    if (old) report.items.push({ ...short(old), title: `${old.title} (old parent)` });
    // The ids above the new parent, for the loop check. A walk that stops early (an ancestor that cannot be
    // read, or more than 20 levels) is reported as incomplete, never as "no loop".
    const parentChain = [];
    let chainIncomplete = false;
    for (let up = parent.parentId; up && !parentChain.includes(up); ) {
      if (parentChain.length >= 20) {
        chainIncomplete = true;
        break;
      }
      parentChain.push(up);
      if (up === id) break;
      const [next] = await adapter.getWorkItems([up]);
      if (!next) {
        chainIncomplete = true;
        break;
      }
      up = next.parentId;
    }
    built = capture.buildParentPlan(wi, parent, { ...opts, parentChain, chainIncomplete });
  } else {
    const keepId = idFlag(flags, 'keep');
    const folded = idList(flags, 'ids');
    const [keep, ...rest] = await fetch([keepId, ...folded.filter((i) => i !== keepId)]);
    report.items = [short(keep), ...rest.map(short)];
    try {
      built = capture.buildMergePlan(keep, folded.includes(keepId) ? [keep, ...rest] : rest, opts);
    } catch (e) {
      throw new UsageError(e.message);
    }
  }
  if (built && built.refused) report.refused = built.refused;
  if (built) report.warnings.push(...(built.warnings || []));
  if (built && built.plan && !report.refused) {
    report.plan = built.plan;
    if (flags['plan-out']) writeFile(flags['plan-out'], JSON.stringify(built.plan, null, 2));
    report.execution = await executePlan(built.plan, { adapter: flags.execute ? adapter : null, policies, approve: approveList(flags), execute: Boolean(flags.execute),
      snapshot: ctx.snap, config, logDir: logDirOf(flags), now });
  }
  emit(flags, flags.format === 'json' ? JSON.stringify(report, null, 2) + '\n' : capture.renderItem(report));
  if (report.refused) return 1;
  return report.execution && report.execution.results.some((r) => r.status === 'failed') ? 2 : 0;
}

/** local-backlog --migrate: link file items to their tickets, create the missing ones, propose drift moves. */
async function migrateLocalBacklog(flags, loaded) {
  const { config, policies } = loaded;
  const lb = config.localBacklog || {};
  const now = parseNow(flags);
  const file = path.resolve(repoPathOf(flags, config), lb.path);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new UsageError(`local backlog: ${e.message}`);
  }
  const snapshot = flags.snapshot ? readJson(flags.snapshot, 'snapshot') : {};
  const { adapter, method, reason } = await createAdapter(config, loaded.validation, { snapshot });
  if (!adapter) throw Object.assign(new Error(`local-backlog --migrate needs Azure DevOps (${reason || method})`), { exitCode: 2 });
  const ctx = await gatherContext({ adapter, snapshot });
  const all = await capture.listProjectItems(adapter);
  if (all.capped) process.stderr.write(`WARNING: ${capture.capWarning()}; an item whose ticket was missed gets a second ticket — check the creates\n`);
  const types = new Set([...all.map((w) => w.type), ...Object.values((config.capture || {}).typeByTag || {}), (config.capture || {}).defaultType].filter(Boolean));
  for (const t of types) await ensureStates(ctx, t);
  const onlyId = flags['local-id'] || null;
  const m = migrate.planMigration(text, all, { config, policies, snap: ctx.snap, now, onlyId });
  if (onlyId && !m.items) throw new UsageError(`local backlog item "${onlyId}" not found in ${lb.path}`);
  if (flags['plan-out']) writeFile(flags['plan-out'], JSON.stringify(m.plan, null, 2));
  const execution = await executePlan(m.plan, { adapter: flags.execute ? adapter : null, policies, approve: approveList(flags), execute: Boolean(flags.execute),
    snapshot: ctx.snap, config, logDir: logDirOf(flags), now });
  // Links to tickets found by tag are a file write without an action id: they need `--approve all` or `--approve links`.
  const approved = approveList(flags);
  const linksApproved = approved === 'all' || approved.includes('links');
  const toLink = linksApproved ? m.matched.map((x) => ({ id: x.id, line: x.line, adoId: x.adoId })) : [];
  for (const r of execution.results) {
    const a = m.plan.actions.find((x) => x.id === r.id);
    const item = a && m.createFor.get(a.idempotencyKey);
    if (item && r.createdId) toLink.push({ id: item.id, line: item.line, adoId: r.createdId });
  }
  let links;
  if (!flags.execute) links = { status: 'dry-run', count: m.matched.length + m.plan.actions.filter((a) => a.type === 'create_work_item').length };
  else {
    const w = migrate.writeLinks(fs.readFileSync(file, 'utf8'), toLink, lb);
    if (w.written.length) fs.writeFileSync(file, w.text);
    links = { status: 'written', written: w.written, failed: w.failed, held: linksApproved ? 0 : m.matched.length };
  }
  const { createFor, ...rest } = m;
  emit(flags, flags.format === 'json' ? JSON.stringify({ path: lb.path, ...rest, execution, links }, null, 2) + '\n'
    : migrate.renderMigration(m, { path: lb.path, execution, links }) + '\n' + renderExecution(execution));
  return execution.results.some((r) => r.status === 'failed') || (links.failed || []).length ? 2 : 0;
}

async function cmdRemind(flags) {
  const hook = Boolean(flags.hook);
  let loaded;
  try {
    loaded = loadCfg(flags);
  } catch (e) {
    if (!hook) throw e;
    process.stdout.write(`[SAGE] reminders skipped: ${e.message.split('\n')[0]}\n`);
    return 0;
  }
  const { config, validation } = loaded;
  const snapshot = flags.snapshot ? readJson(flags.snapshot, 'snapshot') : {};
  let adapter = null;
  try {
    ({ adapter } = await createAdapter(config, validation, { snapshot }));
  } catch (e) {
    if (!hook) throw e;
  }
  const report = await runRemind({ adapter, config, snapshot, repoPath: repoPathOf(flags, config), as: flags.as }, { hook, timeoutMs: hook ? 8000 : 60000 });
  emit(flags, flags.format === 'json' ? JSON.stringify(report, null, 2) + '\n' : renderRemind(report, { hook }));
  return 0;
}

function cmdHooks(flags, op) {
  if (!['install', 'uninstall'].includes(op)) throw new UsageError('usage: hooks install|uninstall [--user] [--repo <path>]');
  const r = manageHook(op, { sageJs: __filename, user: Boolean(flags.user), repoPath: flags.repo || '.' });
  const what = { installed: 'Added the SAGE reminder hook to', updated: 'Updated the SAGE reminder hook in', removed: 'Removed the SAGE reminder hook from',
    'already installed': 'The SAGE reminder hook is already in', 'not installed': 'No SAGE reminder hook found in' }[r.action];
  process.stdout.write(`${what} ${r.file}\n`);
  if (op === 'install') process.stdout.write(`It runs at the start of each Claude Code session: ${r.command}\n`);
  return 0;
}

async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`Error: ${e.message}\n\n${HELP}\n`);
    return 1;
  }
  const [command] = args._;
  const flags = args.flags;
  if (!command || flags.help || command === 'help') {
    process.stdout.write(HELP + '\n');
    return command || flags.help ? 0 : 1;
  }
  try {
    if (command === 'doctor') return await doctor({ configPath: flags.config });
    if (command === 'init') return cmdInit(flags);
    if (command === 'collect') return await cmdCollect(flags);
    if (command === 'apply') return await cmdApply(flags);
    if (command === 'comment') return await cmdComment(flags);
    if (command === 'run-pipeline') return await cmdRunPipeline(flags);
    if (command === 'start') return await cmdStart(flags);
    if (command === 'wiki-pages') return cmdWikiPages(flags);
    if (command === 'wiki-template') return cmdWikiTemplate(flags);
    if (command === 'local-backlog') return await cmdLocalBacklog(flags);
    if (command === 'item') return await cmdItem(flags, args._[1]);
    if (command === 'remind') return await cmdRemind(flags);
    if (command === 'hooks') return cmdHooks(flags, args._[1]);
    if (ANALYZERS[command]) return await cmdAnalyze(command, flags);
    process.stderr.write(`Unknown command: ${command}\n\n${HELP}\n`);
    return 1;
  } catch (e) {
    process.stderr.write(`Error: ${e.message}\n`);
    if (e instanceof UsageError) return 1;
    return e.exitCode || (e.name === 'AdoError' ? 2 : 1);
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

module.exports = { main, parseArgs };
