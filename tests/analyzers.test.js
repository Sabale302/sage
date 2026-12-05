'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./mocks/helpers');
const sync = require('../scripts/lib/analyze/ticket-sync');
const health = require('../scripts/lib/analyze/sprint-health');
const backlog = require('../scripts/lib/analyze/backlog');
const c2b = require('../scripts/lib/analyze/code-to-board');
const wiki = require('../scripts/lib/analyze/wiki-drift');
const audit = require('../scripts/lib/analyze/audit');
const pulse = require('../scripts/lib/analyze/pulse');
const retro = require('../scripts/lib/analyze/retro');
const release = require('../scripts/lib/analyze/release-notes');
const daily = require('../scripts/lib/analyze/daily');
const planning = require('../scripts/lib/analyze/planning');
const { buildActivityIndex, contextualMatches } = require('../scripts/lib/analyze/evidence');
const { deepMerge } = require('../scripts/lib/util');

test('evidence: provenance and confidence', () => {
  const s = H.snapshot();
  const idx = buildActivityIndex(s, H.ctx().config);
  const e101 = idx.get(101);
  assert.equal(e101.prs.find((p) => p.id === 42).confidence, 0.95);
  assert.equal(e101.commits[0].confidence, 0.9);
  assert.equal(idx.get(112).prs.find((p) => p.id === 40).confidence, 1.0);
  assert.ok(idx.get(102).commits.some((c) => c.via.startsWith('branch:')));
  assert.deepEqual(idx.unknownRefs.map((r) => r.id), [999]);
  assert.equal(idx.untrackedCommits.length, 2);
  const m = contextualMatches(s, idx, H.ctx().policies);
  assert.ok(m.every((x) => x.confidence <= 0.6));
});

test('sync: completed work proposes verified state + evidence comment', () => {
  const r = sync.analyze(H.snapshot(), H.ctx());
  const [f] = H.findRule(r, 'completed-work-not-reflected', 101);
  assert.ok(f);
  const st = f.proposedActions.find((a) => a.type === 'update_state');
  assert.deepEqual(st.payload, { from: 'Committed', to: 'Done', expectedRev: 7 });
  assert.ok(st.evidence.length && st.reason && st.confidence >= 0.9);
  const cm = f.proposedActions.find((a) => a.type === 'add_comment');
  assert.match(cm.payload.html, /What was implemented/);
  assert.match(cm.payload.html, /<li>Add reset token service<\/li>/);
  assert.doesNotMatch(cm.payload.html, /AB#101|merged into|Pull request/);
  assert.match(cm.payload.html, /SAGE ref [0-9a-f]{8}/);
  assert.doesNotMatch(cm.payload.html, /test(ed|ing)/i);
});

test('sync: started, done-without-evidence, stale, unplanned, after-done, duplicates, untracked', () => {
  const r = sync.analyze(H.snapshot(), H.ctx());
  const started = H.findRule(r, 'work-started-not-reflected', 103)[0];
  assert.equal(started.proposedActions[0].payload.to, 'Committed');
  assert.equal(H.findRule(r, 'done-without-evidence', 104).length, 1);
  assert.equal(H.findRule(r, 'done-without-evidence', 112).length, 0);
  assert.equal(H.findRule(r, 'stale-in-progress', 105).length, 1);
  assert.equal(H.findRule(r, 'stale-in-progress', 10).length, 0, 'portfolio items are not stale-checked');
  assert.equal(H.findRule(r, 'unplanned-work', 114).length, 1);
  assert.equal(H.findRule(r, 'activity-after-done', 112).length, 1);
  assert.equal(H.findRule(r, 'duplicate-title', 109).length, 1);
  assert.equal(H.findRule(r, 'commit-without-work-item').length, 2);
  assert.equal(H.findRule(r, 'progress-not-reflected', 102).length, 1);
});

test('sync: no state action when the target state cannot be resolved', () => {
  const s = H.snapshot();
  delete s.processStates['Product Backlog Item'];
  const r = sync.analyze(s, H.ctx());
  const f = H.findRule(r, 'completed-work-not-reflected', 101)[0];
  assert.equal(f.proposedActions.filter((a) => a.type === 'update_state').length, 0);
  assert.ok(f.evidence.some((e) => /no state change proposed/.test(e)));
  assert.match(f.recommendation, /Configure workItems\.transitions/);
});

test('sync: qaSignOff — QA signs off (no Done for the dev), hand-off reached, no QA (dev may finish)', () => {
  const base = H.ctx();
  const withTr = (tr) => H.ctx({ config: deepMerge(base.config, { workItems: { transitions: tr } }) });
  // QA signs off, Scrum has no hand-off state: evidence comment only, no state change.
  let f = H.findRule(sync.analyze(H.snapshot(), withTr({ qaSignOff: true })), 'completed-work-not-reflected', 101)[0];
  assert.equal(f.proposedActions.filter((a) => a.type === 'update_state').length, 0);
  assert.ok(f.proposedActions.some((a) => a.type === 'add_comment'));
  assert.match(f.recommendation, /let QA move/);
  // QA signs off and #101 already sits in the hand-off state (Committed): not out of date.
  const handOff = withTr({ qaSignOff: true, byType: { 'Product Backlog Item': { workCompleted: 'Committed' } } });
  assert.equal(H.findRule(sync.analyze(H.snapshot(), handOff), 'completed-work-not-reflected', 101).length, 0);
  // No QA, same hand-off config: the dev may move it to Done.
  const noQa = withTr({ qaSignOff: false, byType: { 'Product Backlog Item': { workCompleted: 'Committed' } } });
  f = H.findRule(sync.analyze(H.snapshot(), noQa), 'completed-work-not-reflected', 101)[0];
  assert.equal(f.proposedActions.find((a) => a.type === 'update_state').payload.to, 'Done');
});

test('health: facts, risks, velocity only from history', () => {
  const r = health.analyze(H.snapshot(), H.ctx());
  assert.equal(r.metrics.sprint.totalDays, 14);
  assert.equal(r.metrics.sprint.elapsedFraction, 0.75);
  assert.deepEqual(r.metrics.progress.points, { done: 5, total: 32, percentDone: 16 });
  for (const [rule, id] of [['blocked-item', 106], ['unassigned-sprint-item', 107], ['missing-estimate', 107], ['scope-creep', 107], ['scope-creep', 116],
    ['carryover', 113], ['dependency-not-done', 113], ['not-started-late', 103], ['missing-acceptance-criteria', 107], ['in-progress-no-activity', 105],
    ['wip-limit-exceeded', 118], ['capacity-overload', 118], ['stale-in-progress', 105]]) {
    assert.ok(H.findRule(r, rule, id).length, `${rule} for ${id}`);
  }
  assert.equal(H.findRule(r, 'in-progress-no-activity', 110).length, 0, 'task inherits parent evidence');
  assert.equal(r.metrics.velocity.average, 19.5);
  const s = H.snapshot();
  s.history.sprints = [];
  s.capacity = null;
  const r2 = health.analyze(s, H.ctx());
  assert.equal(r2.metrics.velocity, null);
  assert.ok(r2.gaps.some((g) => /insufficient historical data/.test(g)));
  assert.ok(r2.gaps.some((g) => /capacity/.test(g)));
  const s3 = H.snapshot();
  s3.sprint = null;
  const r3 = health.analyze(s3, H.ctx());
  assert.equal(r3.findings.length, 0);
  assert.ok(r3.gaps[0].includes('no current sprint'));
});

test('backlog: quality, hierarchy, suggestions only', () => {
  const r = backlog.analyze(H.snapshot(), H.ctx());
  for (const [rule, id] of [['title-quality', 108], ['missing-description', 108], ['missing-acceptance-criteria', 108], ['missing-priority', 108],
    ['missing-parent', 108], ['invalid-hierarchy', 111], ['duplicate-title', 101]]) assert.ok(H.findRule(r, rule, id).length, `${rule} ${id}`);
  assert.ok(r.findings.every((f) => f.proposedActions.length === 0));
  assert.match(H.findRule(r, 'missing-acceptance-criteria', 108)[0].suggestion, /Given <context>/);
});

test('backlog: parent-behind-child flags a Proposed parent of started or finished children', () => {
  assert.equal(H.findRule(backlog.analyze(H.snapshot(), H.ctx()), 'parent-behind-child', 20).length, 0, 'an In Progress parent is fine');
  const s = H.snapshot();
  s.workItems.find((w) => w.id === 20).state = 'New';
  const [f] = H.findRule(backlog.analyze(s, H.ctx()), 'parent-behind-child', 20);
  assert.ok(f, 'a New Feature with started children is flagged');
  assert.equal(f.severity, 'low');
  assert.ok(f.workItemIds.includes(101) && f.workItemIds.includes(104), 'started and finished children are listed');
  for (const id of [107, 103, 115]) assert.ok(!f.workItemIds.includes(id), `#${id} (Proposed or Removed) is not listed`);
  assert.equal(H.findRule(backlog.analyze(s, H.ctx()), 'parent-behind-child', 10).length, 0, 'an In Progress Epic is fine');
  assert.match(f.title, /children are in progress or done/);
  assert.match(f.recommendation, /Move .* to its started state/);
});

test('backlog: parent-behind-child with only finished children does not say "started"', () => {
  const s = H.snapshot();
  s.workItems.find((w) => w.id === 20).state = 'New';
  for (const w of s.workItems.filter((x) => x.parentId === 20 && !['New', 'Removed'].includes(x.state))) w.state = 'Done';
  const [f] = H.findRule(backlog.analyze(s, H.ctx()), 'parent-behind-child', 20);
  assert.ok(f);
  assert.match(f.title, /children are done/);
  assert.match(f.recommendation, /close it/);
});

test('backlog: missing-priority proposes a value only from parent evidence', () => {
  const r = backlog.analyze(H.snapshot(), H.ctx());
  const withParent = H.findRule(r, 'missing-priority', 107)[0];
  assert.equal(withParent.suggestion, 'Proposed priority 2 (to confirm): parent Feature 20 has priority 2.');
  assert.deepEqual(withParent.data, { proposedPriority: 2, basedOn: 20 });
  assert.ok(withParent.confidence < 1);
  const none = H.findRule(r, 'missing-priority', 108)[0];
  assert.equal(none.data, undefined);
  assert.match(none.suggestion, /ask the Product Owner/);
  assert.doesNotMatch(none.suggestion, /Proposed priority/);
});

test('backlog: missing-priority uses blocked items and backlog order as evidence', () => {
  const s = H.snapshot();
  const byId = new Map(s.workItems.map((w) => [w.id, w]));
  byId.get(113).priority = 1;
  byId.get(108).backlogPriority = 150;
  const r = backlog.analyze(s, H.ctx());
  const blocker = H.findRule(r, 'missing-priority', 107)[0];
  assert.match(blocker.suggestion, /^Proposed priority 1 \(to confirm\): it blocks PBI 113/);
  const ordered = H.findRule(r, 'missing-priority', 108)[0];
  assert.match(ordered.suggestion, /^Proposed priority 2 \(to confirm\): backlog order puts it between PBI 101 and PBI 102/);
  assert.equal(ordered.confidence, 0.5);
});

test('code-to-board: associations and explicit-only link proposals', () => {
  const r = c2b.analyze(H.snapshot(), H.ctx());
  const link = H.findRule(r, 'pr-link-missing', 102)[0];
  assert.deepEqual(link.proposedActions[0].payload, { kind: 'pullRequest', prId: 43 });
  assert.equal(H.findRule(r, 'pr-without-work-item').length, 1);
  assert.equal(H.findRule(r, 'untracked-branch').length, 1);
  assert.equal(H.findRule(r, 'reference-to-unknown-item').length, 1);
  assert.equal(H.findRule(r, 'reference-to-removed-item', 115).length, 1);
  const ctxm = H.findRule(r, 'contextual-match');
  assert.equal(ctxm.length, 1);
  assert.equal(ctxm[0].proposedActions.length, 0);
  assert.ok(ctxm[0].confidence <= 0.6);
  assert.equal(H.findRule(r, 'docs-relevant-change').length, 1);
});

test('wiki: drift rules and proposeWikiUpdate', () => {
  const r = wiki.analyze(H.snapshot(), H.ctx());
  const titles = r.findings.map((f) => `${f.rule}:${f.key}`);
  for (const t of ['undocumented-env-var:SMTP_PASSWORD', 'stale-doc-env-var:LEGACY_API_KEY', 'doc-npm-script-missing:seed', 'doc-broken-file-path:src/old/boot.js',
    'undocumented-route:routes', 'undocumented-changed-area:areas']) assert.ok(titles.includes(t), t);
  assert.ok(!titles.includes('doc-broken-file-path:src/server.js'));
  assert.equal(H.findRule(r, 'stale-doc-env-var')[0].confidence, 0.5);
  const a = wiki.proposeWikiUpdate({ path: '/Setup', eTag: '"setup-1"' }, '# Setup\nnew', 'document SMTP_PASSWORD');
  assert.equal(a.type, 'update_wiki');
  assert.equal(a.payload.eTag, '"setup-1"');
  assert.throws(() => wiki.proposeWikiUpdate({ path: 'repo:/README.md' }, 'x', 's'), /repository file/);
  const s = H.snapshot();
  s.wiki = { available: false, pages: [] };
  assert.ok(wiki.analyze(s, H.ctx()).gaps[0].includes('no documentation pages'));
});

test('audit: merges, dedupes and renumbers', () => {
  const r = audit.analyze(H.snapshot(), H.ctx());
  assert.ok(r.findings.every((f, i) => f.id === `AUD-${String(i + 1).padStart(3, '0')}`));
  const keys = r.findings.map((f) => `${f.rule}|${f.workItemIds.join(',')}|${f.key || ''}`);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(H.findRule(r, 'stale-in-progress', 105).length, 1);
  assert.equal(H.findRule(r, 'missing-acceptance-criteria', 107).length, 1);
  for (const f of r.findings) for (const a of f.proposedActions) assert.equal(a.findingId, f.id);
  const s = H.snapshot();
  s.meta.warnings = ['wiki page list: HTTP 401'];
  s.sprint = null;
  delete s.processStates.Bug;
  const r2 = audit.analyze(s, H.ctx());
  for (const rule of ['collection-warnings', 'no-current-sprint', 'default-state-classification']) assert.ok(H.findRule(r2, rule).length, rule);
});

test('pulse, retro, daily, planning, release-notes', () => {
  const p = pulse.analyze(H.snapshot(), H.ctx());
  assert.ok(p.findings.every((f) => ['critical', 'high', 'medium'].includes(f.severity)));
  assert.equal(p.metrics.pullRequests.staleActive, 1);
  const rt = retro.analyze(H.snapshot(), H.ctx());
  assert.equal(rt.metrics.completion.completedCount, 2);
  assert.equal(rt.metrics.cycleTimeDays.count, 2);
  assert.ok(rt.metrics.discussionPrompts.length > 0);
  const d = daily.analyze(H.snapshot(), H.ctx(), { hours: 24 });
  assert.deepEqual(d.metrics.people.find((x) => x.name === 'Dev A').commits.map((c) => c.sha), ['a113a10']);
  assert.equal(H.findRule(d, 'blocked-item', 106).length, 1);
  const pl = planning.analyze(H.snapshot(), H.ctx());
  assert.deepEqual(pl.metrics.ready.map((x) => x.id), [109]);
  assert.deepEqual(pl.metrics.unready.map((x) => x.id), [108]);
  assert.ok(pl.metrics.cutLine);
  const s = H.snapshot();
  s.history.sprints = [];
  const pl2 = planning.analyze(s, H.ctx());
  assert.equal(pl2.metrics.cutLine, null);
  assert.ok(pl2.gaps.some((g) => /insufficient historical data/.test(g)));
  const rel = release.analyze(H.snapshot(), H.ctx());
  assert.deepEqual(rel.metrics.sections.features.map((x) => x.id), [101, 112]);
  assert.ok(rel.metrics.untracked.other.some((c) => /update deps/.test(c.subject)));
  const conv = release.analyze(H.snapshot(), H.ctx(), { commits: [{ sha: 'abc1234', subject: 'feat(ui): new menu', files: [] }, { sha: 'def5678', subject: 'fix: crash', files: [] }] });
  assert.equal(conv.metrics.untracked.features[0].text, 'new menu');
  assert.equal(conv.metrics.untracked.fixes.length, 1);
});

test('analyzers tolerate an empty git-only snapshot', () => {
  const empty = { meta: { warnings: ['git-only'] }, processStates: {}, sprint: null, workItems: [], git: { available: false }, pullRequests: [], wiki: { available: false, pages: [] }, repoScan: { available: false } };
  const ctx = H.ctx();
  for (const m of [sync, health, backlog, c2b, wiki, audit, pulse, retro, release, daily, planning]) {
    const r = m.analyze(empty, ctx);
    assert.ok(Array.isArray(r.findings) && Array.isArray(r.gaps));
  }
  const strictCtx = H.ctx({ config: deepMerge(ctx.config, {}) });
  assert.ok(audit.analyze(empty, strictCtx).gaps.length > 0);
});
