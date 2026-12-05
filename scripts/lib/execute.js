'use strict';
/**
 * Plan executor. Guarantees (references/engine-contract.md §3):
 *  - dry-run unless execute=true (dry-run never calls the adapter)
 *  - only approved actions run (id in approve list, approve='all', or approval=auto with
 *    confidence >= approval.autoApproveMinConfidence); approval=never never runs
 *  - policies.mode 'read-only' refuses all writes
 *  - re-reads the target first; rev/state drift => skip
 *  - comment dedupe against live comments
 *  - never writes a state outside verified process states or in protected.neverTransitionTo
 *    (except a per-module protected.allowTransitionTo entry, e.g. backlog-drop → Removed)
 *  - create_work_item may carry a final state: create first, then move (Azure DevOps refuses some types
 *    created directly in a closed state), and links (relations) added with the create
 *  - queue_pipeline_run: branch refs only; skipped when a run is already queued/running or the commit
 *    already passed; never cancels, deletes or edits pipelines
 *  - never deletes; verifies every write by reading back; one failure never stops the others
 *  - appends a JSONL record per action to <logDir>/actions.jsonl
 */
const fs = require('fs');
const path = require('path');
const { isDuplicate, extractRef } = require('./comments');
const { stripHtml } = require('./util');
const { verifiedStates, CATEGORIES } = require('./states');
const { ACTION_TYPES, isProtectedTarget } = require('./plan');

const lc = (s) => String(s || '').toLowerCase();

function isApproved(a, approve, policies) {
  if (a.approval === 'never') return { ok: false, why: 'approval=never for this action type' };
  if (approve === 'all') return { ok: true, why: 'approved (all)' };
  if (Array.isArray(approve) && approve.includes(a.id)) return { ok: true, why: `approved (${a.id})` };
  const min = (policies.approval && policies.approval.autoApproveMinConfidence) ?? 0.95;
  if (a.approval === 'auto' && a.confidence >= min) return { ok: true, why: `auto-approved (confidence ${a.confidence} >= ${min})` };
  return { ok: false, why: a.approval === 'auto' ? `auto approval needs confidence >= ${min}` : 'not in --approve list' };
}

async function knownStates(type, snapshot, config, adapter) {
  let states = [];
  for (const c of CATEGORIES) states.push(...verifiedStates(type, c, snapshot, config));
  if (!states.length && adapter && typeof adapter.getWorkItemTypeStates === 'function') {
    try {
      const proc = await adapter.getWorkItemTypeStates(type);
      snapshot.processStates = { ...(snapshot.processStates || {}), [type]: proc };
      states = proc.map((s) => s.name);
    } catch {
      states = [];
    }
  }
  return states;
}

/**
 * No ticket is created without a real description: the team reads it to understand the work.
 * Returns the refusal text, or null when the description (or a Bug's repro steps) is long enough.
 */
function missingDescription(fields = {}, policies = {}) {
  const min = ((policies.thresholds || {}).minDescriptionLength) || 30;
  const text = stripHtml(fields['System.Description'] || fields['Microsoft.VSTS.TCM.ReproSteps'] || '').trim();
  if (text.length >= min) return null;
  return `refused: the new ticket has ${text.length ? `only ${text.length} characters of` : 'no'} description (minimum ${min}). ` +
    'Ask the user what the work is and why; do not invent a description.';
}

async function runAction(a, { adapter, policies, snapshot, config, plan, now }) {
  const prot = policies.protected || {};
  const module = plan.module;
  const ctx = plan.context || {};
  switch (a.type) {
    case 'add_comment': {
      await adapter.getWorkItem(a.workItemId);
      const existing = await adapter.getComments(a.workItemId);
      const dup = isDuplicate(a.payload.html, existing, policies, now);
      if (dup.duplicate) return { status: 'skipped', detail: `duplicate comment: ${dup.reason}` };
      const maxLen = (policies.limits && policies.limits.maxCommentLength) || 4000;
      if (String(a.payload.html).length > maxLen) return { status: 'skipped', detail: `comment longer than limits.maxCommentLength (${maxLen})` };
      const created = await adapter.addComment(a.workItemId, a.payload.html);
      const after = await adapter.getComments(a.workItemId);
      const ref = extractRef(a.payload.html);
      const verified = after.some((c) => (created && c.id === created.id) || (ref && extractRef(c.text) === ref));
      return { status: 'applied', detail: `comment ${created && created.id} added`, verified };
    }
    case 'update_state': {
      const { from, to, expectedRev } = a.payload;
      const wi = await adapter.getWorkItem(a.workItemId);
      if (Number.isInteger(expectedRev) && Number.isInteger(wi.rev) && wi.rev !== expectedRev) return { status: 'skipped', detail: `rev drift: item is at rev ${wi.rev}, plan expected ${expectedRev}` };
      if (from && lc(wi.state) !== lc(from)) return { status: 'skipped', detail: `state drift: item is ${wi.state}, plan expected ${from}` };
      if (lc(wi.state) === lc(to)) return { status: 'skipped', detail: `already in state ${to}` };
      if (isProtectedTarget(to, module, policies)) return { status: 'skipped', detail: `${to} is in protected.neverTransitionTo` };
      const valid = await knownStates(wi.type, snapshot, config, adapter);
      if (!valid.some((s) => lc(s) === lc(to))) return { status: 'skipped', detail: `"${to}" is not a verified state for ${wi.type}` };
      await adapter.updateWorkItem(a.workItemId, [{ field: 'System.State', value: to }], { expectedRev: wi.rev });
      const back = await adapter.getWorkItem(a.workItemId);
      return { status: 'applied', detail: `${from || wi.state} -> ${to}`, verified: lc(back.state) === lc(to) };
    }
    case 'update_fields': {
      const fields = a.payload.fields || {};
      const bad = Object.keys(fields).filter((k) => (prot.neverModifyFields || []).includes(k) || k === 'System.State');
      if (bad.length) return { status: 'skipped', detail: `protected field(s): ${bad.join(', ')}` };
      const wi = await adapter.getWorkItem(a.workItemId);
      if (Number.isInteger(a.payload.expectedRev) && wi.rev !== a.payload.expectedRev) return { status: 'skipped', detail: `rev drift: item is at rev ${wi.rev}, plan expected ${a.payload.expectedRev}` };
      await adapter.updateWorkItem(a.workItemId, Object.entries(fields).map(([field, value]) => ({ field, value })), { expectedRev: wi.rev });
      const back = await adapter.getWorkItem(a.workItemId);
      const checks = { 'System.Title': back.title, 'System.AssignedTo': back.assignedTo, 'System.IterationPath': back.iterationPath, 'System.Description': back.description };
      const checkable = Object.keys(fields).filter((k) => k in checks);
      // AssignedTo is written as "Name <account>" but read back as the display name only.
      const norm = (k, v) => (k === 'System.AssignedTo' ? String(v || '').replace(/\s*<[^>]*>\s*$/, '').trim() : String(v));
      const verified = checkable.length ? checkable.every((k) => norm(k, checks[k]) === norm(k, fields[k])) : back.rev > wi.rev;
      return { status: 'applied', detail: `updated ${Object.keys(fields).join(', ')}`, verified };
    }
    case 'create_work_item': {
      const { type, fields = {}, parentId, relations = [], state } = a.payload;
      const missing = missingDescription(fields, policies);
      if (missing) return { status: 'skipped', detail: missing };
      if (state) {
        if (isProtectedTarget(state, module, policies)) return { status: 'skipped', detail: `${state} is in protected.neverTransitionTo` };
        const valid = await knownStates(type, snapshot, config, adapter);
        if (!valid.some((s) => lc(s) === lc(state))) return { status: 'skipped', detail: `"${state}" is not a verified state for ${type}` };
      }
      const created = await adapter.createWorkItem(type, fields, { parentId, relations });
      let back = await adapter.getWorkItem(created.id);
      let detail = `created ${type} ${created.id}`;
      const hasRel = (w, r) => (w.relations || []).some((x) => x.kind === r.kind && x.targetId === r.targetId);
      let verified = back.title === fields['System.Title'] && relations.every((r) => hasRel(back, r));
      if (state && lc(back.state) !== lc(state)) {
        try {
          await adapter.updateWorkItem(created.id, [{ field: 'System.State', value: state }], { expectedRev: back.rev });
          back = await adapter.getWorkItem(created.id);
          detail += `, moved to ${state}`;
          verified = verified && lc(back.state) === lc(state);
        } catch (e) {
          return { status: 'applied', detail: `${detail}, but the move to ${state} failed: ${e.message}`, verified: false, createdId: created.id };
        }
      }
      return { status: 'applied', detail, verified, createdId: created.id };
    }
    case 'add_link': {
      const { kind, targetId, prId } = a.payload;
      const wi = await adapter.getWorkItem(a.workItemId);
      if (kind === 'parent') {
        // One parent only: replace the parent the plan saw (fromParentId, null = none), never another one.
        if (wi.parentId === targetId) return { status: 'skipped', detail: `#${targetId} is already the parent` };
        const planned = a.payload.fromParentId ?? null;
        if ((wi.parentId ?? null) !== planned) {
          return { status: 'skipped', detail: `parent changed since the plan (now ${wi.parentId ? `#${wi.parentId}` : 'none'}, planned ${planned ? `#${planned}` : 'none'})` };
        }
        await adapter.setParent(a.workItemId, targetId, planned);
        const back = await adapter.getWorkItem(a.workItemId);
        return { status: 'applied', detail: `set parent to ${targetId}${planned ? ` (was ${planned})` : ''}`, verified: back.parentId === targetId };
      }
      const has = (w) => (w.relations || []).some((r) => (kind === 'pullRequest' ? r.kind === 'pullRequest' && r.prId === prId : r.kind === kind && r.targetId === targetId));
      if (has(wi)) return { status: 'skipped', detail: 'link already exists' };
      if (kind === 'pullRequest') await adapter.addPullRequestLink(a.workItemId, { projectId: ctx.projectId, repositoryId: ctx.repositoryId, prId });
      else await adapter.addRelation(a.workItemId, kind, targetId);
      const back = await adapter.getWorkItem(a.workItemId);
      return { status: 'applied', detail: kind === 'pullRequest' ? `linked PR ${prId}` : `added ${kind} link to ${targetId}`, verified: has(back) };
    }
    case 'update_wiki': {
      const { path: pagePath, content, eTag } = a.payload;
      if (String(pagePath).startsWith('repo:/')) return { status: 'skipped', detail: 'repository docs are edited in the repository, not via the wiki API' };
      const current = await readWikiPage(adapter, pagePath);
      if (!current && eTag) return { status: 'skipped', detail: 'wiki page no longer exists since it was read' };
      if (current && eTag && current.eTag && current.eTag !== eTag) return { status: 'skipped', detail: 'wiki page changed since it was read (eTag drift)' };
      if (current && current.content === content) return { status: 'skipped', detail: 'page already has this content' };
      await adapter.updateWikiPage(pagePath, content, current ? current.eTag : null);
      const back = await adapter.getWikiPage(pagePath);
      return { status: 'applied', detail: `${current ? 'updated' : 'created'} wiki page ${pagePath}`, verified: back.content === content };
    }
    case 'queue_pipeline_run':
      return queuePipelineRun(a, adapter);
    default:
      return { status: 'skipped', detail: `unsupported action type ${a.type}` };
  }
}

const RUNNING_BUILD = ['notStarted', 'inProgress', 'postponed'];
const shortBranch = (ref) => String(ref || '').replace(/^refs\/heads\//, '');

/** Queue a pipeline run: validate, skip when one is already queued/running or the commit already passed, read back. */
async function queuePipelineRun(a, adapter) {
  const { definitionId, definitionName, sourceBranch, sourceVersion } = a.payload || {};
  if (!Number.isInteger(definitionId) || definitionId <= 0) return { status: 'skipped', detail: 'payload.definitionId must be a positive whole number' };
  if (!/^refs\/heads\/\S+$/.test(String(sourceBranch || ''))) return { status: 'skipped', detail: `payload.sourceBranch must be a branch ref (refs/heads/...), got "${sourceBranch || ''}"` };
  if (sourceVersion && !/^[0-9a-f]{7,40}$/i.test(String(sourceVersion))) return { status: 'skipped', detail: 'payload.sourceVersion must be a commit SHA' };
  if (typeof adapter.queueBuild !== 'function') return { status: 'skipped', detail: `adapter "${adapter.kind}" cannot queue pipeline runs` };
  const recent = (await adapter.listBuilds({ definitionIds: [definitionId], branchName: sourceBranch, top: 10 })) || [];
  const running = recent.find((r) => RUNNING_BUILD.includes(r.status));
  if (running) return { status: 'skipped', detail: `a run is already queued or running (#${running.buildNumber || running.id})` };
  if (sourceVersion) {
    const ts = (r) => String(r.finishTime || r.queueTime || '');
    const same = recent.filter((r) => r.status === 'completed' && r.result && r.result !== 'canceled' && lc(r.sourceVersion) === lc(sourceVersion))
      .sort((x, y) => ts(y).localeCompare(ts(x)));
    if (same[0] && ['succeeded', 'partiallySucceeded'].includes(same[0].result)) return { status: 'skipped', detail: `already passed on ${String(sourceVersion).slice(0, 7)} (run ${same[0].buildNumber || same[0].id})` };
  }
  const created = await adapter.queueBuild({ definitionId, sourceBranch, sourceVersion: sourceVersion || undefined });
  const back = await adapter.getBuild(created.id);
  const name = definitionName || (back && back.definitionName) || `definition ${definitionId}`;
  return { status: 'applied', detail: `queued run ${(back && back.buildNumber) || created.buildNumber || created.id} of ${name} on ${shortBranch(sourceBranch)}`,
    verified: Boolean(back && back.id === created.id && back.definitionId === definitionId), createdId: created.id };
}

async function readWikiPage(adapter, pagePath) {
  try {
    return await adapter.getWikiPage(pagePath);
  } catch (e) {
    if (e && e.status === 404) return null;
    throw e;
  }
}

function describe(a) {
  switch (a.type) {
    case 'update_state': return `would change #${a.workItemId} state ${a.payload.from} -> ${a.payload.to}`;
    case 'add_comment': return `would add a comment to #${a.workItemId} (${String(a.payload.html).length} chars)`;
    case 'add_link': if (a.payload.kind === 'parent') return `would set the parent of #${a.workItemId} to ${a.payload.targetId}${a.payload.fromParentId ? ` (was ${a.payload.fromParentId})` : ''}`;
      return `would link #${a.workItemId} to ${a.payload.kind === 'pullRequest' ? `PR ${a.payload.prId}` : `${a.payload.kind} ${a.payload.targetId}`}`;
    case 'update_fields': return `would update ${Object.keys(a.payload.fields || {}).join(', ')} on #${a.workItemId}`;
    case 'create_work_item': {
      const p = a.payload;
      const extra = [p.state ? `then move it to ${p.state}` : '', (p.relations || []).length ? `with ${p.relations.length} link(s)` : ''].filter(Boolean).join(', ');
      return `would create ${p.type} "${(p.fields || {})['System.Title'] || ''}"${extra ? ` (${extra})` : ''}`;
    }
    case 'update_wiki': return `would update wiki page ${a.payload.path}`;
    case 'queue_pipeline_run': {
      const p = a.payload || {};
      return `would queue a run of ${p.definitionName || `definition ${p.definitionId}`} on ${shortBranch(p.sourceBranch)}${p.sourceVersion ? ` at ${String(p.sourceVersion).slice(0, 7)}` : ''}`;
    }
    default: return `unsupported action type ${a.type}`;
  }
}

function appendLog(logDir, records) {
  if (!logDir) return null;
  fs.mkdirSync(logDir, { recursive: true });
  const file = path.join(logDir, 'actions.jsonl');
  fs.appendFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
}

/**
 * @param {object} plan
 * @param {{adapter?: object, policies: object, approve?: 'all'|string[], execute?: boolean, snapshot?: object,
 *          config?: object, logDir?: string|null, now?: Date}} opts
 */
async function executePlan(plan, { adapter = null, policies, approve = [], execute = false, snapshot = {}, config = null, logDir = path.join('.sage', 'logs'), now = new Date() }) {
  const results = [];
  const snap = { ...snapshot, processStates: { ...((snapshot && snapshot.processStates) || {}) } };
  for (const a of plan.actions || []) {
    const base = { id: a.id, type: a.type, workItemId: a.workItemId ?? null };
    let r;
    if (!ACTION_TYPES.includes(a.type)) r = { status: 'skipped', detail: `unsupported action type ${a.type}`, verified: null };
    else {
      const ap = isApproved(a, approve, policies);
      if (!ap.ok) r = { status: 'not-approved', detail: ap.why, verified: null };
      else if (!execute) r = { status: 'dry-run', detail: describe(a), verified: null };
      else if (policies.mode === 'read-only') r = { status: 'skipped', detail: 'policies.mode is read-only — writes refused', verified: null };
      else if (!adapter) r = { status: 'failed', detail: 'no adapter available for execution', verified: false };
      else {
        try {
          r = await runAction(a, { adapter, policies, snapshot: snap, config, plan, now });
          if (r.verified === undefined) r.verified = null;
          if (r.status === 'applied' && r.verified === false) r.detail += ' (read-back did not confirm the change)';
        } catch (e) {
          r = { status: 'failed', detail: e.message, verified: false };
        }
      }
    }
    results.push({ ...base, ...r });
  }
  const summary = results.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {});
  const ts = now.toISOString();
  const logFile = appendLog(logDir, results.map((r) => ({ ts, planId: plan.planId, execute: Boolean(execute), ...r })));
  return { planId: plan.planId, execute: Boolean(execute), results, summary, logFile };
}

module.exports = { executePlan, isApproved, describe };
