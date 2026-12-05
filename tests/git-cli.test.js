'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { collectGit, logRange } = require('../scripts/lib/collect/git');
const { scanRepo } = require('../scripts/lib/collect/repo-scan');
const H = require('./mocks/helpers');

const SAGE = path.join(H.ROOT, 'scripts', 'sage.js');
const COMMON = ['--snapshot', H.SNAPSHOT, '--config', H.CONFIG, '--now', '2026-11-20T12:00:00Z'];
function sage(args, cwd) {
  return spawnSync(process.execPath, [SAGE, ...args], { cwd: cwd || H.tmpDir('sage-cli-'), encoding: 'utf8', env: { ...process.env, SAGE_CONFIG: '' } });
}

let hasGit = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  hasGit = false;
}

test('git collector against a temporary repository', { skip: !hasGit && 'git not installed' }, () => {
  const dir = H.tmpDir('sage-git-');
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Dev A', GIT_AUTHOR_EMAIL: 'dev-a@example.invalid', GIT_COMMITTER_NAME: 'Dev A', GIT_COMMITTER_EMAIL: 'dev-a@example.invalid' };
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git('init', '-q', '-b', 'main');
  git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'app.js'), 'const x = process.env.API_TOKEN;\napp.get("/api/items", h);\n');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { start: 'node app.js' } }));
  fs.writeFileSync(path.join(dir, 'README.md'), '# Demo\nRun `npm run start`.\n');
  git('add', '.');
  git('commit', '-q', '-m', 'AB#101 initial app');
  git('tag', 'v1.0.0');
  git('checkout', '-q', '-b', 'feature/102-search');
  fs.appendFileSync(path.join(dir, 'app.js'), '// search\n');
  git('commit', '-qam', 'add search endpoint');
  const g = collectGit({ repoPath: dir, sinceDays: 30, now: new Date() });
  assert.equal(g.available, true);
  assert.equal(g.defaultBranch, 'main');
  assert.equal(g.currentBranch, 'feature/102-search');
  assert.equal(g.commits.length, 2);
  const first = g.commits.find((c) => c.subject.includes('AB#101'));
  assert.equal(first.onDefault, true);
  assert.deepEqual(first.files.sort(), ['README.md', 'app.js', 'package.json']);
  const second = g.commits.find((c) => c.subject === 'add search endpoint');
  assert.deepEqual(second.branches, ['feature/102-search']);
  assert.equal(second.author, 'Dev A');
  assert.doesNotMatch(JSON.stringify(g), /example\.invalid/);
  assert.equal(g.tags[0].name, 'v1.0.0');
  assert.equal(logRange(dir, 'v1.0.0', 'HEAD').length, 1);
  const scan = scanRepo(dir);
  assert.deepEqual(scan.envVars.map((e) => e.name), ['API_TOKEN']);
  assert.equal(scan.routes[0].path, '/api/items');
  assert.deepEqual(scan.scripts, ['start']);
  assert.equal(collectGit({ repoPath: H.tmpDir('sage-empty-') }).available, false);
});

test('CLI: help and usage errors', () => {
  const help = sage(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: node scripts\/sage\.js/);
  assert.equal(sage([]).status, 1);
  assert.equal(sage(['bogus']).status, 1);
  assert.equal(sage(['audit', '--snapshot']).status, 1);
  assert.equal(sage(['apply', '--config', H.CONFIG]).status, 1);
  assert.equal(sage(['audit', '--snapshot', 'missing.json', '--config', H.CONFIG]).status, 1);
});

test('CLI: audit end-to-end (md + json)', () => {
  const md = sage(['audit', ...COMMON]);
  assert.equal(md.status, 0, md.stderr);
  assert.match(md.stdout, /^# SAGE Scrum Audit/);
  assert.match(md.stdout, /## Summary/);
  assert.match(md.stdout, /## Proposed actions/);
  assert.match(md.stdout, /## Data gaps/);
  assert.match(md.stdout, /AUD-001/);
  const js = sage(['audit', ...COMMON, '--format', 'json']);
  const parsed = JSON.parse(js.stdout);
  assert.equal(parsed.module, 'audit');
  assert.ok(parsed.findings.length > 20);
  assert.equal(parsed.summary.critical, 0);
  assert.equal(sage(['audit', ...COMMON, '--fail-on-critical']).status, 0);
});

test('CLI: sync --plan-out then apply dry-run writes nothing to the board', () => {
  const dir = H.tmpDir('sage-apply-');
  const planFile = path.join(dir, 'plan.json');
  const r = sage(['sync', ...COMMON, '--plan-out', planFile, '--out', path.join(dir, 'sync.md')], dir);
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  assert.equal(plan.module, 'sync');
  assert.ok(plan.actions.some((a) => a.type === 'update_state' && a.workItemId === 101 && a.payload.to === 'Done'));
  const apply = sage(['apply', '--plan', planFile, '--approve', 'A-001', '--config', H.CONFIG, '--now', '2026-11-20T12:00:00Z'], dir);
  assert.equal(apply.status, 0, apply.stderr);
  assert.match(apply.stdout, /DRY-RUN/);
  assert.match(apply.stdout, /A-001 \| update_state \| #101 \| dry-run/);
  assert.match(apply.stdout, /not-approved/);
  const log = fs.readFileSync(path.join(dir, '.sage', 'logs', 'actions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(log.every((l) => l.execute === false));
});

test('CLI: every analysis command runs on the fixture', () => {
  for (const cmd of ['sync', 'health', 'pulse', 'backlog', 'code-to-board', 'wiki', 'retro', 'release-notes', 'daily', 'plan-sprint']) {
    const r = sage([cmd, ...COMMON]);
    assert.equal(r.status, 0, `${cmd}: ${r.stderr}`);
    assert.match(r.stdout, /## Data gaps/, cmd);
  }
});

test('CLI: comment preview (dry-run) and init without overwrite', () => {
  const c = sage(['comment', '--id', '101', '--text', 'Deployed <b>today</b>', '--config', H.CONFIG]);
  assert.equal(c.status, 0, c.stderr);
  assert.match(c.stdout, /&lt;b&gt;today&lt;\/b&gt;/);
  assert.match(c.stdout, /dry-run/);
  const hasTemplates = fs.existsSync(path.join(H.ROOT, 'config', 'config.example.yaml')) && fs.existsSync(path.join(H.ROOT, 'config', 'policies.yaml'));
  const dir = H.tmpDir('sage-init-');
  const target = path.join(dir, '.sage');
  const first = sage(['init', '--dir', target], dir);
  assert.equal(first.status, 0);
  if (!hasTemplates) return;
  assert.ok(fs.existsSync(path.join(target, 'config.yaml')));
  fs.writeFileSync(path.join(target, 'config.yaml'), 'custom: true\n');
  const second = sage(['init', '--dir', target], dir);
  assert.match(second.stdout, /KEEP/);
  assert.equal(fs.readFileSync(path.join(target, 'config.yaml'), 'utf8'), 'custom: true\n');
});

test('npm run demo works', () => {
  const r = spawnSync('npm run --silent demo', { cwd: H.ROOT, encoding: 'utf8', shell: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /# SAGE Scrum Audit/);
});
