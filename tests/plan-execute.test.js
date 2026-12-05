'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const H = require('./mocks/helpers');
const sync = require('../scripts/lib/analyze/ticket-sync');
const { buildPlan } = require('../scripts/lib/plan');
const { executePlan } = require('../scripts/lib/execute');
const { makeAction } = require('../scripts/lib/analyze/findings');
const { MockAdapter } = require('../scripts/lib/adapters/mock');
const { composeComment, composeTextComment, isDuplicate } = require('../scripts/lib/comments');
const { deepMerge } = require('../scripts/lib/util');

function syncPlan(policies = H.ctx().policies) {
  const s = H.snapshot();
  const r = sync.analyze(s, H.ctx({ policies }));
  return { plan: buildPlan(r.findings, { module: 'sync', policies, snapshot: s, now: H.NOW }), snapshot: s };
}

const finding = (actions, extra = {}) => ({ id: 'X-001', severity: 'high', evidence: ['e'], confidence: 0.9, proposedActions: actions, ...extra });
const stateAct = (id, to, conf = 0.9) => makeAction({ type: 'update_state', workItemId: id, payload: { from: 'Committed', to, expectedRev: 7 }, confidence: conf, reason: 'r', idempotencyKey: `update_state:${id}:${to}` });

test('plan: ids, approval resolution, context', () => {
  const { plan } = syncPlan();
  assert.equal(plan.planId, '20261120T120000Z-sync');
  assert.equal(plan.mode, 'propose');
  assert.ok(plan.actions.length >= 3);
  plan.actions.forEach((a, i) => assert.equal(a.id, `A-${String(i + 1).padStart(3, '0')}`));
  assert.ok(plan.actions.every((a) => a.approval === 'required' && a.findingId && a.idempotencyKey));
  assert.equal(plan.context.projectId, '11111111-1111-1111-1111-111111111111');
  const auto = deepMerge(H.ctx().policies, { approval: { actions: { add_comment: 'auto' } } });
  assert.ok(syncPlan(auto).plan.actions.filter((a) => a.type === 'add_comment').every((a) => a.approval === 'auto'));
});

test('plan: confidence floor, protected states, dedupe, limits', () => {
  const policies = deepMerge(H.ctx().policies, { limits: { maxActionsPerRun: 2, maxCreatesPerRun: 1 } });
  const create = (n) => makeAction({ type: 'create_work_item', payload: { type: 'Task', fields: { 'System.Title': `t${n}` } }, confidence: 0.9, reason: 'r', idempotencyKey: `create:${n}` });
  const plan = buildPlan([finding([stateAct(1, 'Done', 0.5), stateAct(2, 'Removed'), stateAct(3, 'Done'), stateAct(3, 'Done'), create(1), create(2), stateAct(4, 'Done')])],
    { module: 'test', policies, now: H.NOW });
  const reasons = plan.skipped.map((s) => s.reason);
  assert.ok(reasons.some((r) => /below evidence.minConfidenceToPropose/.test(r)));
  assert.ok(reasons.some((r) => /neverTransitionTo/.test(r)));
  assert.ok(reasons.some((r) => /duplicate/.test(r)));
  assert.ok(reasons.some((r) => /maxCreatesPerRun/.test(r)));
  assert.ok(reasons.some((r) => /maxActionsPerRun/.test(r)));
  assert.deepEqual(plan.actions.map((a) => a.idempotencyKey), ['update_state:3:Done', 'create:1']);
  const prot = buildPlan([finding([makeAction({ type: 'update_fields', workItemId: 5, payload: { fields: { 'System.CreatedBy': 'x' } }, confidence: 1, reason: 'r' })])], { module: 't', policies, now: H.NOW });
  assert.equal(prot.actions.length, 0);
});

test('execute: dry-run makes zero writes and does not need an adapter', async () => {
  const { plan, snapshot } = syncPlan();
  const adapter = new MockAdapter(snapshot);
  const res = await executePlan(plan, { adapter, policies: H.ctx().policies, approve: 'all', execute: false, snapshot, logDir: null });
  assert.equal(adapter.writes.length, 0);
  assert.ok(res.results.every((r) => r.status === 'dry-run'));
  const noAdapter = await executePlan(plan, { policies: H.ctx().policies, approve: 'all', execute: false, snapshot, logDir: null });
  assert.ok(noAdapter.results.every((r) => r.status === 'dry-run'));
});

test('execute: only approved actions run; approval=never never runs; auto needs confidence', async () => {
  const { plan, snapshot } = syncPlan();
  const adapter = new MockAdapter(snapshot);
  const first = plan.actions[0].id;
  const res = await executePlan(plan, { adapter, policies: H.ctx().policies, approve: [first], execute: true, snapshot, logDir: null, now: H.NOW });
  assert.equal(res.results.find((r) => r.id === first).status, 'applied');
  assert.ok(res.results.filter((r) => r.id !== first).every((r) => r.status === 'not-approved'));
  const never = deepMerge(H.ctx().policies, { approval: { actions: { add_comment: 'never', update_state: 'auto' } } });
  const p2 = syncPlan(never).plan;
  const a2 = new MockAdapter(snapshot);
  const r2 = await executePlan(p2, { adapter: a2, policies: never, approve: 'all', execute: true, snapshot, logDir: null, now: H.NOW });
  assert.ok(r2.results.filter((r) => r.type === 'add_comment').every((r) => r.status === 'not-approved'));
  const r3 = await executePlan(p2, { adapter: new MockAdapter(snapshot), policies: never, approve: [], execute: true, snapshot, logDir: null, now: H.NOW });
  // update_state actions have confidence 0.9-0.95; auto threshold 0.95
  for (const r of r3.results.filter((x) => x.type === 'update_state')) {
    const a = p2.actions.find((x) => x.id === r.id);
    assert.equal(r.status, a.confidence >= 0.95 ? 'applied' : 'not-approved');
  }
});

test('execute: read-only mode refuses all writes', async () => {
  const { plan, snapshot } = syncPlan();
  const adapter = new MockAdapter(snapshot);
  const ro = deepMerge(H.ctx().policies, { mode: 'read-only' });
  const res = await executePlan(plan, { adapter, policies: ro, approve: 'all', execute: true, snapshot, logDir: null });
  assert.equal(adapter.writes.length, 0);
  assert.ok(res.results.every((r) => r.status === 'skipped' && /read-only/.test(r.detail)));
});

test('execute: rev drift and state drift skip; verified state changes', async () => {
  const { plan, snapshot } = syncPlan();
  const st = plan.actions.find((a) => a.type === 'update_state' && a.workItemId === 101);
  const adapter = new MockAdapter(snapshot);
  adapter.snapshot.workItems.find((w) => w.id === 101).rev = 9;
  const one = { ...plan, actions: [st] };
  const res = await executePlan(one, { adapter, policies: H.ctx().policies, approve: 'all', execute: true, snapshot, logDir: null });
  assert.equal(res.results[0].status, 'skipped');
  assert.match(res.results[0].detail, /rev drift/);
  const a2 = new MockAdapter(snapshot);
  const res2 = await executePlan(one, { adapter: a2, policies: H.ctx().policies, approve: 'all', execute: true, snapshot, logDir: null });
  assert.equal(res2.results[0].status, 'applied');
  assert.equal(res2.results[0].verified, true);
  assert.equal(a2.snapshot.workItems.find((w) => w.id === 101).state, 'Done');
});

test('execute: never writes unverified or protected states', async () => {
  const s = H.snapshot();
  const plan = { planId: 'p', actions: [{ ...stateAct(101, 'Shipped'), id: 'A-001', approval: 'required' }, { ...stateAct(101, 'Removed'), id: 'A-002', approval: 'required' }] };
  const adapter = new MockAdapter(s);
  const res = await executePlan(plan, { adapter, policies: H.ctx().policies, approve: 'all', execute: true, snapshot: s, logDir: null });
  assert.match(res.results[0].detail, /not a verified state/);
  assert.match(res.results[1].detail, /neverTransitionTo/);
  assert.equal(adapter.writes.length, 0);
});

test('execute: comment dedupe, failure isolation, log written', async () => {
  const { plan, snapshot } = syncPlan();
  const comments = plan.actions.filter((a) => a.type === 'add_comment');
  const adapter = new MockAdapter(snapshot, { failOn: [`addComment:${comments[0].workItemId}`] });
  const dir = H.tmpDir();
  const p = { ...plan, actions: comments };
  const res = await executePlan(p, { adapter, policies: H.ctx().policies, approve: 'all', execute: true, snapshot, logDir: dir, now: H.NOW });
  assert.equal(res.results[0].status, 'failed');
  assert.ok(res.results.slice(1).every((r) => r.status === 'applied' && r.verified === true));
  const again = await executePlan(p, { adapter, policies: H.ctx().policies, approve: 'all', execute: true, snapshot, logDir: dir, now: H.NOW });
  assert.ok(again.results.slice(1).every((r) => r.status === 'skipped' && /duplicate/.test(r.detail)));
  const lines = fs.readFileSync(path.join(dir, 'actions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, comments.length * 2);
  assert.ok(lines.every((l) => l.planId && l.status && l.ts));
});

test('execute: add_link and update_wiki with drift checks', async () => {
  const s = H.snapshot();
  const link = { ...makeAction({ type: 'add_link', workItemId: 102, payload: { kind: 'pullRequest', prId: 43 }, confidence: 0.9, reason: 'r' }), id: 'A-001', approval: 'required' };
  const wikiOk = { ...makeAction({ type: 'update_wiki', payload: { path: '/Setup', content: '# Setup\nupdated', eTag: '"setup-1"', summary: 's' }, confidence: 1, reason: 'r' }), id: 'A-002', approval: 'required' };
  const wikiDrift = { ...makeAction({ type: 'update_wiki', payload: { path: '/API', content: '# API\nx', eTag: '"old"', summary: 's' }, confidence: 1, reason: 'r' }), id: 'A-003', approval: 'required' };
  const adapter = new MockAdapter(s);
  const res = await executePlan({ planId: 'p', context: { projectId: 'p1', repositoryId: 'r1' }, actions: [link, wikiOk, wikiDrift] },
    { adapter, policies: H.ctx().policies, approve: 'all', execute: true, snapshot: s, logDir: null });
  assert.deepEqual(res.results.map((r) => r.status), ['applied', 'applied', 'skipped']);
  assert.equal(res.results[0].verified, true);
  assert.equal(res.results[1].verified, true);
  assert.match(res.results[2].detail, /eTag drift/);
  const twice = await executePlan({ planId: 'p', context: {}, actions: [link] }, { adapter, policies: H.ctx().policies, approve: 'all', execute: true, snapshot: s, logDir: null });
  assert.match(twice.results[0].detail, /already exists/);
});

test('execute: update_wiki creates a page that does not exist yet', async () => {
  const s = H.snapshot();
  const content = '# Sprint 5\n\n## Sprint Goal\nUsers can raise an RFI from the asset page.';
  const create = { ...makeAction({ type: 'update_wiki', payload: { path: '/Sprints/Sprint 5', content, summary: 's' }, confidence: 1, reason: 'r' }), id: 'A-001', approval: 'required' };
  const stale = { ...makeAction({ type: 'update_wiki', payload: { path: '/Sprints/Sprint 9', content, eTag: '"gone"', summary: 's' }, confidence: 1, reason: 'r' }), id: 'A-002', approval: 'required' };
  const adapter = new MockAdapter(s);
  const res = await executePlan({ planId: 'p', context: {}, actions: [create, stale] },
    { adapter, policies: H.ctx().policies, approve: 'all', execute: true, snapshot: s, logDir: null });
  assert.deepEqual(res.results.map((r) => r.status), ['applied', 'skipped']);
  assert.equal(res.results[0].verified, true);
  assert.match(res.results[0].detail, /created wiki page \/Sprints\/Sprint 5/);
  assert.match(res.results[1].detail, /no longer exists/);
  assert.equal((await adapter.getWikiPage('/Sprints/Sprint 5')).content, content);
});

test('comments: composition and dedupe', () => {
  const s = H.snapshot();
  const prs = [{ id: 42, title: 'Password reset', description: '- Adds the reset e-mail\n\nRelated work items: #101', status: 'completed', targetBranch: 'main', closedDate: '2026-11-19T09:00:00Z', url: 'https://example/pr/42' }];
  const commits = [
    { sha: 'b'.repeat(40), subject: 'feat(auth): add POST /v1/password-reset', body: 'Sends a one-time link valid for 30 minutes.\n\nRefs: AB#101', author: 'Dev A', date: '2026-11-18T00:00:00Z', onDefault: true },
    { sha: 'c'.repeat(40), subject: 'AB#101 Store the token hash', author: 'Dev A', date: '2026-11-18T00:00:00Z', onDefault: true },
    { sha: 'a'.repeat(40), subject: 'wip <script>', author: 'Dev A', date: '2026-11-18T00:00:00Z', onDefault: false },
  ];
  const { html, ref } = composeComment({ kind: 'completed', workItem: { id: 101 }, prs, commits, meta: s.meta });
  // Says what the code does, from commit subject + body, without the conventional prefix, ticket IDs or trailers.
  assert.match(html, /What was implemented/);
  assert.match(html, /<li>Add POST \/v1\/password-reset<\/li>/);
  assert.match(html, /Sends a one-time link valid for 30 minutes\./);
  assert.match(html, /<li>Store the token hash<\/li>/);
  assert.match(html, /Still in progress/);
  assert.doesNotMatch(html, /AB#101/);
  // No PR / merge / SHA bookkeeping: the ticket's Development links show that.
  assert.doesNotMatch(html, /merged into|!42|a{7}|b{7}|Dev A/);
  assert.doesNotMatch(html, /<script>/);
  // A PR's own description is used only when none of its commits are in the evidence.
  const prOnly = composeComment({ kind: 'completed', workItem: { id: 101 }, prs, commits: [], meta: s.meta }).html;
  assert.match(prOnly, /<li>Password reset<\/li>/);
  assert.match(prOnly, /Adds the reset e-mail/);
  assert.doesNotMatch(prOnly, /Related work items/);
  assert.match(html, new RegExp(`SAGE ref ${ref}`));
  const policies = H.ctx().policies;
  assert.equal(isDuplicate(html, [{ id: 1, text: `<p>old</p><p>SAGE ref ${ref}</p>`, createdDate: '2020-01-01T00:00:00Z' }], policies, H.NOW).duplicate, true);
  const plainA = composeTextComment(5, 'Deployment to staging finished for the export feature today').html;
  const similar = [{ id: 2, text: '<p>Deployment to staging finished for the export feature today</p>', createdDate: '2026-11-19T00:00:00Z' }];
  assert.equal(isDuplicate(plainA, similar, policies, H.NOW).duplicate, true);
  assert.equal(isDuplicate(plainA, [{ ...similar[0], createdDate: '2026-10-01T00:00:00Z' }], policies, H.NOW).duplicate, false);
  assert.equal(isDuplicate(plainA, [{ id: 3, text: 'something unrelated entirely', createdDate: '2026-11-19T00:00:00Z' }], policies, H.NOW).duplicate, false);
});
