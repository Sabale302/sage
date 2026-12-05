'use strict';
/**
 * Module A — Full audit. Runs every rule family, merges and dedupes findings (rule + work items),
 * re-numbers them AUD-nnn and adds data-quality findings. CI (pipelines) findings are included when
 * the snapshot has Azure Pipelines data; otherwise the pipelines family only adds a data gap.
 */
const { makeFinding, sortFindings, dedupeKey, renumber, maxSeverity } = require('./findings');
const { usedDefaultClassification, categoryInfo } = require('../states');
const { uniq } = require('../util');

const FAMILIES = {
  sync: () => require('./ticket-sync'),
  health: () => require('./sprint-health'),
  backlog: () => require('./backlog'),
  'code-to-board': () => require('./code-to-board'),
  wiki: () => require('./wiki-drift'),
  pipelines: () => require('./pipelines'),
};

function runFamilies(snapshot, ctx, families = Object.keys(FAMILIES)) {
  const results = {};
  for (const name of families) {
    try {
      results[name] = FAMILIES[name]().analyze(snapshot, ctx);
    } catch (e) {
      results[name] = { findings: [], metrics: {}, gaps: [`${name} analysis failed: ${e.message}`] };
    }
  }
  return results;
}

function mergeFindings(lists) {
  const byKey = new Map();
  for (const f of lists.flat()) {
    const k = dedupeKey(f);
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, { ...f, evidence: [...f.evidence], proposedActions: [...(f.proposedActions || [])] });
      continue;
    }
    prev.severity = maxSeverity(prev.severity, f.severity);
    prev.evidence = uniq([...prev.evidence, ...f.evidence]);
    const keys = new Set(prev.proposedActions.map((a) => a.idempotencyKey));
    for (const a of f.proposedActions || []) if (!keys.has(a.idempotencyKey)) prev.proposedActions.push(a);
    prev.confidence = Math.max(prev.confidence, f.confidence);
    prev.automatable = prev.automatable || f.automatable;
  }
  return [...byKey.values()];
}

function dataQualityFindings(snapshot, ctx) {
  const out = [];
  const warnings = (snapshot.meta && snapshot.meta.warnings) || [];
  if (warnings.length) {
    out.push(makeFinding({ module: 'audit', rule: 'collection-warnings', severity: 'info', title: `${warnings.length} data-collection step(s) reported warnings`,
      evidence: warnings.slice(0, 10), source: 'combined', recommendation: 'Review the Data gaps section; results that depend on missing data are incomplete.', confidence: 1 }));
  }
  if (usedDefaultClassification(snapshot, ctx.config)) {
    const items = (snapshot.workItems || []).filter((w) => categoryInfo(w.state, w.type, snapshot, ctx.config).source === 'default');
    const pairs = uniq(items.map((w) => `${w.type}: ${w.state}`));
    out.push(makeFinding({ module: 'audit', rule: 'default-state-classification', severity: 'low', title: 'Some states were classified using default process names',
      evidence: [...pairs.slice(0, 10), 'process states were not discovered for these types and no explicit mapping is configured'], source: 'azure-boards',
      recommendation: 'Run collect against the live project or set workItems.states.categories; SAGE will not propose state changes for unverified states.', confidence: 1 }));
  }
  if (!snapshot.sprint && (snapshot.workItems || []).length) {
    out.push(makeFinding({ module: 'audit', rule: 'no-current-sprint', severity: 'medium', title: 'No current sprint could be determined',
      evidence: ['snapshot.sprint is empty'], source: 'azure-boards', recommendation: 'Configure azureDevOps.team and sprint dates, or set sprint.current to the iteration path.', confidence: 1 }));
  }
  return out;
}

function analyze(snapshot, ctx) {
  const results = runFamilies(snapshot, ctx);
  const merged = mergeFindings(Object.values(results).map((r) => r.findings));
  const all = sortFindings([...merged, ...dataQualityFindings(snapshot, ctx)].map((f, i) => ({ ...f, id: f.id || `DQ-${i}` })));
  const findings = renumber(all, 'AUD').map((f) => ({ ...f, module: 'audit', sourceModule: f.module === 'audit' ? 'audit' : f.module }));
  const metrics = Object.fromEntries(Object.entries(results).map(([k, r]) => [k, r.metrics]));
  metrics.findingCount = findings.length;
  const gaps = uniq(Object.entries(results).flatMap(([, r]) => r.gaps));
  return { findings, metrics, gaps };
}

module.exports = { analyze, runFamilies, mergeFindings, dataQualityFindings, FAMILIES };
