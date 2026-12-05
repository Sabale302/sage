'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { AzureDevOpsAdapter, normalizeBuild } = require('../scripts/lib/adapters/azure-devops');
const { HttpTransport } = require('../scripts/lib/adapters/transports');
const { MockAdapter } = require('../scripts/lib/adapters/mock');
const { collectSnapshot } = require('../scripts/lib/collect/snapshot');
const pipelines = require('../scripts/lib/analyze/pipelines');
const { buildPlan } = require('../scripts/lib/plan');
const { executePlan } = require('../scripts/lib/execute');
const { makeAction } = require('../scripts/lib/analyze/findings');
const { render } = require('../scripts/lib/report');
const { createFakeFetch } = require('./mocks/fake-fetch');
const H = require('./mocks/helpers');
const { deepMerge } = require('../scripts/lib/util');

const ORG = 'https://dev.azure.com/example-org';
const SAGE = path.join(H.ROOT, 'scripts', 'sage.js');
const cfg = () => deepMerge(H.ctx().config, { git: { repoPath: H.tmpDir('sage-nogit-') } });
const adapterWith = (routes) => {
  const fetch = createFakeFetch(routes);
  const transport = new HttpTransport({ kind: 'pat', authHeader: 'Basic dGVzdA==', fetchImpl: fetch });
  return { adapter: new AzureDevOpsAdapter({ transport, config: cfg() }), fetch };
};

// ---------- fixtures (fictional) ----------
const DEF = { 1: 'CI', 2: 'Nightly', 3: 'Lint', 4: 'Perf' };
const sha = (n) => n.toString(16).padStart(40, 'a');
const MAIN = 'refs/heads/main';
/** run(id, definitionId, ref, result|null, finish ISO, {minutes, sha, workItemIds, failedSteps, status, queueTime, prId}) */
function run(id, definitionId, ref, result, finish, x = {}) {
  const fin = finish ? new Date(finish) : null;
  const start = fin ? new Date(fin.getTime() - (x.minutes || 10) * 60000) : null;
  const pr = ref.match(/^refs\/pull\/(\d+)\/merge$/);
  return { id, buildNumber: `2026.${id}`, definitionId, definitionName: DEF[definitionId], status: x.status || (result ? 'completed' : 'inProgress'), result: result || null,
    reason: 'individualCI', sourceBranch: ref, branch: ref.replace(/^refs\/heads\//, ''), sourceVersion: x.sha || sha(id), prId: x.prId ?? (pr ? Number(pr[1]) : null),
    requestedFor: x.requestedFor || 'Alex Doe', queueTime: x.queueTime || (start ? start.toISOString() : null), startTime: start ? start.toISOString() : null,
    finishTime: fin ? fin.toISOString() : null, durationMinutes: fin ? x.minutes || 10 : null, url: `${ORG}/Example/_build/results?buildId=${id}`,
    workItemIds: x.workItemIds || [], failedSteps: x.failedSteps || (result === 'failed' ? [{ name: 'Run tests', type: 'Task', result: 'failed', errorCount: 1, issues: ['3 tests failed'] }] : []) };
}
const definitions = () => Object.entries(DEF).map(([id, name]) => ({ id: Number(id), name, path: '\\', queueStatus: 'enabled' }));
function pipelineRuns() {
  const perf = [];
  for (let i = 0; i < 10; i++) perf.push(run(80 + i, 4, MAIN, 'succeeded', `2026-11-${String(10 + i).padStart(2, '0')}T12:00:00Z`, { minutes: i < 5 ? 10 : 20 }));
  return [
    // CI: main broken 3 in a row after a green run.
    run(12, 1, MAIN, 'succeeded', '2026-11-19T10:00:00Z'),
    run(13, 1, MAIN, 'failed', '2026-11-19T20:00:00Z'),
    run(14, 1, MAIN, 'failed', '2026-11-20T08:00:00Z'),
    run(15, 1, MAIN, 'failed', '2026-11-20T10:00:00Z', { workItemIds: [101], requestedFor: 'Sam Lee' }),
    // CI: feature branch failing 3 times.
    run(21, 1, 'refs/heads/feature/102-avatar', 'failed', '2026-11-18T10:00:00Z', { workItemIds: [102] }),
    run(22, 1, 'refs/heads/feature/102-avatar', 'failed', '2026-11-18T11:00:00Z'),
    run(23, 1, 'refs/heads/feature/102-avatar', 'failed', '2026-11-18T12:00:00Z'),
    // CI: feature branch failing only twice (no finding).
    run(24, 1, 'refs/heads/feature/113-x', 'failed', '2026-11-18T10:00:00Z'),
    run(25, 1, 'refs/heads/feature/113-x', 'failed', '2026-11-18T11:00:00Z'),
    // PR builds: PR 43 failing, PR 44 fixed by a newer green run.
    run(31, 1, 'refs/pull/43/merge', 'failed', '2026-11-20T09:00:00Z'),
    run(32, 1, 'refs/pull/44/merge', 'failed', '2026-11-19T09:00:00Z'),
    run(33, 1, 'refs/pull/44/merge', 'succeeded', '2026-11-19T11:00:00Z'),
    // Nightly: newest main run failed on a commit that also passed -> flaky + re-run action.
    run(40, 2, MAIN, 'succeeded', '2026-11-19T06:00:00Z', { sha: sha(4000) }),
    run(41, 2, MAIN, 'failed', '2026-11-20T06:00:00Z', { sha: sha(4000) }),
    // Lint: flaky in the past, main green now; newest run canceled (ignored).
    run(51, 3, MAIN, 'failed', '2026-11-18T06:00:00Z', { sha: sha(5000) }),
    run(52, 3, MAIN, 'succeeded', '2026-11-18T08:00:00Z', { sha: sha(5000) }),
    run(53, 3, MAIN, 'canceled', '2026-11-20T08:00:00Z'),
    // Done item 104 whose newest linked run failed; done item 112 whose linked run passed.
    run(61, 3, 'refs/heads/feature/104-x', 'failed', '2026-11-17T08:00:00Z', { workItemIds: [104] }),
    run(62, 3, 'refs/heads/feature/112-x', 'succeeded', '2026-11-17T08:00:00Z', { workItemIds: [112] }),
    // Stuck run (queued 10h ago) and a fresh one (1h ago).
    run(70, 1, MAIN, null, null, { queueTime: '2026-11-20T02:00:00Z' }),
    run(71, 1, 'refs/heads/feature/113-x', null, null, { queueTime: '2026-11-20T11:00:00Z', status: 'notStarted' }),
    ...perf,
  ];
}
const withPipelines = (runs = pipelineRuns(), extra = {}) => ({ ...H.snapshot(), pipelines: { available: true, definitions: definitions(), runs, ...extra } });
const analyzeWith = (snap) => pipelines.analyze(snap, H.ctx());
const byRule = (r, rule) => r.findings.filter((f) => f.rule === rule);

// ---------- adapter ----------
test('pipelines adapter: listBuilds URL + normalization (prId, display names, duration)', async () => {
  const raw = [
    { id: 15, buildNumber: '20261120.3', definition: { id: 1, name: 'CI' }, status: 'completed', result: 'failed', reason: 'pullRequest', sourceBranch: 'refs/heads/feature/x',
      sourceVersion: 'abc1234', triggerInfo: { 'pr.number': '42' }, requestedFor: { displayName: 'Alex Doe', uniqueName: 'alex@example.invalid' },
      queueTime: '2026-11-20T09:58:00Z', startTime: '2026-11-20T10:00:00Z', finishTime: '2026-11-20T10:07:30Z' },
    { id: 16, definition: { id: 1, name: 'CI' }, status: 'inProgress', sourceBranch: 'refs/pull/7/merge', requestedFor: { displayName: 'Sam Lee', uniqueName: 'sam@example.invalid' } },
  ];
  const { adapter, fetch } = adapterWith([{ method: 'GET', match: /\/_apis\/build\/builds\?/, json: { value: raw } }]);
  const runs = await adapter.listBuilds({ minTime: '2026-11-06T12:00:00.000Z', top: 50, definitionIds: [1, 2], branchName: MAIN });
  const u = new URL(fetch.calls[0].url);
  assert.equal(u.origin + u.pathname, `${ORG}/Example/_apis/build/builds`);
  assert.equal(u.searchParams.get('minTime'), '2026-11-06T12:00:00.000Z');
  assert.equal(u.searchParams.get('$top'), '50');
  assert.equal(u.searchParams.get('queryOrder'), 'queueTimeDescending');
  assert.equal(u.searchParams.get('definitions'), '1,2');
  assert.equal(u.searchParams.get('branchName'), MAIN);
  assert.equal(u.searchParams.get('api-version'), '7.1');
  assert.equal(runs[0].prId, 42);
  assert.equal(runs[0].branch, 'feature/x');
  assert.equal(runs[0].sourceBranch, 'refs/heads/feature/x');
  assert.equal(runs[0].durationMinutes, 7.5);
  assert.equal(runs[0].requestedFor, 'Alex Doe');
  assert.equal(runs[0].url, `${ORG}/Example/_build/results?buildId=15`);
  assert.deepEqual([runs[0].workItemIds, runs[0].failedSteps], [[], []]);
  assert.equal(runs[1].prId, 7);
  assert.equal(runs[1].durationMinutes, null);
  assert.equal(runs[1].result, null);
  assert.doesNotMatch(JSON.stringify(runs), /@example/);
  assert.equal(normalizeBuild({ id: 1, sourceBranch: MAIN }).prId, null);
});

test('pipelines adapter: definitions, timeline keeps failed records, work items, queueBuild POST body', async () => {
  const { adapter, fetch } = adapterWith([
    { method: 'GET', match: /\/_apis\/build\/definitions\?/, json: { value: [{ id: 1, name: 'CI', path: '\\', queueStatus: 'enabled', extra: 'x' }] } },
    { method: 'GET', match: /\/builds\/15\/timeline/, json: { records: [
      { name: 'Build', type: 'Stage', result: 'failed', errorCount: 1, issues: [] },
      { name: 'Run tests', type: 'Task', result: 'failed', errorCount: 4, issues: [{ type: 'warning', message: 'w' }, ...[1, 2, 3, 4].map((i) => ({ type: 'error', message: `error ${i} by dev@example.invalid ${'x'.repeat(400)}` }))] },
      { name: 'Checkout', type: 'Task', result: 'succeeded', issues: [] },
    ] } },
    { method: 'GET', match: /\/builds\/15\/workitems/, json: { value: [{ id: '101' }, { id: '104' }] } },
    { method: 'POST', match: /\/_apis\/build\/builds\?/, json: { id: 99, buildNumber: '20261120.9', definition: { id: 1, name: 'CI' }, status: 'notStarted', sourceBranch: MAIN } },
  ]);
  assert.deepEqual(await adapter.listPipelines({ top: 5 }), [{ id: 1, name: 'CI', path: '\\', queueStatus: 'enabled' }]);
  assert.match(fetch.calls[0].url, /build\/definitions\?%24top=5&api-version=7\.1$/);
  const tl = await adapter.getBuildTimeline(15);
  assert.deepEqual(tl.map((r) => [r.name, r.type]), [['Build', 'Stage'], ['Run tests', 'Task']]);
  assert.equal(tl[1].issues.length, 3);
  assert.ok(tl[1].issues.every((i) => i.length <= 300 && !/@example/.test(i)));
  assert.deepEqual(await adapter.getBuildWorkItemIds(15), [101, 104]);
  const queued = await adapter.queueBuild({ definitionId: 1, sourceBranch: MAIN, sourceVersion: 'abc1234' });
  const post = fetch.calls.find((c) => c.method === 'POST');
  assert.match(post.url, /\/Example\/_apis\/build\/builds\?api-version=7\.1$/);
  assert.deepEqual(post.json, { definition: { id: 1 }, sourceBranch: MAIN, sourceVersion: 'abc1234' });
  assert.equal(queued.id, 99);
  assert.equal(queued.status, 'notStarted');
  await adapter.queueBuild({ definitionId: 1, sourceBranch: MAIN });
  assert.deepEqual(fetch.calls.filter((c) => c.method === 'POST')[1].json, { definition: { id: 1 }, sourceBranch: MAIN });
});

// ---------- collection ----------
const buildRoutes = (buildsRoute) => [
  { match: /\/_apis\/build\/definitions\?/, json: { value: [{ id: 1, name: 'CI' }, { id: 2, name: 'Nightly' }] } },
  { match: /\/builds\/\d+\/timeline/, json: { records: [{ name: 'Run tests', type: 'Task', result: 'failed', errorCount: 1, issues: [{ type: 'error', message: 'boom' }] }] } },
  { match: /\/builds\/15\/workitems/, json: { value: [{ id: '101' }] } },
  { match: /\/builds\/\d+\/workitems/, json: { value: [] } },
  buildsRoute || { match: /\/_apis\/build\/builds\?/, json: { value: [
    { id: 15, buildNumber: '2026.15', definition: { id: 1, name: 'CI' }, status: 'completed', result: 'failed', sourceBranch: MAIN, finishTime: '2026-11-20T10:00:00Z' },
    { id: 14, buildNumber: '2026.14', definition: { id: 2, name: 'Nightly' }, status: 'completed', result: 'succeeded', sourceBranch: MAIN, finishTime: '2026-11-20T08:00:00Z' },
  ] } },
];

test('collect: live fake API fills snapshot.pipelines; timeline only for failed runs; read-only', async () => {
  const { adapter, fetch } = adapterWith(buildRoutes());
  const snap = await collectSnapshot({ config: cfg(), policies: H.ctx().policies, adapter, method: 'pat', now: H.NOW, opts: { history: 0 } });
  assert.equal(snap.pipelines.available, true);
  assert.equal(snap.pipelines.definitions.length, 2);
  assert.equal(snap.pipelines.runs.length, 2);
  assert.equal(snap.pipelines.truncated, false);
  const failed = snap.pipelines.runs.find((r) => r.id === 15);
  assert.deepEqual(failed.failedSteps[0].issues, ['boom']);
  assert.deepEqual(failed.workItemIds, [101]);
  assert.deepEqual(snap.pipelines.runs.find((r) => r.id === 14).failedSteps, []);
  const timelineCalls = fetch.calls.filter((c) => /\/timeline/.test(c.url)).map((c) => c.url);
  assert.equal(timelineCalls.length, 1);
  assert.match(timelineCalls[0], /builds\/15\/timeline/);
  const list = new URL(fetch.calls.find((c) => /\/_apis\/build\/builds\?/.test(c.url)).url);
  assert.equal(list.searchParams.get('minTime'), '2026-11-06T12:00:00.000Z');
  assert.equal(list.searchParams.get('$top'), '200');
  assert.equal(list.searchParams.get('definitions'), null);
  assert.ok(fetch.calls.every((c) => !(c.method === 'POST' && /build/.test(c.url))), 'collection never queues a run');
});

test('collect: configured definitions filter by name or id; --days widens the window over config', async () => {
  const { adapter, fetch } = adapterWith(buildRoutes());
  const config = deepMerge(cfg(), { azureDevOps: { pipelines: { definitions: ['nightly', 'Missing'], lookbackDays: 7 } } });
  const snap = await collectSnapshot({ config, policies: H.ctx().policies, adapter, method: 'pat', now: H.NOW, opts: { history: 0, days: 30 } });
  assert.deepEqual(snap.pipelines.definitions.map((d) => d.name), ['Nightly']);
  assert.deepEqual(snap.pipelines.runs.map((r) => r.id), [14]);
  const list = new URL(fetch.calls.find((c) => /\/_apis\/build\/builds\?/.test(c.url)).url);
  assert.equal(list.searchParams.get('definitions'), '2');
  assert.equal(list.searchParams.get('minTime'), '2026-10-21T12:00:00.000Z');
  assert.ok(snap.meta.warnings.some((w) => /not found .*Missing/.test(w)));
});

test('collect: 403 on builds becomes a warning and available=false; --no-pipelines skips with a warning', async () => {
  const { adapter } = adapterWith(buildRoutes({ match: /\/_apis\/build\/builds\?/, status: 403, json: { message: 'TF400813: no Build Read permission' } }));
  const snap = await collectSnapshot({ config: cfg(), policies: H.ctx().policies, adapter, method: 'pat', now: H.NOW, opts: { history: 0 } });
  assert.equal(snap.pipelines.available, false);
  assert.deepEqual(snap.pipelines.runs, []);
  assert.ok(snap.meta.warnings.some((w) => /^pipeline runs: .*HTTP 403/.test(w)));
  const { adapter: a2, fetch } = adapterWith(buildRoutes());
  const skipped = await collectSnapshot({ config: cfg(), policies: H.ctx().policies, adapter: a2, method: 'pat', now: H.NOW, opts: { history: 0, pipelines: false } });
  assert.equal(skipped.pipelines.available, false);
  assert.ok(skipped.meta.warnings.includes('pipelines skipped (--no-pipelines)'));
  assert.ok(!fetch.calls.some((c) => /_apis\/build\//.test(c.url)));
});

// ---------- analyzer ----------
test('pipelines analyzer: missing data -> gap and no findings', () => {
  const r = analyzeWith(H.snapshot());
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.gaps, ['Azure Pipelines data unavailable — CI checks not performed']);
  const r2 = analyzeWith({ ...H.snapshot(), pipelines: { available: false, definitions: [], runs: [] } });
  assert.equal(r2.findings.length, 0);
  assert.equal(r2.gaps.length, 1);
});

test('pipelines analyzer: default-branch-broken folds the fail streak; green or canceled-newest main is not broken', () => {
  const r = analyzeWith(withPipelines());
  const broken = byRule(r, 'default-branch-broken');
  assert.deepEqual(broken.map((f) => f.data.definitionId).sort(), [1, 2]);
  const ci = broken.find((f) => f.data.definitionId === 1);
  assert.equal(ci.severity, 'critical');
  assert.equal(ci.confidence, 1);
  assert.deepEqual(ci.workItemIds, [101]);
  assert.equal(ci.data.streak, 3);
  assert.ok(ci.evidence.some((e) => /run 2026\.15 failed on main .*Sam Lee/.test(e)));
  assert.ok(ci.evidence.some((e) => /3 failed runs in a row/.test(e)));
  assert.ok(ci.evidence.some((e) => /failed steps: Run tests/.test(e)));
  assert.ok(ci.evidence.some((e) => /first error: 3 tests failed/.test(e)));
  assert.match(ci.recommendation, /Sam Lee/);
  assert.equal(byRule(r, 'pipeline-failing-repeatedly').filter((f) => f.data.branch === MAIN).length, 0, 'main streak is not double-reported');
  // Nightly: same commit also passed -> lower confidence, re-run first.
  const nightly = broken.find((f) => f.data.definitionId === 2);
  assert.equal(nightly.confidence, 0.6);
  assert.match(nightly.recommendation, /Re-run/);
  // Lint (newest canceled, then green) and Perf (green) are not broken.
  assert.ok(!broken.some((f) => [3, 4].includes(f.data.definitionId)));
});

test('pipelines analyzer: pipeline-failing-repeatedly needs the streak threshold', () => {
  const r = analyzeWith(withPipelines());
  const rep = byRule(r, 'pipeline-failing-repeatedly');
  assert.deepEqual(rep.map((f) => f.data.branch), ['refs/heads/feature/102-avatar']);
  assert.equal(rep[0].severity, 'high');
  assert.deepEqual(rep[0].workItemIds, [102]);
  assert.ok(!rep.some((f) => /pull/.test(f.data.branch)), 'PR merge refs are left to pr-build-failing');
  const policies = deepMerge(H.ctx().policies, { thresholds: { pipelineFailStreak: 2 } });
  const r2 = pipelines.analyze(withPipelines(), H.ctx({ policies }));
  assert.ok(byRule(r2, 'pipeline-failing-repeatedly').some((f) => f.data.branch === 'refs/heads/feature/113-x'));
});

test('pipelines analyzer: flaky-pipeline proposes a re-run only for a flaky newest main failure', () => {
  const r = analyzeWith(withPipelines());
  const flaky = byRule(r, 'flaky-pipeline');
  assert.deepEqual(flaky.map((f) => f.data.definitionId).sort(), [2, 3]);
  const nightly = flaky.find((f) => f.data.definitionId === 2);
  assert.equal(nightly.severity, 'medium');
  assert.ok(nightly.evidence.some((e) => /failed 2026\.41; passed 2026\.40/.test(e)));
  assert.equal(nightly.proposedActions.length, 1);
  const a = nightly.proposedActions[0];
  assert.equal(a.type, 'queue_pipeline_run');
  assert.deepEqual(a.payload, { definitionId: 2, definitionName: 'Nightly', sourceBranch: MAIN, sourceVersion: sha(4000) });
  assert.equal(a.confidence, 0.8);
  assert.match(a.reason, /likely flaky; re-run/);
  assert.equal(flaky.find((f) => f.data.definitionId === 3).proposedActions.length, 0, 'main is green now: no re-run');
  // Different commits failing and passing are not flaky.
  const r2 = analyzeWith(withPipelines([run(1, 1, MAIN, 'succeeded', '2026-11-19T10:00:00Z'), run(2, 1, MAIN, 'failed', '2026-11-20T10:00:00Z')]));
  assert.equal(byRule(r2, 'flaky-pipeline').length, 0);
  // The plan carries the action with approval required.
  const plan = buildPlan(r.findings, { module: 'pipelines', policies: H.ctx().policies, snapshot: withPipelines(), now: H.NOW });
  assert.deepEqual(plan.actions.map((x) => [x.type, x.approval]), [['queue_pipeline_run', 'required']]);
  assert.equal(plan.skipped.length, 0);
});

test('pipelines analyzer: pr-build-failing for active PRs whose newest PR run failed', () => {
  const r = analyzeWith(withPipelines());
  const prs = byRule(r, 'pr-build-failing');
  assert.deepEqual(prs.map((f) => f.data.prId), [43]);
  assert.equal(prs[0].severity, 'high');
  assert.deepEqual(prs[0].workItemIds, []);
  assert.ok(prs[0].evidence.some((e) => /CI: run 2026\.31 failed/.test(e)));
  assert.ok(prs[0].evidence.some((e) => /PR author: Dev B/.test(e)));
  // PR 45 is abandoned: a failing run there is ignored.
  const r2 = analyzeWith(withPipelines([run(9, 1, 'refs/pull/45/merge', 'failed', '2026-11-20T10:00:00Z')]));
  assert.equal(byRule(r2, 'pr-build-failing').length, 0);
});

test('pipelines analyzer: pr-build-missing when every PR run of a pipeline was canceled', () => {
  const PR43 = 'refs/pull/43/merge';
  const PR44 = 'refs/pull/44/merge';
  assert.equal(byRule(analyzeWith(withPipelines()), 'pr-build-missing').length, 0, 'base fixture has no canceled-only PR');
  // PR 43: only a canceled run. PR 44: CI canceled, Lint passed -> CI is still missing (per pipeline).
  const r = analyzeWith(withPipelines([
    run(1, 1, PR43, 'canceled', '2026-11-20T09:00:00Z'),
    run(2, 1, PR44, 'canceled', '2026-11-20T09:00:00Z'), run(3, 3, PR44, 'succeeded', '2026-11-20T09:30:00Z'),
    run(4, 1, 'refs/pull/45/merge', 'canceled', '2026-11-20T09:00:00Z'), // abandoned PR: ignored
  ]));
  const miss = byRule(r, 'pr-build-missing');
  assert.deepEqual(miss.map((f) => f.data.prId), [43, 44]);
  assert.equal(miss[0].severity, 'high');
  assert.deepEqual(miss[1].data.definitionIds, [1]);
  assert.ok(miss[0].evidence.some((e) => /^CI: every run was canceled \(run 2026\.1 at .*\) — no pass or fail result$/.test(e)));
  assert.ok(miss[0].evidence.some((e) => /PR author: Dev B/.test(e)));
  assert.match(miss[0].recommendation, /queue the PR build again; do not approve or merge/);
  assert.equal(miss[0].proposedActions.length, 0, 'SAGE does not queue PR builds itself');
  assert.equal(byRule(r, 'pr-build-failing').length, 0);
  // No finding: canceled then running; canceled then a newer pass; no runs at all.
  for (const runs of [[run(1, 1, PR43, 'canceled', '2026-11-20T09:00:00Z'), run(2, 1, PR43, null, null, { queueTime: '2026-11-20T11:00:00Z' })],
    [run(1, 1, PR43, 'canceled', '2026-11-20T09:00:00Z'), run(2, 1, PR43, 'succeeded', '2026-11-20T10:00:00Z')], []]) {
    assert.equal(byRule(analyzeWith(withPipelines(runs)), 'pr-build-missing').length, 0);
  }
  // Canceled then a newer failure: pr-build-failing only.
  const r2 = analyzeWith(withPipelines([run(1, 1, PR43, 'canceled', '2026-11-20T09:00:00Z'), run(2, 1, PR43, 'failed', '2026-11-20T10:00:00Z')]));
  assert.equal(byRule(r2, 'pr-build-missing').length, 0);
  assert.deepEqual(byRule(r2, 'pr-build-failing').map((f) => f.data.prId), [43]);
  // Pulse counts it and repeats it (high).
  const pulse = require('../scripts/lib/analyze/pulse');
  const p = pulse.analyze(withPipelines([run(1, 1, PR43, 'canceled', '2026-11-20T09:00:00Z')]), H.ctx());
  assert.equal(p.metrics.ci.prsWithoutBuild, 1);
  assert.ok(p.findings.some((f) => f.rule === 'pr-build-missing'));
  assert.match(render({ module: 'pulse', snapshot: H.snapshot(), result: p, now: H.NOW }), /1 PR\(s\) with no completed build/);
});

test('pipelines analyzer: done-with-failing-build, stuck-run, pipeline-slowdown', () => {
  const r = analyzeWith(withPipelines());
  const done = byRule(r, 'done-with-failing-build');
  assert.deepEqual(done.map((f) => f.workItemIds[0]), [104]);
  assert.match(done[0].recommendation, /Dev A/);
  const stuck = byRule(r, 'stuck-run');
  assert.deepEqual(stuck.map((f) => f.data.runId), [70]);
  assert.match(stuck[0].title, /inProgress for 10h/);
  const slow = byRule(r, 'pipeline-slowdown');
  assert.equal(slow.length, 1);
  assert.equal(slow[0].severity, 'low');
  assert.match(slow[0].title, /Perf on main got slower \(10 → 20 min\)/);
  // Fewer than 10 green runs: silently skipped.
  const nine = pipelineRuns().filter((x) => x.id !== 80);
  assert.equal(byRule(analyzeWith(withPipelines(nine)), 'pipeline-slowdown').length, 0);
  // A newer green linked run clears done-with-failing-build.
  const fixed = [...pipelineRuns(), run(63, 3, 'refs/heads/feature/104-x', 'succeeded', '2026-11-18T08:00:00Z', { workItemIds: [104] })];
  assert.equal(byRule(analyzeWith(withPipelines(fixed)), 'done-with-failing-build').length, 0);
});

test('pipelines analyzer: metrics pass rate and gaps for truncated data', () => {
  const runs = [run(1, 1, MAIN, 'succeeded', '2026-11-19T01:00:00Z'), run(2, 1, MAIN, 'succeeded', '2026-11-19T02:00:00Z'),
    run(3, 1, MAIN, 'partiallySucceeded', '2026-11-19T03:00:00Z', { minutes: 30 }), run(4, 1, MAIN, 'failed', '2026-11-19T04:00:00Z'),
    run(5, 1, MAIN, 'canceled', '2026-11-19T05:00:00Z'), run(6, 1, MAIN, null, null, { queueTime: '2026-11-20T11:30:00Z' })];
  const r = analyzeWith(withPipelines(runs, { truncated: true, timelinesLimited: true }));
  assert.deepEqual(r.metrics.totals, { runs: 6, succeeded: 3, failed: 1, canceled: 1, inProgress: 1, passRate: 75 });
  assert.equal(r.metrics.defaultBranch, 'main');
  const ci = r.metrics.definitions.find((d) => d.id === 1);
  assert.equal(ci.passRate, 75);
  assert.equal(ci.failed, 1);
  assert.equal(ci.medianDurationMinutes, 10);
  assert.equal(ci.lastDefaultBranchResult, 'failed');
  assert.equal(ci.lastRunUrl, `${ORG}/Example/_build/results?buildId=6`);
  assert.equal(r.metrics.definitions.find((d) => d.id === 2).passRate, null, 'definitions without runs are listed with n/a');
  assert.ok(r.gaps.some((g) => /capped/.test(g)));
  assert.ok(r.gaps.some((g) => /maxTimelines/.test(g)));
  const md = render({ module: 'pipelines', snapshot: withPipelines(runs), result: r, now: H.NOW });
  assert.match(md, /# SAGE CI Pipelines/);
  assert.match(md, /\| CI \| 6 \| 75% \| 1 \| 10 \| failed \|/);
  assert.match(md, /pass rate 75%/);
});

// ---------- audit + pulse ----------
test('audit includes CI findings (re-numbered AUD, sourceModule pipelines, re-run action kept)', () => {
  const audit = require('../scripts/lib/analyze/audit');
  const r = audit.analyze(withPipelines(), H.ctx());
  const ci = r.findings.filter((f) => f.sourceModule === 'pipelines');
  for (const rule of ['default-branch-broken', 'pipeline-failing-repeatedly', 'flaky-pipeline', 'pr-build-failing', 'done-with-failing-build', 'stuck-run', 'pipeline-slowdown']) {
    assert.ok(ci.some((f) => f.rule === rule), rule);
  }
  assert.equal(ci.filter((f) => f.rule === 'default-branch-broken').length, 2, 'two pipelines broken on main stay two findings');
  assert.ok(ci.every((f) => /^AUD-\d{3}$/.test(f.id) && f.module === 'audit'));
  assert.equal(r.findings[0].rule, 'default-branch-broken', 'critical CI findings sort first');
  const rerun = ci.find((f) => f.rule === 'flaky-pipeline' && f.proposedActions.length);
  assert.equal(rerun.proposedActions[0].type, 'queue_pipeline_run');
  assert.equal(rerun.proposedActions[0].findingId, rerun.id);
  assert.deepEqual(r.metrics.pipelines.totals, analyzeWith(withPipelines()).metrics.totals);
  const md = render({ module: 'audit', snapshot: withPipelines(), result: r, now: H.NOW });
  assert.match(md, /- \*\*pipelines:\*\* runs=\d+, passed=\d+, failed=\d+, .*failingOnDefaultBranch\(main\)=2/);
  // No pipelines data: no CI findings, one gap.
  const r2 = audit.analyze(H.snapshot(), H.ctx());
  assert.equal(r2.findings.filter((f) => f.sourceModule === 'pipelines').length, 0);
  assert.ok(r2.gaps.includes('Azure Pipelines data unavailable — CI checks not performed'));
});

test('pulse: CI summary metrics and critical/high CI findings', () => {
  const pulse = require('../scripts/lib/analyze/pulse');
  const p = pulse.analyze(withPipelines(), H.ctx());
  assert.deepEqual(p.metrics.ci.failingOnDefaultBranch.sort(), ['CI', 'Nightly']);
  assert.equal(p.metrics.ci.defaultBranch, 'main');
  assert.equal(p.metrics.ci.pipelines, 4);
  assert.equal(p.metrics.ci.failingPrBuilds, 1);
  assert.equal(p.metrics.ci.flakyPipelines, 2);
  assert.equal(p.metrics.ci.stuckRuns, 1);
  const ciRules = p.findings.filter((f) => f.sourceModule === 'pipelines').map((f) => f.rule);
  for (const rule of ['default-branch-broken', 'pipeline-failing-repeatedly', 'pr-build-failing', 'done-with-failing-build']) assert.ok(ciRules.includes(rule), rule);
  assert.ok(!ciRules.includes('flaky-pipeline') && !ciRules.includes('stuck-run'), 'medium CI findings stay out of pulse');
  assert.ok(p.findings.every((f) => f.proposedActions.length === 0), 'pulse proposes no actions');
  const md = render({ module: 'pulse', snapshot: withPipelines(), result: p, now: H.NOW });
  assert.match(md, /- CI: \d+ run\(s\) in 4 pipeline\(s\), pass rate [\d.]+%, \d+ failed, \d+ queued or running; failing on `main`: (CI, Nightly|Nightly, CI); 1 failing PR build\(s\), 2 flaky pipeline\(s\), 1 stuck run\(s\)/);
  const p2 = pulse.analyze(H.snapshot(), H.ctx());
  assert.equal(p2.metrics.ci, null);
  assert.match(render({ module: 'pulse', snapshot: H.snapshot(), result: p2, now: H.NOW }), /- CI: no Azure Pipelines data in the snapshot/);
});

// ---------- executor ----------
const queueAction = (payload = {}) => ({ ...makeAction({ type: 'queue_pipeline_run', payload: { definitionId: 2, definitionName: 'Nightly', sourceBranch: MAIN, sourceVersion: sha(4000), ...payload },
  confidence: 0.8, reason: 'r', idempotencyKey: 'q' }), id: 'A-001', approval: 'required' });
const planOf = (a) => ({ planId: 'p', actions: [a], skipped: [], context: {} });
const execOpts = (adapter, extra = {}) => ({ adapter, policies: H.ctx().policies, approve: ['A-001'], execute: true, logDir: null, now: H.NOW, ...extra });

test('executor queue_pipeline_run: dry-run never calls the adapter; not approved; read-only refused', async () => {
  const trap = new Proxy({}, { get: () => assert.fail('dry-run must not touch the adapter') });
  const dry = await executePlan(planOf(queueAction()), execOpts(trap, { execute: false }));
  assert.equal(dry.results[0].status, 'dry-run');
  assert.match(dry.results[0].detail, /would queue a run of Nightly on main at aaaaaaa/);
  const mock = new MockAdapter(withPipelines());
  const na = await executePlan(planOf(queueAction()), execOpts(mock, { approve: [] }));
  assert.equal(na.results[0].status, 'not-approved');
  const ro = await executePlan(planOf(queueAction()), execOpts(mock, { policies: deepMerge(H.ctx().policies, { mode: 'read-only' }) }));
  assert.equal(ro.results[0].status, 'skipped');
  assert.match(ro.results[0].detail, /read-only/);
  assert.equal(mock.writes.length, 0);
});

test('executor queue_pipeline_run: applied and verified by read-back', async () => {
  const mock = new MockAdapter(withPipelines());
  const ex = await executePlan(planOf(queueAction()), execOpts(mock));
  const r = ex.results[0];
  assert.equal(r.status, 'applied', r.detail);
  assert.equal(r.verified, true);
  assert.equal(r.workItemId, null);
  assert.match(r.detail, /queued run mock-90 of Nightly on main/);
  assert.deepEqual(mock.writes, [{ op: 'queueBuild', definitionId: 2, sourceBranch: MAIN, sourceVersion: sha(4000), newId: 90 }]);
  assert.equal((await mock.getBuild(90)).status, 'notStarted');
  await assert.rejects(mock.getBuild(12345), (e) => e.status === 404);
  // The new run is queued: a second attempt is skipped.
  const again = await executePlan(planOf(queueAction()), execOpts(mock));
  assert.equal(again.results[0].status, 'skipped');
  assert.match(again.results[0].detail, /already queued or running \(#mock-90\)/);
});

test('executor queue_pipeline_run: skipped when running, already passed, bad payload; failures reported', async () => {
  const running = new MockAdapter(withPipelines([...pipelineRuns(), run(42, 2, MAIN, null, null, { queueTime: '2026-11-20T11:00:00Z' })]));
  const r1 = await executePlan(planOf(queueAction()), execOpts(running));
  assert.match(r1.results[0].detail, /already queued or running \(#2026\.42\)/);
  const passed = new MockAdapter(withPipelines([...pipelineRuns(), run(43, 2, MAIN, 'succeeded', '2026-11-20T07:00:00Z', { sha: sha(4000) })]));
  const r2 = await executePlan(planOf(queueAction()), execOpts(passed));
  assert.equal(r2.results[0].status, 'skipped');
  assert.match(r2.results[0].detail, /already passed on aaaaaaa/);
  const mock = new MockAdapter(withPipelines());
  for (const [payload, re] of [[{ sourceBranch: 'refs/pull/43/merge' }, /branch ref/], [{ sourceBranch: 'main' }, /branch ref/], [{ definitionId: 0 }, /definitionId/], [{ sourceVersion: 'not a sha' }, /commit SHA/]]) {
    const r = await executePlan(planOf(queueAction(payload)), execOpts(mock));
    assert.equal(r.results[0].status, 'skipped');
    assert.match(r.results[0].detail, re);
  }
  assert.equal(mock.writes.length, 0);
  const failing = new MockAdapter(withPipelines(), { failOn: ['queueBuild'] });
  const r3 = await executePlan(planOf(queueAction()), execOpts(failing));
  assert.equal(r3.results[0].status, 'failed');
});

// ---------- CLI ----------
function sage(args, cwd) {
  return spawnSync(process.execPath, [SAGE, ...args], { cwd: cwd || H.tmpDir('sage-cli-'), encoding: 'utf8', env: { ...process.env, SAGE_CONFIG: '' } });
}

test('CLI: run-pipeline preview, execute with the mock adapter, usage errors; pipelines report', () => {
  const dir = H.tmpDir('sage-cli-');
  const snapFile = path.join(dir, 'snap.json');
  fs.writeFileSync(snapFile, JSON.stringify(withPipelines()));
  const common = ['--config', H.CONFIG, '--now', '2026-11-20T12:00:00Z'];
  const preview = sage(['run-pipeline', '--definition', '2', ...common], dir);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Pipeline run preview: definition 2 on refs\/heads\/main \(latest commit\)/);
  assert.match(preview.stdout, /Mode: DRY-RUN/);
  assert.match(preview.stdout, /\| A-001 \| queue_pipeline_run \| {2}\| dry-run \|/);
  const exec = sage(['run-pipeline', '--definition', '2', '--branch', 'release/1.0', '--execute', '--snapshot', snapFile, ...common], dir);
  assert.equal(exec.status, 0, exec.stderr);
  assert.match(exec.stdout, /\| applied \| yes \| queued run mock-90 of Nightly on release\/1\.0 \|/);
  assert.ok(fs.existsSync(path.join(dir, '.sage', 'logs', 'actions.jsonl')));
  assert.equal(sage(['run-pipeline', ...common], dir).status, 1);
  assert.match(sage(['run-pipeline', '--definition', '2', '--branch', 'refs/pull/4/merge', ...common], dir).stderr, /branch name/);
  assert.match(sage(['run-pipeline', '--definition', '2', '--commit', 'xyz', ...common], dir).stderr, /commit SHA/);
  const report = sage(['pipelines', '--snapshot', snapFile, ...common, '--plan-out', path.join(dir, 'plan.json')], dir);
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /## CI pipelines/);
  assert.match(report.stdout, /run Nightly on main/);
  const plan = JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8'));
  assert.equal(plan.actions[0].type, 'queue_pipeline_run');
  const failOn = sage(['pipelines', '--snapshot', snapFile, ...common, '--fail-on-critical'], dir);
  assert.equal(failOn.status, 3);
});
