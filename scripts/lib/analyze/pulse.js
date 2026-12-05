'use strict';
/**
 * Module F — Project pulse. A short, factual status digest: board state, sprint progress,
 * repository activity, CI pipelines and the most important risks (from the audit rule families, CI included).
 */
const { renumber } = require('./findings');
const audit = require('./audit');
const C = require('./common');
const { toDate, daysBetween, groupBy } = require('../util');

/** Short CI summary from the pipelines metrics; null when the snapshot has no Azure Pipelines data. */
function ciSummary(m, auditFindings) {
  if (!m || !m.totals) return null;
  const ciFindings = auditFindings.filter((f) => f.sourceModule === 'pipelines');
  const count = (rule) => ciFindings.filter((f) => f.rule === rule).length;
  return {
    defaultBranch: m.defaultBranch,
    pipelines: m.definitions.length,
    runs: m.totals.runs,
    passRate: m.totals.passRate,
    failed: m.totals.failed,
    inProgress: m.totals.inProgress,
    failingOnDefaultBranch: m.definitions.filter((d) => d.lastDefaultBranchResult === 'failed').map((d) => d.name),
    failingPrBuilds: count('pr-build-failing'),
    prsWithoutBuild: count('pr-build-missing'),
    flakyPipelines: count('flaky-pipeline'),
    stuckRuns: count('stuck-run'),
  };
}

function analyze(snapshot, ctx) {
  const { config, now = new Date() } = ctx;
  const S = C.stateHelpers(snapshot, config);
  const items = snapshot.workItems || [];
  const gaps = [];
  const byCategory = {};
  for (const [cat, list] of groupBy(items, (w) => S.cat(w) || 'Unknown')) byCategory[cat] = list.length;

  const git = snapshot.git || {};
  const commits = (git.commits || []).filter((c) => !c.isMerge);
  const last7 = commits.filter((c) => daysBetween(c.date, now) !== null && daysBetween(c.date, now) <= 7);
  const prs = snapshot.pullRequests || [];
  const prStatus = {};
  for (const p of prs) prStatus[p.status || 'unknown'] = (prStatus[p.status || 'unknown'] || 0) + 1;
  const mergedLast7 = prs.filter((p) => p.status === 'completed' && daysBetween(p.closedDate, now) !== null && daysBetween(p.closedDate, now) <= 7).length;
  const stalePrs = prs.filter((p) => p.status === 'active' && daysBetween(p.creationDate, now) > ctx.policies.thresholds.prStaleDays);

  const audited = audit.analyze(snapshot, ctx);
  const health = audited.metrics.health || {};
  const top = audited.findings.filter((f) => ['critical', 'high'].includes(f.severity));
  const findings = renumber(top.map((f) => ({ ...f, module: 'pulse', proposedActions: [] })), 'PULSE');
  for (const p of stalePrs) {
    findings.push({ id: `PULSE-${String(findings.length + 1).padStart(3, '0')}`, module: 'pulse', rule: 'stale-pull-request', severity: 'medium',
      title: `PR ${p.id} "${p.title}" open for ${Math.floor(daysBetween(p.creationDate, now))} days`, evidence: [`created ${p.creationDate}`, `reviewers: ${(p.reviewers || []).map((r) => `${r.name} (${r.vote})`).join(', ') || 'none'}`],
      workItemIds: p.workItemIds || [], source: 'pull-requests', recommendation: 'Ask reviewers to complete the review or split the PR.', automatable: false, requiresApproval: true, confidence: 1, proposedActions: [] });
  }
  const severityTotals = audited.findings.reduce((m, f) => ((m[f.severity] = (m[f.severity] || 0) + 1), m), {});
  const ci = ciSummary(audited.metrics.pipelines, audited.findings);
  const metrics = {
    board: { total: items.length, byCategory },
    sprint: health.sprint || null,
    sprintProgress: health.progress || null,
    velocity: health.velocity || null,
    repository: git.available
      ? { commitsInWindow: commits.length, commitsLast7Days: last7.length, activeAuthors: [...new Set(last7.map((c) => c.author))].length,
        lastCommit: commits.map((c) => c.date).filter(toDate).sort().pop() || null }
      : null,
    pullRequests: { byStatus: prStatus, mergedLast7Days: mergedLast7, staleActive: stalePrs.length },
    ci,
    auditSeverityTotals: severityTotals,
  };
  if (!git.available) gaps.push('git data unavailable — repository activity not reported');
  return { findings, metrics, gaps: [...new Set([...gaps, ...audited.gaps])] };
}

module.exports = { analyze };
