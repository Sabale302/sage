'use strict';
/**
 * Module L — CI pipelines (Azure Pipelines). Pure rules over snapshot.pipelines: a broken default branch,
 * repeated failures, flaky runs (the same commit failed and passed), failing PR builds, PRs whose builds were
 * all canceled (no completed build), done items whose
 * newest build failed, stuck runs and slowdowns. Only a likely-flaky failure on the default branch proposes
 * an action (queue_pipeline_run); everything else is for people to decide.
 */
const { createFindings, makeAction, wiLabel } = require('./findings');
const C = require('./common');
const { toDate, round } = require('../util');

const PASS = new Set(['succeeded', 'partiallySucceeded']);
const RUNNING = new Set(['notStarted', 'inProgress']);
const isPass = (r) => PASS.has(r.result);
const isCompleted = (r) => r.status === 'completed' && Boolean(r.result);
const counts = (r) => isCompleted(r) && r.result !== 'canceled';
const sha7 = (s) => (s ? String(s).slice(0, 7) : 'unknown commit');
const tsOf = (r) => toDate(r.finishTime) || toDate(r.startTime) || toDate(r.queueTime);
const newestFirst = (list) => [...list].sort((a, b) => ((tsOf(b) || 0) - (tsOf(a) || 0)) || (b.id - a.id));
const prRef = (id) => `refs/pull/${id}/merge`;
const ints = (list) => (list || []).filter((x) => Number.isInteger(x));

function median(nums) {
  const v = nums.filter((n) => typeof n === 'number').sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return round(v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2, 1);
}
const passRate = (runs) => {
  const done = runs.filter(counts);
  return done.length ? round((done.filter(isPass).length / done.length) * 100, 1) : null;
};
const label = (r) => `run ${r.buildNumber || r.id}`;

/** "failed steps: Build, Test; first error: ..." from the run's timeline (Tasks preferred). */
function stepEvidence(r) {
  const steps = r.failedSteps || [];
  if (!steps.length) return ['failed step details not collected (see the run log)'];
  const tasks = steps.filter((s) => s.type === 'Task');
  const shown = tasks.length ? tasks : steps;
  const out = [`failed steps: ${shown.map((s) => s.name).join(', ')}`];
  const issue = shown.flatMap((s) => s.issues || [])[0];
  if (issue) out.push(`first error: ${issue}`);
  return out;
}

function analyze(snapshot, ctx) {
  const { config, policies, now = new Date() } = ctx;
  const th = policies.thresholds || {};
  const F = createFindings('CI', 'pipelines');
  const gaps = [];
  const pl = snapshot.pipelines;
  const defaultBranch = (snapshot.git && snapshot.git.defaultBranch) || (config.git && config.git.defaultBranch) || 'main';
  const defaultRef = `refs/heads/${defaultBranch}`;
  if (!pl || !pl.available) {
    gaps.push('Azure Pipelines data unavailable — CI checks not performed');
    return { findings: [], metrics: { defaultBranch, totals: null, definitions: [] }, gaps };
  }
  if (pl.truncated) gaps.push('pipeline runs were capped (azureDevOps.pipelines.maxRuns) — older runs in the window were not checked');
  if (pl.timelinesLimited) gaps.push('failed step details were read only for the newest failed runs (azureDevOps.pipelines.maxTimelines)');
  if (pl.workItemsLimited) gaps.push('work items linked to runs were read only for the newest runs — done-with-failing-build may miss items');

  const runs = pl.runs || [];
  const onDefault = (r) => r.sourceBranch === defaultRef || (!r.sourceBranch && r.branch === defaultBranch);
  const names = new Map((pl.definitions || []).map((d) => [d.id, d.name]));
  for (const r of runs) if (!names.has(r.definitionId)) names.set(r.definitionId, r.definitionName || `definition ${r.definitionId}`);
  const nameOf = (id) => names.get(id) || `definition ${id}`;
  const byDef = new Map();
  for (const r of runs) {
    if (!byDef.has(r.definitionId)) byDef.set(r.definitionId, []);
    byDef.get(r.definitionId).push(r);
  }

  const metricsDefs = [];
  for (const [defId, defRuns] of byDef) {
    const name = nameOf(defId);
    const sorted = newestFirst(defRuns);
    // Commits that both failed and passed on this definition (flaky evidence).
    const byCommit = new Map();
    for (const r of sorted.filter(counts)) {
      if (!r.sourceVersion) continue;
      if (!byCommit.has(r.sourceVersion)) byCommit.set(r.sourceVersion, []);
      byCommit.get(r.sourceVersion).push(r);
    }
    const flaky = [...byCommit.entries()].filter(([, list]) => list.some((r) => r.result === 'failed') && list.some(isPass));

    // Per branch: default-branch-broken / pipeline-failing-repeatedly.
    const branches = new Map();
    for (const r of sorted) {
      const key = r.sourceBranch || r.branch || '(unknown)';
      if (!branches.has(key)) branches.set(key, []);
      branches.get(key).push(r);
    }
    let defaultNewest = null;
    for (const [ref, list] of branches) {
      const done = list.filter(counts);
      if (!done.length) continue;
      let streak = 0;
      while (streak < done.length && done[streak].result === 'failed') streak++;
      const newest = done[0];
      const isDefault = onDefault(newest);
      if (isDefault) defaultNewest = newest;
      if (isDefault && newest.result === 'failed') {
        const lastPass = done.find(isPass);
        const passedToo = newest.sourceVersion && byCommit.has(newest.sourceVersion) && byCommit.get(newest.sourceVersion).some(isPass);
        const evidence = [`${label(newest)} failed on ${defaultBranch} at ${newest.finishTime || 'unknown time'} (requested for ${newest.requestedFor || 'unknown'})`,
          `commit ${sha7(newest.sourceVersion)}`, ...stepEvidence(newest)];
        if (streak >= 2) evidence.push(`${streak} failed runs in a row on ${defaultBranch} (oldest of them: ${label(done[streak - 1])} at ${done[streak - 1].finishTime || 'unknown time'})`);
        evidence.push(lastPass ? `last passing run: ${label(lastPass)} at ${lastPass.finishTime || 'unknown time'}` : 'no passing run on this branch in the collected window');
        if (passedToo) evidence.push(`the same commit ${sha7(newest.sourceVersion)} also passed — this failure may be flaky (see flaky-pipeline)`);
        if (newest.url) evidence.push(`run: ${newest.url}`);
        F.add({ rule: 'default-branch-broken', severity: 'critical', title: `${name} is failing on ${defaultBranch}`, key: `${defId}`, source: 'pipelines',
          workItemIds: ints(newest.workItemIds), evidence, confidence: passedToo ? 0.6 : 1,
          recommendation: passedToo
            ? `Re-run ${name} on ${defaultBranch} first (the same commit passed before); if it fails again, fix forward or revert.`
            : `Fix forward or revert the breaking change on ${defaultBranch}. ${newest.requestedFor ? `${newest.requestedFor} triggered the failing run — ask them first.` : 'Find who triggered the failing run.'}`,
          data: { definitionId: defId, runId: newest.id, streak, url: newest.url || null } });
      } else if (!isDefault && !/^refs\/pull\//.test(ref) && streak >= (th.pipelineFailStreak ?? 3)) {
        const branch = newest.branch || ref;
        F.add({ rule: 'pipeline-failing-repeatedly', severity: 'high', title: `${name} failed ${streak} times in a row on ${branch}`, key: `${defId}|${ref}`, source: 'pipelines',
          workItemIds: ints(done.slice(0, streak).flatMap((r) => r.workItemIds || [])),
          evidence: [`newest: ${label(newest)} at ${newest.finishTime || 'unknown time'} (requested for ${newest.requestedFor || 'unknown'})`,
            `runs: ${done.slice(0, streak).map((r) => r.buildNumber || r.id).join(', ')}`, ...stepEvidence(newest), newest.url ? `run: ${newest.url}` : null],
          recommendation: `Ask ${newest.requestedFor || 'the branch owner'} to look at the failing step before pushing again.`, confidence: 1,
          data: { definitionId: defId, branch: ref, streak } });
      }
    }

    if (flaky.length) {
      const fails = defaultNewest && defaultNewest.result === 'failed' ? defaultNewest : null;
      const rerun = fails && flaky.some(([sha]) => sha === fails.sourceVersion);
      const evidence = flaky.slice(0, 5).map(([sha, list]) => {
        const f = list.filter((r) => r.result === 'failed').map((r) => r.buildNumber || r.id);
        const p = list.filter(isPass).map((r) => r.buildNumber || r.id);
        return `commit ${sha7(sha)} on ${list[0].branch || list[0].sourceBranch || 'unknown branch'}: failed ${f.join(', ')}; passed ${p.join(', ')}`;
      });
      if (flaky.length > 5) evidence.push(`${flaky.length - 5} more commit(s) with the same pattern`);
      const actions = rerun ? [makeAction({ type: 'queue_pipeline_run', payload: { definitionId: defId, definitionName: name, sourceBranch: defaultRef, sourceVersion: fails.sourceVersion },
        evidence: [`newest ${defaultBranch} run ${fails.buildNumber || fails.id} failed on commit ${sha7(fails.sourceVersion)}, which also passed`], confidence: 0.8,
        reason: 'failure on a commit that also passed — likely flaky; re-run', idempotencyKey: `queue_pipeline_run:${defId}:${fails.sourceVersion}` })] : [];
      F.add({ rule: 'flaky-pipeline', severity: 'medium', title: `${name} gave different results for the same commit`, key: `${defId}`, source: 'pipelines',
        workItemIds: ints(flaky.flatMap(([, list]) => list.flatMap((r) => r.workItemIds || []))), evidence, automatable: rerun, confidence: 0.8,
        recommendation: rerun ? `Re-run ${name} on ${defaultBranch} (proposed action), then find and fix the unstable test or step.` : 'Find the unstable test or step (compare the failed and passed runs) and fix or quarantine it.',
        proposedActions: actions, data: { definitionId: defId, commits: flaky.map(([sha]) => sha) } });
    }

    // Slowdown on the default branch.
    const green = sorted.filter((r) => onDefault(r) && r.result === 'succeeded' && typeof r.durationMinutes === 'number');
    if (green.length >= 10) {
      const recent = median(green.slice(0, 5).map((r) => r.durationMinutes));
      const before = median(green.slice(5, 10).map((r) => r.durationMinutes));
      const factor = th.pipelineSlowdownFactor ?? 1.5;
      if (before > 0 && recent > factor * before) {
        F.add({ rule: 'pipeline-slowdown', severity: 'low', title: `${name} on ${defaultBranch} got slower (${before} → ${recent} min)`, key: `${defId}`, source: 'pipelines',
          evidence: [`median of the newest 5 successful runs: ${recent} min`, `median of the 5 before: ${before} min`, `threshold: ${factor}×`],
          recommendation: 'Check what changed in the pipeline (new steps, caches, agents) around the first slow run.', confidence: 0.9, data: { definitionId: defId } });
      }
    }

    const lastDefault = sorted.filter((r) => onDefault(r) && counts(r))[0];
    metricsDefs.push({ id: defId, name, runs: defRuns.length, passRate: passRate(defRuns), failed: defRuns.filter((r) => r.result === 'failed').length,
      medianDurationMinutes: median(defRuns.filter(counts).map((r) => r.durationMinutes)), lastDefaultBranchResult: lastDefault ? lastDefault.result : null,
      lastRunUrl: sorted[0] ? sorted[0].url || null : null });
  }
  for (const d of pl.definitions || []) {
    if (!byDef.has(d.id)) metricsDefs.push({ id: d.id, name: d.name, runs: 0, passRate: null, failed: 0, medianDurationMinutes: null, lastDefaultBranchResult: null, lastRunUrl: null });
  }

  // PR builds, per pipeline: the newest completed (not canceled) run decides. A pipeline whose PR runs were all
  // canceled has no result at all — report it, or the PR looks the same as one with a green build.
  // A PR with no run in the window is not reported: it cannot be told apart from a build older than the window.
  for (const pr of (snapshot.pullRequests || []).filter((p) => p.status === 'active')) {
    const prRuns = runs.filter((r) => r.prId === pr.id || r.sourceBranch === prRef(pr.id));
    const perDef = new Map();
    for (const r of newestFirst(prRuns)) {
      if (!perDef.has(r.definitionId)) perDef.set(r.definitionId, []);
      perDef.get(r.definitionId).push(r);
    }
    const failing = [];
    const missing = [];
    for (const [defId, list] of perDef) {
      const done = list.filter(counts);
      if (done.length) {
        if (done[0].result === 'failed') failing.push(done[0]);
      } else if (list.every((r) => r.result === 'canceled')) missing.push([defId, list]);
    }
    const prEvidence = [`PR author: ${pr.createdBy || 'unknown'}`, pr.url ? `PR: ${pr.url}` : null];
    if (failing.length) {
      F.add({ rule: 'pr-build-failing', severity: 'high', title: `PR ${pr.id} "${pr.title}" has a failing build`, key: `${pr.id}`, source: 'pipelines',
        workItemIds: ints(pr.workItemIds),
        evidence: [...failing.flatMap((r) => [`${nameOf(r.definitionId)}: ${label(r)} failed at ${r.finishTime || 'unknown time'}`, ...stepEvidence(r)]), ...prEvidence],
        recommendation: `Ask ${pr.createdBy || 'the PR author'} to fix the build before review continues.`, confidence: 1, data: { prId: pr.id } });
    }
    if (missing.length) {
      F.add({ rule: 'pr-build-missing', severity: 'high', title: `PR ${pr.id} "${pr.title}" has no completed build`, key: `${pr.id}`, source: 'pipelines',
        workItemIds: ints(pr.workItemIds),
        evidence: [...missing.map(([defId, list]) => `${nameOf(defId)}: every run was canceled (${list.map((r) => `${label(r)} at ${r.finishTime || 'unknown time'}`).join(', ')}) — no pass or fail result`),
          ...prEvidence],
        recommendation: `Ask ${pr.createdBy || 'the PR author'} to queue the PR build again; do not approve or merge until it passes.`, confidence: 1,
        data: { prId: pr.id, definitionIds: missing.map(([defId]) => defId) } });
    }
  }

  // Done items whose newest linked build failed.
  const S = C.stateHelpers(snapshot, config);
  for (const wi of snapshot.workItems || []) {
    if (!S.isDone(wi)) continue;
    const linked = newestFirst(runs.filter((r) => counts(r) && (r.workItemIds || []).includes(wi.id)));
    if (!linked.length || linked[0].result !== 'failed') continue;
    const r = linked[0];
    F.add({ rule: 'done-with-failing-build', severity: 'high', title: `${wiLabel(wi)} is ${wi.state} but its newest build failed`, workItemIds: [wi.id], source: 'combined',
      evidence: [`state=${wi.state}`, `${nameOf(r.definitionId)} ${label(r)} on ${r.branch || r.sourceBranch || 'unknown branch'} failed at ${r.finishTime || 'unknown time'}`, ...stepEvidence(r), r.url ? `run: ${r.url}` : null],
      recommendation: `Ask ${wi.assignedTo || 'the assignee'} whether the work is really done or needs a fix.`, confidence: 0.9, data: { runId: r.id } });
  }

  // Stuck runs.
  const stuckMs = (th.pipelineStuckHours ?? 6) * 3600000;
  for (const r of runs) {
    const q = toDate(r.queueTime);
    if (!RUNNING.has(r.status) || !q || now - q <= stuckMs) continue;
    const hours = round((now - q) / 3600000, 1);
    F.add({ rule: 'stuck-run', severity: 'medium', title: `${nameOf(r.definitionId)} ${label(r)} is ${r.status} for ${hours}h`, key: `${r.id}`, source: 'pipelines',
      workItemIds: ints(r.workItemIds), evidence: [`status=${r.status}`, `queued ${r.queueTime}`, `branch ${r.branch || r.sourceBranch || 'unknown'}`, r.url ? `run: ${r.url}` : null],
      recommendation: 'Check the agent pool and pending approvals/checks for this run. SAGE does not cancel runs.', confidence: 1, data: { runId: r.id } });
  }

  const totals = { runs: runs.length, succeeded: runs.filter(isPass).length, failed: runs.filter((r) => r.result === 'failed').length,
    canceled: runs.filter((r) => r.result === 'canceled').length, inProgress: runs.filter((r) => r.status !== 'completed').length, passRate: passRate(runs) };
  metricsDefs.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return { findings: F.list(), metrics: { defaultBranch, totals, definitions: metricsDefs }, gaps };
}

module.exports = { analyze, median };
