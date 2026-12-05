'use strict';
/**
 * Module H — Backlog refinement. Checks readiness/quality of open backlog items. Rewrite drafts are
 * offered only as suggestion text (with explicit placeholders) — never as automatic actions.
 */
const { createFindings, wiLabel } = require('./findings');
const C = require('./common');
const { stripHtml, isBlank, textSimilarity, round } = require('../util');
const { acFormatProblem } = require('../quality');

const VAGUE = /^(fix|update|change|misc|stuff|todo|tbd|test|bug|issue|task|work|various|cleanup|wip)\b/i;

function titleProblems(title, th) {
  const t = String(title || '').trim();
  const out = [];
  if (t.length < th.minTitleLength) out.push(`title shorter than ${th.minTitleLength} characters`);
  if (t.length > th.maxTitleLength) out.push(`title longer than ${th.maxTitleLength} characters`);
  if (VAGUE.test(t) && t.split(/\s+/).length <= 3) out.push('title is vague (generic verb with little context)');
  if (t.length > 6 && t === t.toUpperCase() && /[A-Z]/.test(t)) out.push('title is all upper case');
  return out;
}

function acDraft(wi) {
  return [
    `Draft acceptance criteria for "${wi.title}" (placeholders — confirm with the Product Owner):`,
    '- Given <context>, when <action>, then <observable outcome>.',
    '- Given <edge case>, when <action>, then <expected handling>.',
  ].join('\n');
}

const hasPriority = (w) => Boolean(w) && typeof w.priority === 'number';

function dependentsOf(wi, snapshot, wiMap) {
  const ids = new Set((wi.relations || []).filter((r) => r.kind === 'successor').map((r) => r.targetId));
  for (const w of snapshot.workItems || []) {
    if ((w.relations || []).some((r) => r.kind === 'predecessor' && r.targetId === wi.id)) ids.add(w.id);
  }
  return [...ids].map((id) => wiMap.get(id)).filter(hasPriority);
}

function linkedEvidence(wi, snapshot, wiMap) {
  const parent = wi.parentId ? wiMap.get(wi.parentId) : null;
  const out = hasPriority(parent) ? [{ item: parent, text: `parent ${wiLabel(parent)} has priority ${parent.priority}` }] : [];
  for (const d of dependentsOf(wi, snapshot, wiMap)) out.push({ item: d, text: `it blocks ${wiLabel(d)}, which has priority ${d.priority}` });
  return out;
}

function orderEvidence(wi, ordered) {
  if (typeof wi.backlogPriority !== 'number') return null;
  const ranked = ordered.filter((w) => w.id !== wi.id && hasPriority(w));
  const above = ranked.filter((w) => w.backlogPriority < wi.backlogPriority).pop();
  const below = ranked.find((w) => w.backlogPriority > wi.backlogPriority);
  if (!above || !below || above.priority !== below.priority) return null;
  return { item: above, text: `backlog order puts it between ${wiLabel(above)} and ${wiLabel(below)}, both priority ${above.priority}` };
}

// Linked items (parent, items it blocks) beat backlog position; among linked items the highest priority (lowest number) wins.
function priorityProposal(wi, snapshot, wiMap, ordered) {
  const linked = linkedEvidence(wi, snapshot, wiMap);
  if (linked.length) {
    const top = linked.reduce((a, b) => (b.item.priority < a.item.priority ? b : a));
    return { value: top.item.priority, basedOn: top.item.id, evidence: top.text, confidence: 0.7 };
  }
  const near = orderEvidence(wi, ordered);
  return near ? { value: near.item.priority, basedOn: near.item.id, evidence: near.text, confidence: 0.5 } : null;
}

function missingPriorityFinding(wi, proposal) {
  const base = { rule: 'missing-priority', severity: 'low', title: `${wiLabel(wi)} has no priority`, workItemIds: [wi.id], source: 'azure-boards' };
  if (!proposal) {
    return { ...base, evidence: ['Priority field is empty', 'no parent, dependency or backlog-order evidence for a priority'],
      recommendation: 'Ask the Product Owner for the priority during refinement.',
      suggestion: 'No evidence for a priority — ask the Product Owner. Do not guess a value.', confidence: 1 };
  }
  return { ...base, evidence: ['Priority field is empty', proposal.evidence],
    recommendation: 'Confirm the proposed priority with the Product Owner, then set it during refinement.',
    suggestion: `Proposed priority ${proposal.value} (to confirm): ${proposal.evidence}.`,
    data: { proposedPriority: proposal.value, basedOn: proposal.basedOn }, confidence: proposal.confidence };
}

function analyze(snapshot, { config, policies }) {
  const F = createFindings('BACKLOG', 'backlog');
  const gaps = [];
  const th = policies.thresholds;
  const S = C.stateHelpers(snapshot, config);
  const wiMap = C.byId(snapshot);
  const items = (snapshot.workItems || []).filter((w) => S.isOpen(w));
  const pbis = items.filter((w) => C.isRequirement(w, config) || C.isBug(w, config));
  const ordered = pbis.filter((w) => typeof w.backlogPriority === 'number').sort((a, b) => a.backlogPriority - b.backlogPriority);
  const metrics = { openItems: items.length, backlogItems: pbis.length, ready: 0, notReady: 0 };
  if (!items.length) gaps.push('no open work items in snapshot — backlog refinement not analyzed');

  for (const wi of pbis) {
    let ready = true;
    const probs = titleProblems(wi.title, th);
    if (probs.length) {
      F.add({ rule: 'title-quality', severity: 'low', title: `${wiLabel(wi)} title needs refinement`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: [`"${wi.title}"`, ...probs], recommendation: 'Rewrite the title to state the user-visible outcome.',
        suggestion: `Suggested format: "<user/role> can <capability> so that <benefit>" — e.g. a specific outcome instead of "${wi.title}".`, confidence: 0.9 });
    }
    const desc = stripHtml(wi.description || '');
    if (desc.length < th.minDescriptionLength) {
      ready = false;
      F.add({ rule: 'missing-description', severity: 'medium', title: `${wiLabel(wi)} has ${desc.length ? 'a very short' : 'no'} description`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: [`description length ${desc.length} (minimum ${th.minDescriptionLength})`], recommendation: 'Describe the problem, the users affected and the expected outcome.',
        suggestion: `Draft outline for "${wi.title}": Problem: <what is wrong or missing>. Who: <affected users>. Outcome: <what changes when done>.`, confidence: 1 });
    }
    if (C.isRequirement(wi, config) && isBlank(wi.acceptanceCriteria)) {
      ready = false;
      F.add({ rule: 'missing-acceptance-criteria', severity: 'medium', title: `${wiLabel(wi)} has no acceptance criteria`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: ['Acceptance Criteria field is empty'], recommendation: 'Agree acceptance criteria with the Product Owner before further work.', suggestion: acDraft(wi), confidence: 1 });
    } else if (acFormatProblem(wi.acceptanceCriteria, config)) {
      F.add({ rule: 'acceptance-criteria-format', severity: 'low', title: `${wiLabel(wi)} acceptance criteria are not in Given/When/Then form`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: ['quality.acceptanceCriteriaFormat is gherkin', 'Acceptance Criteria has no Given / When / Then'],
        recommendation: 'Rewrite each criterion as "Given <context>, when <action>, then <observable outcome>".', suggestion: acDraft(wi), confidence: 0.9 });
    }
    if (wi.priority === null || wi.priority === undefined) {
      ready = false;
      F.add(missingPriorityFinding(wi, priorityProposal(wi, snapshot, wiMap, ordered)));
    }
    if (!C.estimateOf(wi, config)) {
      ready = false;
      F.add({ rule: 'missing-estimate', severity: wi.inSprint ? 'low' : 'info', title: `${wiLabel(wi)} has no estimate`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: ['story points / effort empty'], recommendation: 'Estimate the item with the team during refinement.', confidence: 1 });
    }
    if (ready) metrics.ready++;
    else metrics.notReady++;
  }

  for (const wi of items) {
    if (wi.inSprint && !wi.assignedTo && C.isTask(wi, config)) {
      F.add({ rule: 'unassigned-sprint-item', severity: 'medium', title: `${wiLabel(wi)} in the sprint has no assignee`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: [`state ${wi.state}`], recommendation: 'Agree an owner during the Daily Scrum.', confidence: 1 });
    }
    // Hierarchy.
    const required = (config.workItems.requireParent || []).includes(wi.type);
    if (!wi.parentId && required) {
      F.add({ rule: 'missing-parent', severity: 'low', title: `${wiLabel(wi)} has no parent`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: [`${wi.type} items are expected to have a parent (${((config.workItems.hierarchy || {})[wi.type] || []).join(' or ') || 'see config'})`],
        recommendation: 'Link the item to the Feature/Epic it contributes to.', confidence: 1 });
    }
    const allowed = (config.workItems.hierarchy || {})[wi.type];
    const parent = wi.parentId ? wiMap.get(wi.parentId) : null;
    if (parent && allowed && allowed.length && !allowed.includes(parent.type)) {
      F.add({ rule: 'invalid-hierarchy', severity: 'medium', title: `${wiLabel(wi)} has a ${parent.type} parent`, workItemIds: [wi.id, parent.id], source: 'azure-boards',
        evidence: [`parent ${wiLabel(parent)} "${parent.title}"`, `allowed parent types for ${wi.type}: ${allowed.join(', ')}`],
        recommendation: `Re-parent ${wiLabel(wi)} under a ${allowed.join(' / ')}.`, confidence: 1 });
    }
  }
  // A parent in a Proposed state while a child already started or finished (all children, closed ones too).
  const behind = new Map();
  for (const child of snapshot.workItems || []) {
    const parent = child.parentId ? wiMap.get(child.parentId) : null;
    if (!parent || !S.isProposed(parent) || S.isProposed(child) || S.isRemoved(child)) continue;
    if (!behind.has(parent.id)) behind.set(parent.id, { parent, children: [] });
    behind.get(parent.id).children.push(child);
  }
  for (const { parent, children } of behind.values()) {
    // All children finished: the parent may be done too, so "move it to started" would be the wrong advice.
    const allDone = children.every((c) => S.isDone(c));
    F.add({ rule: 'parent-behind-child', severity: 'low',
      title: `${wiLabel(parent)} is ${parent.state} but its children are ${allDone ? 'done' : 'in progress or done'}`,
      workItemIds: [parent.id, ...children.map((c) => c.id)], source: 'azure-boards',
      evidence: children.map((c) => `child ${wiLabel(c)} is ${c.state}`),
      recommendation: allDone
        ? `All the children of ${wiLabel(parent)} are done: check if it has more work. If not, close it; if yes, move it to its started state.`
        : `Move ${wiLabel(parent)} to its started state (workItems.transitions.workStarted).`,
      confidence: 1 });
  }
  if (snapshot.workItems && snapshot.workItems.some((w) => w.parentId && !wiMap.has(w.parentId))) {
    gaps.push('some parent work items were not in the snapshot — their hierarchy was not validated');
  }

  // Duplicates (open backlog items).
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const sim = textSimilarity(items[i].title, items[j].title);
      if (sim >= th.duplicateTitleSimilarity) {
        F.add({ rule: 'duplicate-title', severity: 'low', title: `Possible duplicates: ${wiLabel(items[i])} and ${wiLabel(items[j])}`,
          evidence: [`"${items[i].title}"`, `"${items[j].title}"`, `title similarity ${round(sim, 2)}`], workItemIds: [items[i].id, items[j].id],
          source: 'azure-boards', recommendation: 'Review both items; close one as duplicate or clarify the difference.', confidence: round(sim, 2) });
      }
    }
  }
  return { findings: F.list(), metrics, gaps };
}

module.exports = { analyze, titleProblems };
