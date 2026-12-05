'use strict';
/**
 * Push local backlog status to the linked Azure DevOps tickets. One direction only: file → board.
 * Pure: builds findings with update_state actions; lib/plan.js and lib/execute.js approve and write them.
 *
 *   local status in inProgressStatuses + ticket Proposed             → the workStarted state
 *   local status in doneStatuses       + ticket Proposed/InProgress  → the completion state (honours qaSignOff)
 *   local status in droppedStatuses    + ticket Proposed/InProgress  → the first Removed state
 *                                                                     (policies usually protect Removed: the plan skips it)
 *
 * A ticket is never moved backwards, and an open local item never reopens a ticket.
 */
const { createFindings, makeAction } = require('./analyze/findings');

const lower = (list) => new Set((list || []).map((s) => String(s).toLowerCase()));

/** Board event the local status asks for, or null. Dropped wins over done (dropped is in doneStatuses too). */
function wantedEvent(status, cfg) {
  if (!status) return null;
  if (lower(cfg.droppedStatuses).has(status)) return 'removed';
  if (lower(cfg.doneStatuses).has(status)) return 'done';
  if (lower(cfg.inProgressStatuses).has(status)) return 'started';
  return null;
}

/** Ticket categories from which each event is a move forward. */
const MOVES_FROM = { started: ['Proposed'], done: ['Proposed', 'InProgress'], removed: ['Proposed', 'InProgress'] };

function stateFinding(F, item, wi, to, cfg) {
  const evidence = [`${cfg.path || 'local backlog'} line ${item.line}: ${item.slug} (${item.id}) has status "${item.status}"`, `#${wi.id} is ${wi.state}`];
  F.add({
    rule: 'local-status-not-on-board',
    severity: 'medium',
    title: `#${wi.id} is ${wi.state} but ${item.id} is ${item.status}`,
    evidence,
    workItemIds: [wi.id],
    recommendation: `Move #${wi.id} to ${to}`,
    automatable: true,
    confidence: 1,
    data: { localId: item.id },
    proposedActions: [makeAction({
      type: 'update_state',
      workItemId: wi.id,
      payload: { from: wi.state, to, expectedRev: Number.isInteger(wi.rev) ? wi.rev : null },
      evidence,
      confidence: 1,
      reason: `local backlog item ${item.id} is ${item.status}`,
      idempotencyKey: `update_state:${wi.id}:${to}`,
    })],
  });
}

/**
 * @param items local-backlog parse() output
 * @param workItems Map id → work item (live)
 * @param {{categoryOf: (wi) => string|null, targetFor: (event, wi) => {state: string|null, reason?: string},
 *          cfg: object, onlyId?: string|null}} opts
 * @returns {{findings: object[], blocked: {item, workItem, reason}[], unchanged: number}}
 */
function syncFindings(items, workItems, { categoryOf, targetFor, cfg, onlyId = null }) {
  const F = createFindings('LBSYNC', 'local-backlog');
  const blocked = [];
  let unchanged = 0;
  for (const item of items) {
    const wi = (!onlyId || item.id === onlyId) && item.adoId ? workItems.get(item.adoId) : null;
    if (!wi) continue;
    const event = wantedEvent(item.status, cfg);
    if (!event || !MOVES_FROM[event].includes(categoryOf(wi))) {
      unchanged++;
      continue;
    }
    const t = targetFor(event, wi);
    if (t.state) stateFinding(F, item, wi, t.state, cfg);
    else blocked.push({ item, workItem: wi, reason: t.reason || 'no target state' });
  }
  return { findings: F.list(), blocked, unchanged };
}

function renderSync(sync, plan, file) {
  const out = ['', `## Sync ${file} → Azure DevOps`, ''];
  if (!plan.actions.length && !plan.skipped.length && !sync.blocked.length) {
    out.push('Nothing to sync: every linked ticket already matches its local status, or is ahead of it.');
  }
  for (const a of plan.actions) out.push(`- ${a.id}: #${a.workItemId} ${a.payload.from} → ${a.payload.to} (${a.reason})`);
  for (const s of plan.skipped) out.push(`- skipped: #${s.action.workItemId} → ${s.action.payload.to}: ${s.reason}`);
  for (const b of sync.blocked) out.push(`- cannot sync: ${b.item.id} ↔ #${b.workItem.id}: ${b.reason}`);
  out.push('', '_File → board only. SAGE never moves a ticket back; a ticket that is ahead of the file stays as it is._', '');
  return out.join('\n') + '\n';
}

module.exports = { syncFindings, wantedEvent, renderSync };
