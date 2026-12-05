'use strict';
/**
 * Build an action plan from findings: resolve approval, enforce confidence floor, limits and
 * protected states, dedupe by idempotencyKey and assign stable ids A-001...
 * Plans are inert JSON — nothing is written until lib/execute.js runs with --execute.
 */
const { SEVERITY_RANK } = require('./analyze/findings');

const ACTION_TYPES = ['add_comment', 'update_state', 'update_fields', 'create_work_item', 'add_link', 'update_wiki', 'queue_pipeline_run'];

function compactTs(d) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

/**
 * Is a move to state `to` refused by protected.neverTransitionTo for this plan module?
 * protected.allowTransitionTo lists exceptions per module (e.g. backlog-drop: [Removed]); they still need approval.
 */
function isProtectedTarget(to, module, policies) {
  const prot = (policies && policies.protected) || {};
  const lc = (s) => String(s).toLowerCase();
  if (!(prot.neverTransitionTo || []).some((s) => lc(s) === lc(to))) return false;
  const allowed = ((prot.allowTransitionTo || {})[module]) || [];
  return !allowed.some((s) => lc(s) === lc(to));
}

function resolveApproval(type, policies) {
  const ap = policies.approval || {};
  return (ap.actions && ap.actions[type]) || ap.default || 'required';
}

/**
 * @param {object[]} findings
 * @param {{module: string, policies: object, snapshot?: object, now?: Date}} opts
 */
function buildPlan(findings, { module, policies, snapshot, now = new Date() }) {
  const minConf = (policies.evidence && policies.evidence.minConfidenceToPropose) ?? 0.7;
  const limits = policies.limits || {};
  const prot = policies.protected || {};
  const neverFields = prot.neverModifyFields || [];
  const actions = [];
  const skipped = [];
  const keys = new Set();
  let creates = 0;
  const ordered = [...findings].sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9));

  for (const f of ordered) {
    for (const raw of f.proposedActions || []) {
      const a = {
        ...raw,
        findingId: raw.findingId || f.id,
        evidence: raw.evidence && raw.evidence.length ? raw.evidence : f.evidence,
        confidence: typeof raw.confidence === 'number' ? raw.confidence : f.confidence,
        approval: resolveApproval(raw.type, policies),
      };
      const skip = (reason) => skipped.push({ action: a, reason });
      if (!ACTION_TYPES.includes(a.type)) { skip(`unsupported action type ${a.type}`); continue; }
      if (a.confidence < minConf) { skip(`confidence ${a.confidence} below evidence.minConfidenceToPropose ${minConf}`); continue; }
      if (a.type === 'update_state' && isProtectedTarget(a.payload && a.payload.to, module, policies)) { skip(`target state ${a.payload.to} is in protected.neverTransitionTo`); continue; }
      if (a.type === 'create_work_item' && a.payload && a.payload.state && isProtectedTarget(a.payload.state, module, policies)) {
        skip(`target state ${a.payload.state} is in protected.neverTransitionTo`);
        continue;
      }
      if (a.type === 'update_fields') {
        const bad = Object.keys((a.payload && a.payload.fields) || {}).filter((k) => neverFields.includes(k) || k === 'System.State');
        if (bad.length) { skip(`protected field(s): ${bad.join(', ')}`); continue; }
      }
      if (keys.has(a.idempotencyKey)) { skip(`duplicate of an action already in the plan (${a.idempotencyKey})`); continue; }
      if (a.type === 'create_work_item' && creates >= (limits.maxCreatesPerRun ?? 5)) { skip(`limits.maxCreatesPerRun (${limits.maxCreatesPerRun}) reached`); continue; }
      if (actions.length >= (limits.maxActionsPerRun ?? 25)) { skip(`limits.maxActionsPerRun (${limits.maxActionsPerRun}) reached`); continue; }
      if (a.type === 'create_work_item') creates++;
      keys.add(a.idempotencyKey);
      actions.push(a);
    }
  }
  actions.forEach((a, i) => (a.id = `A-${String(i + 1).padStart(3, '0')}`));
  const meta = (snapshot && snapshot.meta) || {};
  return {
    planId: `${compactTs(now)}-${module}`,
    createdAt: now.toISOString(),
    module,
    mode: policies.mode || 'propose',
    snapshotCollectedAt: meta.collectedAt || null,
    // Additive context the executor needs (e.g. to link pull requests). Not secret.
    context: {
      organization: meta.organization || null, project: meta.project || null, repository: meta.repository || null,
      projectId: meta.projectId || null, repositoryId: meta.repositoryId || null,
    },
    actions,
    skipped,
  };
}

module.exports = { buildPlan, resolveApproval, isProtectedTarget, ACTION_TYPES, compactTs };
