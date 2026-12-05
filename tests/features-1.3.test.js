'use strict';
/** v1.3 optional features: wiki page map, local backlog, work notes, Definition of Done / AC format, remind, hooks. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const H = require('./mocks/helpers');
const WP = require('../scripts/lib/wiki-pages');
const LB = require('../scripts/lib/local-backlog');
const { collectNotes, notesFor, outcomeOf } = require('../scripts/lib/collect/notes');
const Q = require('../scripts/lib/quality');
const { validate } = require('../scripts/lib/config');
const backlog = require('../scripts/lib/analyze/backlog');
const sync = require('../scripts/lib/analyze/ticket-sync');
const SW = require('../scripts/lib/start-work');
const { remind, runRemind, renderRemind } = require('../scripts/lib/remind');
const hooks = require('../scripts/lib/hooks');
const { MockAdapter } = require('../scripts/lib/adapters/mock');
const { deepMerge } = require('../scripts/lib/util');

const SAGE = path.join(H.ROOT, 'scripts', 'sage.js');
const sage = (args, cwd) => spawnSync(process.execPath, [SAGE, ...args], { cwd, encoding: 'utf8', env: { ...process.env, SAGE_CONFIG: '' } });

let hasGit = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  hasGit = false;
}
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 'Dev A', GIT_AUTHOR_EMAIL: 'dev-a@example.invalid', GIT_COMMITTER_NAME: 'Dev A', GIT_COMMITTER_EMAIL: 'dev-a@example.invalid' };
function tempRepo() {
  const dir = H.tmpDir('sage-13-');
  const git = (...args) => execFileSync('git', args, { cwd: dir, env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q', '-b', 'main');
  git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Demo\n');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'chore: initial commit');
  return { dir, git };
}
const cfgWith = (extra) => deepMerge(H.ctx().config, extra);

// ---------------------------------------------------------------- wiki page map

const MAP = { _comment: 'ignored', 'src/api/': ['/Backend/API'], 'src/api/auth/': ['/Backend/Auth Flow', '/Security'], 'web/': ['/Frontend'] };

test('wiki-pages: normalizePageMap drops _keys and rejects bad values', () => {
  const m = WP.normalizePageMap(MAP);
  assert.deepEqual(Object.keys(m).sort(), ['src/api/', 'src/api/auth/', 'web/']);
  assert.deepEqual(WP.normalizePageMap({ 'src/': '/One' }), { 'src/': ['/One'] });
  assert.throws(() => WP.normalizePageMap({ 'src/': [] }));
  assert.throws(() => WP.normalizePageMap({ 'src/': [42] }));
  assert.throws(() => WP.normalizePageMap(['x']));
});

test('wiki-pages: longest prefix wins, ignore and unmapped are reported', () => {
  const r = WP.mapFiles(['src/api/auth/login.js', 'src/api/users.js', 'web\\app.tsx', 'docs/x.md', 'src/api/users.test.js'], WP.normalizePageMap(MAP), ['\\.test\\.js$']);
  const byPage = Object.fromEntries(r.pages.map((p) => [p.page, p.files]));
  assert.deepEqual(byPage['/Backend/Auth Flow'], ['src/api/auth/login.js']);
  assert.deepEqual(byPage['/Security'], ['src/api/auth/login.js']);
  assert.deepEqual(byPage['/Backend/API'], ['src/api/users.js']);
  assert.deepEqual(byPage['/Frontend'], ['web/app.tsx']);
  assert.deepEqual(r.unmapped, ['docs/x.md']);
  assert.deepEqual(r.ignored, ['src/api/users.test.js']);
  const text = WP.renderPages(r, { base: 'main', localPath: '.wiki' });
  assert.match(text, /\/Backend\/Auth Flow {4}\(\.wiki\/Backend\/Auth-Flow\.md\)/);
  assert.match(text, /UNMAPPED/);
});

test('wiki-pages: pageToFile maps spaces to dashes', () => {
  assert.equal(WP.pageToFile('/Area/My Page', 'clone').replace(/\\/g, '/'), 'clone/Area/My-Page.md');
  assert.throws(() => WP.pageToFile('/', 'clone'));
});

test('wiki-pages: changedFiles = committed since merge-base + untracked', { skip: !hasGit }, () => {
  const { dir, git } = tempRepo();
  git('checkout', '-q', '-b', 'dev-a/feat/101-reset');
  fs.mkdirSync(path.join(dir, 'src', 'api'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'api', 'users.js'), 'x\n');
  git('add', '.');
  git('commit', '-q', '-m', 'feat: users');
  fs.writeFileSync(path.join(dir, 'web.txt'), 'new\n');
  const r = WP.changedFiles(dir, 'main');
  assert.equal(r.base, 'main');
  assert.deepEqual(r.files, ['src/api/users.js', 'web.txt']);
  assert.throws(() => WP.changedFiles(dir, 'no-such-branch'), /merge-base/);
});

test('wiki page map: without --base, compares with origin/<default> when it exists', { skip: !hasGit }, () => {
  const { dir, git } = tempRepo();
  git('checkout', '-q', '-b', 'feat');
  fs.writeFileSync(path.join(dir, 'remote-only.txt'), 'merged elsewhere\n');
  git('add', '.');
  git('commit', '-q', '-m', 'feat: on the remote default branch');
  // origin/main is ahead of the stale local main: it already has remote-only.txt.
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  fs.writeFileSync(path.join(dir, 'mine.txt'), 'my change\n');
  const r = WP.changedFiles(dir);
  assert.equal(r.base, 'origin/main');
  assert.deepEqual(r.files, ['mine.txt']);
  assert.equal(WP.changedFiles(dir, 'main').files.includes('remote-only.txt'), true);
});

test('cli: wiki-pages needs pageMap; works with one', { skip: !hasGit }, () => {
  const { dir, git } = tempRepo();
  const noMap = sage(['wiki-pages', '--config', H.CONFIG, '--repo', dir], dir);
  assert.equal(noMap.status, 1);
  assert.match(noMap.stderr, /pageMap/);

  fs.writeFileSync(path.join(dir, 'page-map.json'), JSON.stringify(MAP));
  const cfgText = fs.readFileSync(H.CONFIG, 'utf8').replace(/^ {2}wiki:\s*$/m, '  wiki:\n    pageMap: page-map.json\n    localPath: .wiki');
  fs.writeFileSync(path.join(dir, 'cfg.yaml'), cfgText);
  git('add', '.');
  git('commit', '-q', '-m', 'chore: config');
  git('checkout', '-q', '-b', 'feat');
  fs.mkdirSync(path.join(dir, 'web'));
  fs.writeFileSync(path.join(dir, 'web', 'a.js'), '1\n');
  // No clone folder (e.g. a worktree): existence is unknown, never "NEW PAGE".
  const r = sage(['wiki-pages', '--config', path.join(dir, 'cfg.yaml'), '--repo', dir, '--base', 'main', '--format', 'json'], dir);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.wikiClone, { path: '.wiki', found: false });
  assert.deepEqual(out.pages, [{ page: '/Frontend', files: ['web/a.js'], file: '.wiki/Frontend.md', exists: null }]);
  const noClone = sage(['wiki-pages', '--config', path.join(dir, 'cfg.yaml'), '--repo', dir, '--base', 'main'], dir);
  assert.match(noClone.stdout, /wiki clone \.wiki not found: page existence unknown/);
  assert.doesNotMatch(noClone.stdout, /NEW PAGE/);
  // Empty clone folder: the page is new.
  fs.mkdirSync(path.join(dir, '.wiki'));
  const empty = JSON.parse(sage(['wiki-pages', '--config', path.join(dir, 'cfg.yaml'), '--repo', dir, '--base', 'main', '--format', 'json'], dir).stdout);
  assert.equal(empty.pages[0].exists, false);
  assert.deepEqual(empty.wikiClone, { path: '.wiki', found: true });
  const txt = sage(['wiki-pages', '--config', path.join(dir, 'cfg.yaml'), '--repo', dir, '--base', 'main'], dir);
  assert.match(txt.stdout, /NEW PAGE: start from sage wiki-template --page "\/Frontend"/);
  assert.doesNotMatch(txt.stdout, /not found/);
  fs.writeFileSync(path.join(dir, '.wiki', 'Frontend.md'), '# Frontend\n');
  const again = JSON.parse(sage(['wiki-pages', '--config', path.join(dir, 'cfg.yaml'), '--repo', dir, '--base', 'main', '--format', 'json'], dir).stdout);
  assert.equal(again.pages[0].exists, true);
});

test('wiki page template: placeholders, name problems, .order', () => {
  const tpl = '# {title}\n> Page {page}. Cost $1 and $& stay as typed.\n## Overview';
  assert.equal(WP.renderPageTemplate(tpl, '/Features/Billing/Refunds'), '# Refunds\n> Page /Features/Billing/Refunds. Cost $1 and $& stay as typed.\n## Overview\n');
  assert.deepEqual(WP.pageNameProblems('/Features/Billing/Refunds'), []);
  assert.match(WP.pageNameProblems('/Features/Re-funds: v2')[0], /"Re-funds: v2" contains ":", "-"/);
  assert.throws(() => WP.newPagePlan('Features/X', { template: tpl }), /must start with "\/"/);
  assert.throws(() => WP.newPagePlan('C:/Program Files/Git/Features/X', { template: tpl }), /MSYS_NO_PATHCONV=1/);
  assert.throws(() => WP.newPagePlan('C:\\Program Files\\Git\\Features\\X', { template: tpl }), /Git Bash/);

  const missing = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sage-nc-'));
  const unknown = WP.newPagePlan('/Features/X', { template: tpl, localPath: '.wiki', repoPath: missing });
  assert.equal(unknown.file, '.wiki/Features/X.md');
  assert.equal(unknown.exists, null);
  assert.match(unknown.warnings.join('\n'), /wiki clone \.wiki not found/);
  assert.match(WP.renderNewPage(unknown), /\(unknown: no wiki clone\)/);

  const noClone = WP.newPagePlan('/Setup', { template: tpl });
  assert.equal(noClone.file, null);
  assert.equal(noClone.content.startsWith('# Setup\n'), true);

  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sage-wt-'));
  fs.mkdirSync(path.join(dir, '.wiki', 'Features', 'Billing'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.wiki', 'Features', 'Billing', '.order'), 'Invoices\r\n');
  const plan = WP.newPagePlan('/Features/Billing/WMC Refunds', { template: tpl, localPath: '.wiki', repoPath: dir });
  assert.equal(plan.file, '.wiki/Features/Billing/WMC-Refunds.md');
  assert.equal(plan.exists, false);
  assert.deepEqual(plan.order, { file: '.wiki/Features/Billing/.order', name: 'WMC-Refunds', listed: false });
  fs.writeFileSync(path.join(dir, '.wiki', 'Features', 'Billing', 'Invoices.md'), '# Invoices\n');
  const existing = WP.newPagePlan('/Features/Billing/Invoices', { template: tpl, localPath: '.wiki', repoPath: dir });
  assert.equal(existing.exists, true);
  assert.equal(existing.order.listed, true);
  assert.match(existing.warnings.join('\n'), /already exists: edit the page/);
});

test('config: wiki.pageTemplate must be text or null', () => {
  const base = H.ctx();
  const withTpl = (v) => validate(deepMerge(base.config, { azureDevOps: { wiki: { pageTemplate: v } } }), base.policies).errors;
  assert.deepEqual(withTpl('# {title}\n'), []);
  assert.deepEqual(withTpl(null), []);
  assert.match(withTpl(42).join('\n'), /pageTemplate must be markdown text/);
  assert.match(withTpl('  ').join('\n'), /pageTemplate must be markdown text/);
});

test('config: localBacklog.doneCommand must be command text or null', () => {
  const base = H.ctx();
  const withCmd = (v) => validate(deepMerge(base.config, { localBacklog: { doneCommand: v } }), base.policies).errors;
  assert.deepEqual(withCmd('/backlog done {id}'), []);
  assert.deepEqual(withCmd(null), []);
  assert.match(withCmd(42).join('\n'), /doneCommand must be a command text/);
  assert.match(withCmd('  ').join('\n'), /doneCommand must be a command text/);
});

test('cli: wiki-template needs --page and pageTemplate; prints file, .order and content', () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sage-wtc-'));
  const noTpl = sage(['wiki-template', '--config', H.CONFIG, '--repo', dir, '--page', '/X'], dir);
  assert.equal(noTpl.status, 1);
  assert.match(noTpl.stderr, /pageTemplate/);
  const cfgText = fs.readFileSync(H.CONFIG, 'utf8').replace(/^ {2}wiki:\s*$/m,
    '  wiki:\n    localPath: .wiki\n    pageTemplate: |\n      # {title}\n      > One-line summary.\n      ## Overview\n      ## Related pages');
  fs.writeFileSync(path.join(dir, 'cfg.yaml'), cfgText);
  const noPage = sage(['wiki-template', '--config', path.join(dir, 'cfg.yaml'), '--repo', dir], dir);
  assert.equal(noPage.status, 1);
  assert.match(noPage.stderr, /--page/);
  const r = sage(['wiki-template', '--config', path.join(dir, 'cfg.yaml'), '--repo', dir, '--page', '/Features/Billing/Refunds', '--format', 'json'], dir);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.content, '# Refunds\n> One-line summary.\n## Overview\n## Related pages\n');
  assert.equal(out.file, '.wiki/Features/Billing/Refunds.md');
  assert.deepEqual(out.order, { file: '.wiki/Features/Billing/.order', name: 'Refunds', listed: false });
  const txt = sage(['wiki-template', '--config', path.join(dir, 'cfg.yaml'), '--repo', dir, '--page', '/Features/Billing/Refunds'], dir);
  assert.match(txt.stdout, /add the line "Refunds"/);
  assert.match(txt.stdout, /^# Refunds$/m);
});

// ---------------------------------------------------------------- local backlog

const LB_CFG = H.ctx().config.localBacklog;
const BACKLOG = [
  '# Backlog',
  '',
  '## reset-password  <!-- id: b-20261101-001 -->',
  '- **status:** open',
  '- **ado:** #101',
  '',
  '## session-timeout  <!-- id: b-20261101-002 -->',
  '- **status:** open',
  '- **ado:** #104',
  '',
  '## export-csv  <!-- id: b-20261101-003 -->',
  '- **status:** open',
  'Some notes.',
  '',
  '## old-idea  <!-- id: b-20261101-004 -->',
  '- **status:** dropped',
  '',
  '# Archive',
  '- **status:** open',
].join('\n');

test('local-backlog: parse items, status and ticket link', () => {
  const items = LB.parse(BACKLOG, LB_CFG);
  assert.deepEqual(items.map((i) => [i.id, i.slug, i.status, i.adoId, i.line]), [
    ['b-20261101-001', 'reset-password', 'open', 101, 3],
    ['b-20261101-002', 'session-timeout', 'open', 104, 7],
    ['b-20261101-003', 'export-csv', 'open', null, 11],
    ['b-20261101-004', 'old-idea', 'dropped', null, 15],
  ]);
});

test('local-backlog: an item template inside a code block is not an item', () => {
  const text = [
    '## Template', '', '```md', '## <slug>  <!-- id: b-YYYYMMDD-NNN -->', '- **status:** open', '```', '',
    '~~~', '## other  <!-- id: b-TEMPLATE -->', '~~~', '',
    '## real-item  <!-- id: b-20261101-009 -->', '- **status:** in-progress', '',
  ].join('\n');
  assert.deepEqual(LB.parse(text, LB_CFG).map((i) => [i.id, i.status, i.line]), [['b-20261101-009', 'in-progress', 12]]);
  assert.throws(() => LB.link(text, 'b-YYYYMMDD-NNN', 1, LB_CFG), /not found/);
  assert.equal(LB.link(text, 'b-20261101-009', 7, LB_CFG).changed, true);
});

test('local-backlog: link inserts after status, replaces, keeps CRLF', () => {
  const a = LB.link(BACKLOG, 'b-20261101-003', 120, LB_CFG);
  assert.equal(a.changed, true);
  assert.equal(a.previous, null);
  const lines = a.text.split('\n');
  assert.equal(lines[lines.indexOf('## export-csv  <!-- id: b-20261101-003 -->') + 2], '- **ado:** #120');

  const same = LB.link(BACKLOG, 'b-20261101-001', 101, LB_CFG);
  assert.equal(same.changed, false);
  const moved = LB.link(BACKLOG, 'b-20261101-001', 150, LB_CFG);
  assert.equal(moved.previous, 101);
  assert.match(moved.text, /- \*\*ado:\*\* #150/);
  assert.doesNotMatch(moved.text, /#101/);

  const crlf = LB.link(BACKLOG.replace(/\n/g, '\r\n'), 'b-20261101-003', 120, LB_CFG);
  assert.ok(!/[^\r]\n/.test(crlf.text), 'every newline stays CRLF');
  assert.throws(() => LB.link(BACKLOG, 'nope', 1, LB_CFG), /not found/);
});

test('local-backlog: compare finds unlinked items and status mismatches', () => {
  const items = LB.parse(BACKLOG, LB_CFG);
  const wis = new Map(H.snapshot().workItems.filter((w) => [101, 104].includes(w.id)).map((w) => [w.id, w]));
  const r = LB.compare(items, wis, (w) => w.state === 'Done', LB_CFG);
  assert.equal(r.linked, 2);
  assert.deepEqual(r.unlinked.map((i) => i.id), ['b-20261101-003']);
  assert.deepEqual(r.mismatches.map((m) => [m.item.id, m.kind]), [['b-20261101-002', 'local-open-ticket-done']]);
  const text = LB.render(r, { path: 'docs/backlog.md', live: true });
  assert.match(text, /Status differs/);
  assert.match(text, /export-csv/);
});

// ---------------------------------------------------------------- local backlog --sync (file → board)

const SYNC_BACKLOG = [
  '## started-locally  <!-- id: b-1 -->', '- **status:** in-progress', '- **ado:** #107', '',   // New → Committed
  '## done-locally  <!-- id: b-2 -->', '- **status:** done', '- **ado:** #101', '',             // Committed → Done
  '## dropped-locally  <!-- id: b-3 -->', '- **status:** dropped', '- **ado:** #102', '',       // → Removed (protected)
  '## open-locally  <!-- id: b-4 -->', '- **status:** open', '- **ado:** #104', '',             // ticket ahead: never moved back
  '## done-both  <!-- id: b-5 -->', '- **status:** done', '- **ado:** #112', '',                // already Done
  '## started-ahead  <!-- id: b-6 -->', '- **status:** in-progress', '- **ado:** #105', '',     // already InProgress
].join('\n');

function syncFor(text, opts = {}) {
  const S = require('../scripts/lib/states');
  const LBS = require('../scripts/lib/local-backlog-sync');
  const snap = H.snapshot();
  const { config } = H.ctx();
  const wis = new Map(snap.workItems.map((w) => [w.id, w]));
  return LBS.syncFindings(LB.parse(text, LB_CFG), wis, {
    categoryOf: (wi) => S.categoryOf(wi.state, wi.type, snap, config),
    targetFor: (event, wi) => (event === 'done' ? S.completionTarget(wi.type, snap, config)
      : S.targetState(event === 'started' ? 'workStarted' : 'workRemoved', wi.type, snap, config)),
    cfg: LB_CFG, ...opts,
  });
}

test('local-backlog sync: moves tickets forward only, dropped wins over done', () => {
  const r = syncFor(SYNC_BACKLOG);
  const moves = r.findings.map((f) => [f.data.localId, f.proposedActions[0].workItemId, f.proposedActions[0].payload.from, f.proposedActions[0].payload.to]);
  assert.deepEqual(moves, [
    ['b-1', 107, 'New', 'Committed'],
    ['b-2', 101, 'Committed', 'Done'],
    ['b-3', 102, 'Committed', 'Removed'],
  ]);
  assert.equal(r.unchanged, 3);
  assert.equal(r.findings[1].proposedActions[0].payload.expectedRev, 7);
  assert.deepEqual(syncFor(SYNC_BACKLOG, { onlyId: 'b-2' }).findings.map((f) => f.data.localId), ['b-2']);
});

test('local-backlog sync: plan skips protected Removed; no state → blocked, never guessed', () => {
  const { buildPlan } = require('../scripts/lib/plan');
  const r = syncFor(SYNC_BACKLOG);
  const plan = buildPlan(r.findings, { module: 'local-backlog', policies: H.ctx().policies, now: H.NOW });
  assert.deepEqual(plan.actions.map((a) => a.workItemId), [107, 101]);
  assert.ok(plan.skipped.some((s) => s.action.workItemId === 102 && /neverTransitionTo/.test(s.reason)));
  const LBS = require('../scripts/lib/local-backlog-sync');
  const none = LBS.syncFindings(LB.parse(SYNC_BACKLOG, LB_CFG), new Map(H.snapshot().workItems.map((w) => [w.id, w])), {
    categoryOf: () => 'Proposed', targetFor: () => ({ state: null, reason: 'no states' }), cfg: LB_CFG });
  assert.equal(none.findings.length, 0);
  assert.ok(none.blocked.length >= 3);
  assert.match(LBS.renderSync(none, { actions: [], skipped: [] }, 'x.md'), /cannot sync/);
});

test('cli: local-backlog --sync dry-runs by default and writes nothing', () => {
  const dir = H.tmpDir('sage-lbsync-');
  fs.writeFileSync(path.join(dir, 'backlog.md'), SYNC_BACKLOG);
  fs.writeFileSync(path.join(dir, 'cfg.yaml'), fs.readFileSync(H.CONFIG, 'utf8') + '\nlocalBacklog:\n  path: backlog.md\n');
  const args = ['local-backlog', '--sync', '--config', path.join(dir, 'cfg.yaml'), '--repo', dir, '--snapshot', H.SNAPSHOT, '--now', H.NOW.toISOString()];
  const preview = sage(args, dir);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /#107 New → Committed/);
  assert.match(preview.stdout, /not-approved/);
  const approved = sage([...args, '--approve', 'all', '--format', 'json'], dir);
  assert.equal(approved.status, 0, approved.stderr);
  const out = JSON.parse(approved.stdout);
  assert.deepEqual(out.execution.results.map((x) => x.status), ['dry-run', 'dry-run']);
  const missing = sage([...args, '--local-id', 'nope'], dir);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /not found/);
});

// ---------------------------------------------------------------- work notes

test('notes: outcome section and collectNotes', () => {
  assert.equal(outcomeOf('# Phase 3\nintro\n## Outcome\nShipped the reset flow.\n## Next\nmore'), 'Shipped the reset flow.');
  assert.equal(outcomeOf('# nothing here'), null);

  const dir = H.tmpDir('sage-notes-');
  fs.mkdirSync(path.join(dir, 'docs', 'phases'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs', 'phases', 'p1.md'), '# P1\nWorked on #101 and b-20261101-003.\n## Results\nDone.\n');
  fs.writeFileSync(path.join(dir, 'docs', 'phases', 'skip.txt'), '#101');
  const config = cfgWith({ notes: { dirs: ['docs/phases'] } });
  const r = collectNotes({ repoPath: dir, config, localIds: new Set(['b-20261101-003']) });
  assert.equal(r.available, true);
  assert.equal(r.notes.length, 1);
  assert.equal(r.notes[0].path, 'docs/phases/p1.md');
  assert.deepEqual(r.notes[0].ids, [101]);
  assert.deepEqual(r.notes[0].localIds, ['b-20261101-003']);
  assert.equal(r.notes[0].outcome, 'Done.');
  assert.equal(notesFor({ notes: r }, 999, 'b-20261101-003').length, 1);
  assert.equal(collectNotes({ repoPath: dir, config: H.ctx().config }).available, false);
});

// ---------------------------------------------------------------- quality + config

test('quality: gherkin detection and config validation', () => {
  assert.equal(Q.isGherkin('<li>Given a user, when they log in, then they see the home page</li>'), true);
  assert.equal(Q.isGherkin('User can log in'), false);
  const { policies } = H.ctx();
  const bad = cfgWith({
    quality: { acceptanceCriteriaFormat: 'bdd' },
    localBacklog: { itemHeading: '^## (.+)$', linkLabel: 'a*b' },
    azureDevOps: { wiki: { ignore: ['('] } },
  });
  const errors = validate(bad, policies).errors.join('\n');
  assert.match(errors, /acceptanceCriteriaFormat/);
  assert.match(errors, /itemHeading/);
  assert.match(errors, /linkLabel/);
  assert.match(errors, /wiki\.ignore/);
  assert.deepEqual(validate(H.ctx().config, policies).errors, []);
});

test('backlog: gherkin format finding only when the team asks for it', () => {
  const base = backlog.analyze(H.snapshot(), H.ctx());
  assert.equal(H.findRule(base, 'acceptance-criteria-format').length, 0);
  const missing = H.findRule(base, 'missing-acceptance-criteria')[0];
  assert.ok(missing, 'fixture has an item without acceptance criteria');
  const id = missing.workItemIds[0];
  const snap = H.snapshot();
  snap.workItems.find((w) => w.id === id).acceptanceCriteria = '<ul><li>User can export a CSV</li></ul>';
  const config = cfgWith({ quality: { acceptanceCriteriaFormat: 'gherkin' } });
  const r = backlog.analyze(snap, { ...H.ctx(), config });
  const [f] = H.findRule(r, 'acceptance-criteria-format', id);
  assert.ok(f);
  assert.equal(f.severity, 'low');
  assert.equal(H.findRule(backlog.analyze(snap, H.ctx()), 'acceptance-criteria-format').length, 0);
});

test('sync: closing finding carries Definition of Done and work notes', () => {
  const snap = H.snapshot();
  snap.notes = { available: true, notes: [
    { path: 'docs/phases/old.md', ids: [101], localIds: [], mtime: '2026-11-01T00:00:00Z', outcome: null },
    { path: 'docs/phases/new.md', ids: [101], localIds: [], mtime: '2026-11-19T00:00:00Z', outcome: 'Shipped the reset flow.' },
  ] };
  const config = cfgWith({ quality: { definitionOfDone: 'docs/definition-of-done.md' } });
  const [f] = H.findRule(sync.analyze(snap, { ...H.ctx(), config }), 'completed-work-not-reflected', 101);
  assert.equal(f.data.definitionOfDone, 'docs/definition-of-done.md');
  assert.deepEqual(f.data.notes.map((n) => n.path), ['docs/phases/new.md', 'docs/phases/old.md']);
  assert.equal(f.data.notes[0].outcome, 'Shipped the reset flow.');
  assert.ok(f.evidence.some((e) => /Definition of Done/.test(e)));
  const [plain] = H.findRule(sync.analyze(H.snapshot(), H.ctx()), 'completed-work-not-reflected', 101);
  assert.ok(!plain.data || !plain.data.definitionOfDone);
});

// ---------------------------------------------------------------- start --local-id

test('start --local-id: dry-run leaves the file, execute links it', async () => {
  const dir = H.tmpDir('sage-lb-');
  fs.writeFileSync(path.join(dir, 'backlog.md'), BACKLOG);
  const setup = () => {
    const snapshot = H.snapshot();
    const base = H.ctx();
    return { snapshot, adapter: new MockAdapter(snapshot), config: deepMerge(base.config, { localBacklog: { path: 'backlog.md' } }), policies: base.policies };
  };
  const run = (s, opts) => SW.startWork({ adapter: s.adapter, config: s.config, policies: s.policies, snapshot: s.snapshot, id: 111,
    opts: { now: H.NOW, logDir: null, noBranch: true, as: 'Dev C', repoPath: dir, localId: 'b-20261101-003', ...opts } });

  const dry = await run(setup(), {});
  assert.equal(dry.localBacklog.status, 'dry-run');
  assert.equal(fs.readFileSync(path.join(dir, 'backlog.md'), 'utf8'), BACKLOG);
  assert.match(SW.renderStart(dry), /Local backlog/);

  const done = await run(setup(), { execute: true });
  assert.equal(done.localBacklog.status, 'linked', done.localBacklog.detail);
  assert.deepEqual(LB.parse(fs.readFileSync(path.join(dir, 'backlog.md'), 'utf8'), LB_CFG).find((i) => i.id === 'b-20261101-003').adoId, 111);
});

test('start --new warns when a local backlog exists but no --local-id is given', async () => {
  const snapshot = H.snapshot();
  const base = H.ctx();
  const r = await SW.startWork({ adapter: new MockAdapter(snapshot), config: deepMerge(base.config, { localBacklog: { path: 'backlog.md' } }), policies: base.policies,
    snapshot, draft: { type: 'Task', title: 'Write unit tests for the CSV export', description: 'Cover the CSV export with unit tests for empty and full data.', acceptanceCriteria: 'y', parentId: null },
    opts: { now: H.NOW, logDir: null, noBranch: true, as: 'Dev C' } });
  assert.match(r.warnings.join('\n'), /--local-id/);
});

// ---------------------------------------------------------------- remind

function remindSnapshot() {
  const s = H.snapshot();
  s.pullRequests = [
    { id: 50, title: 'Reset', status: 'completed', sourceBranch: 'dev-a/feat/101-reset', targetBranch: 'main', workItemIds: [101] },
    { id: 52, title: 'Old', status: 'completed', sourceBranch: 'dev-b/fix/999-x', targetBranch: 'main', workItemIds: [999] },
    { id: 51, title: '2FA', status: 'active', sourceBranch: 'dev-a/feat/113-two-factor', targetBranch: 'main', workItemIds: [113] },
  ];
  return s;
}

test('remind: branch ticket, open PR, merged-but-open tickets', async () => {
  const snapshot = remindSnapshot();
  const r = await remind({ adapter: new MockAdapter(snapshot), config: H.ctx().config, snapshot, as: 'Dev A', branch: 'dev-a/feat/113-two-factor' });
  assert.deepEqual(r.branchIds, [113]);
  assert.equal(r.activePr.id, 51);
  assert.deepEqual(r.mergedNotDone.map((w) => [w.id, w.prId]), [[101, 50]]);
  assert.deepEqual(r.myOpen.map((w) => w.id).sort(), [101, 113]);
  const text = renderRemind(r, { hook: true });
  assert.match(text, /\/sage-wiki/);
  assert.match(text, /\/sage-sync my/);
});

test('remind: git only without Azure DevOps; hook mode never throws', async () => {
  const config = H.ctx().config;
  const r = await remind({ adapter: null, config, branch: 'main' });
  assert.equal(r.ado, false);
  assert.match(renderRemind(r), /not reachable/);
  const bare = await remind({ adapter: null, config: { azureDevOps: {} }, branch: 'main' });
  assert.match(bare.adoNote, /not set up/);
  const slow = { getMe: () => new Promise(() => {}) };
  const t = await runRemind({ adapter: slow, config, branch: 'x' }, { hook: true, timeoutMs: 50 });
  assert.match(t.adoNote, /timed out/);
  await assert.rejects(runRemind({ adapter: slow, config, branch: 'x' }, { hook: false, timeoutMs: 50 }), /timed out/);
});

test('cli: remind --hook exits 0 even with a broken config', () => {
  const dir = H.tmpDir('sage-remind-');
  fs.writeFileSync(path.join(dir, 'bad.yaml'), 'policies:\n  mode: nonsense\nauth:\n  method: nope\n');
  const r = sage(['remind', '--hook', '--config', path.join(dir, 'bad.yaml')], dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\[SAGE\]/);
});

// ---------------------------------------------------------------- hooks

test('hooks: install is idempotent, uninstall keeps other hooks', () => {
  const dir = H.tmpDir('sage-hooks-');
  const home = H.tmpDir('sage-hooks-home-'); // no ~/.claude/skills/sage here → uses the given sageJs
  const file = path.join(dir, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(file));
  const other = { type: 'command', command: 'echo hi' };
  fs.writeFileSync(file, JSON.stringify({ model: 'x', hooks: { SessionStart: [{ hooks: [other] }], Stop: [{ hooks: [other] }] } }));

  const a = hooks.manageHook('install', { sageJs: SAGE, repoPath: dir, home });
  assert.equal(a.action, 'installed');
  const b = hooks.manageHook('install', { sageJs: SAGE, repoPath: dir, home });
  assert.equal(b.action, 'already installed');
  let s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(s.model, 'x');
  const all = s.hooks.SessionStart.flatMap((g) => g.hooks);
  assert.equal(all.filter((h) => h.command.includes(hooks.MARKER)).length, 1);
  assert.ok(all.some((h) => h.command === 'echo hi'));
  assert.match(all.find((h) => h.command.includes(hooks.MARKER)).command, /remind --hook$/);

  const moved = hooks.manageHook('install', { sageJs: path.join(dir, 'elsewhere', 'sage.js'), repoPath: dir, home });
  assert.equal(moved.action, 'updated');

  assert.equal(hooks.manageHook('uninstall', { sageJs: SAGE, repoPath: dir }).action, 'removed');
  s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(s.hooks.SessionStart, [{ hooks: [other] }]);
  assert.deepEqual(s.hooks.Stop, [{ hooks: [other] }]);
  assert.equal(hooks.manageHook('uninstall', { sageJs: SAGE, repoPath: dir }).action, 'not installed');
});

test('hooks: command prefers the stable ~/.claude/skills/sage path over a repo copy', () => {
  const home = H.tmpDir('sage-hooks-stable-');
  const stable = path.join(home, '.claude', 'skills', 'sage', 'scripts', 'sage.js');
  const repoCopy = path.join(H.tmpDir('sage-hooks-copy-'), 'sage.js');
  assert.ok(!hooks.hookCommand(repoCopy, home).includes(home.replace(/\\/g, '/')));
  fs.mkdirSync(path.dirname(stable), { recursive: true });
  fs.writeFileSync(stable, '');
  assert.equal(hooks.hookCommand(repoCopy, home), `node "${stable.replace(/\\/g, '/')}" remind --hook`);
});

test('hooks: --user path, bad JSON is never overwritten, uninstall cleans up empty keys', () => {
  const home = H.tmpDir('sage-home-');
  assert.equal(hooks.settingsPath({ user: true, home }), path.join(home, '.claude', 'settings.json'));
  hooks.manageHook('install', { sageJs: SAGE, user: true, home });
  hooks.manageHook('uninstall', { sageJs: SAGE, user: true, home });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')), {});

  const dir = H.tmpDir('sage-hooks-bad-');
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), '{ broken');
  assert.throws(() => hooks.manageHook('install', { sageJs: SAGE, repoPath: dir }), /cannot parse/);
  assert.equal(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'), '{ broken');
});
