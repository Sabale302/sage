'use strict';
/**
 * Finding factory + helpers shared by all analyzers (schema: references/engine-contract.md §2).
 */
const { shortHash } = require('../util');

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
const SEVERITY_RANK = Object.fromEntries(SEVERITIES.map((s, i) => [s, i]));

const pad = (n) => String(n).padStart(3, '0');

/**
 * Create a finding collector with a stable id prefix (e.g. SYNC-001, SYNC-002 ...).
 * Usage: const F = createFindings('SYNC', 'sync'); F.add({...}); F.list();
 */
function createFindings(prefix, module) {
  const list = [];
  return {
    prefix,
    module,
    add(f) {
      const finding = makeFinding({ ...f, module: f.module || module });
      finding.id = `${prefix}-${pad(list.length + 1)}`;
      for (const a of finding.proposedActions) a.findingId = finding.id;
      list.push(finding);
      return finding;
    },
    list() {
      return list;
    },
  };
}

function makeFinding(f) {
  if (!SEVERITIES.includes(f.severity)) throw new Error(`invalid severity ${f.severity} for rule ${f.rule}`);
  const out = {
    id: f.id || null,
    module: f.module,
    rule: f.rule,
    severity: f.severity,
    title: f.title,
    evidence: (f.evidence || []).filter(Boolean).map(String),
    workItemIds: [...new Set(f.workItemIds || [])].sort((a, b) => a - b),
    source: f.source || 'combined',
    recommendation: f.recommendation || '',
    automatable: Boolean(f.automatable),
    requiresApproval: f.requiresApproval !== undefined ? Boolean(f.requiresApproval) : true,
    confidence: typeof f.confidence === 'number' ? f.confidence : 1,
    proposedActions: f.proposedActions || [],
  };
  if (f.key !== undefined) out.key = String(f.key);
  if (f.suggestion) out.suggestion = f.suggestion;
  if (f.data) out.data = f.data;
  return out;
}

/** Build an Action (approval is resolved later by lib/plan.js). */
function makeAction({ type, workItemId = null, payload, evidence = [], confidence, reason, idempotencyKey }) {
  return {
    id: null,
    type,
    workItemId,
    findingId: null,
    payload,
    evidence: evidence.map(String),
    confidence,
    reason,
    approval: null,
    idempotencyKey: idempotencyKey || `${type}:${workItemId}:${shortHash(JSON.stringify(payload))}`,
  };
}

function sortFindings(findings) {
  return [...findings].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || String(a.id).localeCompare(String(b.id)));
}

function severityCounts(findings) {
  const out = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  for (const f of findings) out[f.severity]++;
  return out;
}

function maxSeverity(a, b) {
  return SEVERITY_RANK[a] <= SEVERITY_RANK[b] ? a : b;
}

/** Dedupe key used by audit: rule + work items + optional discriminator. */
function dedupeKey(f) {
  return `${f.rule}|${(f.workItemIds || []).join(',')}|${f.key !== undefined ? f.key : f.workItemIds.length ? '' : f.title}`;
}

/** Re-number findings with a new prefix (keeps action.findingId in sync). */
function renumber(findings, prefix) {
  return findings.map((f, i) => {
    const id = `${prefix}-${pad(i + 1)}`;
    return { ...f, id, proposedActions: (f.proposedActions || []).map((a) => ({ ...a, findingId: id })) };
  });
}

/** "PBI 104" style label. */
function wiLabel(wi) {
  if (!wi) return 'work item';
  const t = wi.type === 'Product Backlog Item' ? 'PBI' : wi.type || 'Item';
  return `${t} ${wi.id}`;
}

module.exports = {
  SEVERITIES,
  SEVERITY_RANK,
  createFindings,
  makeFinding,
  makeAction,
  sortFindings,
  severityCounts,
  maxSeverity,
  dedupeKey,
  renumber,
  wiLabel,
};
