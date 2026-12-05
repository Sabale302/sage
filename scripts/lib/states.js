'use strict';
/**
 * Work-item state categories.
 *
 * Azure Boards assigns every state to one of five categories:
 *   Proposed, InProgress, Resolved, Completed, Removed
 * SAGE resolves a state's category in this order:
 *   1. config.workItems.states.categories (explicit user mapping)
 *   2. snapshot.processStates[type] (discovered from the project's process via the API)
 *   3. Microsoft's documented default-process state names (classification only)
 * SAGE only ever WRITES state names that come from (1) or (2) — never from (3).
 */

const CATEGORIES = ['Proposed', 'InProgress', 'Resolved', 'Completed', 'Removed'];

// Default state names of the Basic, Agile, Scrum and CMMI processes. Used ONLY to classify.
const DEFAULT_PROCESS_CATEGORIES = {
  Proposed: ['New', 'To Do', 'Proposed', 'Approved'],
  InProgress: ['Active', 'Committed', 'In Progress', 'Doing', 'Open'],
  Resolved: ['Resolved'],
  Completed: ['Done', 'Closed'],
  Removed: ['Removed'],
};

const lc = (s) => String(s || '').toLowerCase();

function normalizeCategory(c) {
  const key = lc(c).replace(/[\s_-]/g, '');
  return CATEGORIES.find((x) => lc(x) === key) || null;
}

function fromMapping(state, mapping) {
  for (const [cat, names] of Object.entries(mapping || {})) {
    if ((names || []).some((n) => lc(n) === lc(state))) return normalizeCategory(cat);
  }
  return null;
}

/** @returns {{category: string|null, source: 'config'|'process'|'default'|null}} */
function categoryInfo(state, type, snapshot, config) {
  const mapping = config && config.workItems && config.workItems.states && config.workItems.states.categories;
  const fromConfig = fromMapping(state, mapping);
  if (fromConfig) return { category: fromConfig, source: 'config' };
  const proc = snapshot && snapshot.processStates && snapshot.processStates[type];
  if (proc && proc.length) {
    const hit = proc.find((s) => lc(s.name) === lc(state));
    if (hit && normalizeCategory(hit.category)) return { category: normalizeCategory(hit.category), source: 'process' };
  }
  const dflt = fromMapping(state, DEFAULT_PROCESS_CATEGORIES);
  if (dflt) return { category: dflt, source: 'default' };
  return { category: null, source: null };
}

const categoryOf = (state, type, snapshot, config) => categoryInfo(state, type, snapshot, config).category;
const cat = (wi, s, c) => categoryOf(wi.state, wi.type, s, c);

const isDone = (wi, s, c) => ['Completed', 'Resolved'].includes(cat(wi, s, c));
const isRemoved = (wi, s, c) => cat(wi, s, c) === 'Removed';
const isInProgress = (wi, s, c) => cat(wi, s, c) === 'InProgress';
const isProposed = (wi, s, c) => cat(wi, s, c) === 'Proposed';
const isOpen = (wi, s, c) => ['Proposed', 'InProgress'].includes(cat(wi, s, c));

/** States of a category for a type from verified sources only (config or discovered process). */
function verifiedStates(type, category, snapshot, config) {
  const out = [];
  const mapping = (config && config.workItems && config.workItems.states && config.workItems.states.categories) || {};
  for (const [c, names] of Object.entries(mapping)) if (normalizeCategory(c) === category) out.push(...(names || []));
  const proc = (snapshot && snapshot.processStates && snapshot.processStates[type]) || [];
  for (const s of proc) if (normalizeCategory(s.category) === category && !out.includes(s.name)) out.push(s.name);
  if (proc.length) {
    const valid = new Set(proc.map((s) => lc(s.name)));
    return out.filter((n) => valid.has(lc(n)));
  }
  return out;
}

/**
 * Resolve the target state for an event for a work-item type. Never guesses.
 *   workStarted   — the dev starts work (first verified InProgress state)
 *   workCompleted — the dev hands the work over (Resolved if it exists and preferResolved, else Completed)
 *   workDone      — the work is finished and accepted (first verified Completed state)
 *   workRemoved   — the work was dropped (first verified Removed state)
 * Returns {state, source} or {state: null, reason}.
 */
function targetState(event, type, snapshot, config) {
  const tr = (config && config.workItems && config.workItems.transitions) || {};
  const byType = (tr.byType && tr.byType[type]) || {};
  const explicit = byType[event] || tr[event];
  const proc = (snapshot && snapshot.processStates && snapshot.processStates[type]) || [];
  if (explicit) {
    if (proc.length && !proc.some((s) => lc(s.name) === lc(explicit))) {
      return { state: null, reason: `configured state "${explicit}" does not exist for type "${type}" in this process` };
    }
    return { state: explicit, source: 'config' };
  }
  if (!proc.length) {
    return { state: null, reason: `no transition configured and process states for "${type}" were not discovered` };
  }
  let candidates;
  if (event === 'workStarted') candidates = verifiedStates(type, 'InProgress', snapshot, config);
  else if (event === 'workCompleted') {
    const resolved = verifiedStates(type, 'Resolved', snapshot, config);
    candidates = tr.preferResolved !== false && resolved.length ? resolved : verifiedStates(type, 'Completed', snapshot, config);
  } else if (event === 'workDone') candidates = verifiedStates(type, 'Completed', snapshot, config);
  else if (event === 'workRemoved') candidates = verifiedStates(type, 'Removed', snapshot, config);
  else return { state: null, reason: `unknown event ${event}` };
  if (!candidates.length) return { state: null, reason: `process for "${type}" has no state for ${event}` };
  return { state: candidates[0], source: 'process' };
}

/**
 * Where a dev's finished (merged) work should go, honouring workItems.transitions.qaSignOff:
 *   true  — QA signs tickets off: stop at the hand-off state (workCompleted); never propose a Completed state.
 *   false — no QA: the dev may finish the ticket, so go to workDone.
 *   null  — not set: workCompleted as configured (the behaviour before this setting existed).
 * Returns targetState()'s shape; with qaSignOff true and no hand-off state, {state: null, reason, waitingForQa: true}.
 */
function completionTarget(type, snapshot, config) {
  const tr = (config && config.workItems && config.workItems.transitions) || {};
  if (tr.qaSignOff === false) return targetState('workDone', type, snapshot, config);
  const t = targetState('workCompleted', type, snapshot, config);
  if (tr.qaSignOff === true && t.state && categoryOf(t.state, type, snapshot, config) === 'Completed') {
    return {
      state: null,
      waitingForQa: true,
      reason: `QA moves "${type}" tickets to "${t.state}" in this project; set workItems.transitions.workCompleted (or byType) to your hand-off state, e.g. "Ready for QA"`,
    };
  }
  return t;
}

function usedDefaultClassification(snapshot, config) {
  return (snapshot.workItems || []).some((wi) => categoryInfo(wi.state, wi.type, snapshot, config).source === 'default');
}

module.exports = {
  CATEGORIES,
  DEFAULT_PROCESS_CATEGORIES,
  categoryOf,
  categoryInfo,
  isDone,
  isRemoved,
  isInProgress,
  isProposed,
  isOpen,
  verifiedStates,
  targetState,
  completionTarget,
  usedDefaultClassification,
};
