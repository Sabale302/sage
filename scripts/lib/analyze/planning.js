'use strict';
/**
 * Sprint planning data pack: ready / not-ready backlog items, historical velocity (only from
 * recorded history) and capacity (only if collected). A reference cut line is shown only when real
 * velocity data exists — it is a conversation aid, not a commitment or prediction.
 */
const { createFindings, wiLabel } = require('./findings');
const { velocityFromHistory } = require('./sprint-health');
const C = require('./common');
const { isBlank, toDate } = require('../util');

function readiness(wi, config) {
  const missing = [];
  if (C.isRequirement(wi, config) && isBlank(wi.acceptanceCriteria)) missing.push('acceptance criteria');
  if (!C.estimateOf(wi, config)) missing.push('estimate');
  if (wi.priority === null || wi.priority === undefined) missing.push('priority');
  return missing;
}

function order(a, b) {
  const bp = (x) => (typeof x.backlogPriority === 'number' ? x.backlogPriority : Infinity);
  const pr = (x) => (typeof x.priority === 'number' ? x.priority : Infinity);
  return bp(a) - bp(b) || pr(a) - pr(b) || a.id - b.id;
}

function analyze(snapshot, ctx) {
  const { config } = ctx;
  const S = C.stateHelpers(snapshot, config);
  const F = createFindings('PLAN', 'planning');
  const gaps = [];
  const candidates = (snapshot.workItems || [])
    .filter((w) => (C.isRequirement(w, config) || C.isBug(w, config)) && S.isProposed(w) && !w.inSprint)
    .sort(order);
  const ready = [];
  const unready = [];
  for (const wi of candidates) {
    const missing = readiness(wi, config);
    const row = { id: wi.id, type: wi.type, title: wi.title, state: wi.state, storyPoints: wi.storyPoints ?? null, priority: wi.priority ?? null, missing };
    (missing.length ? unready : ready).push(row);
  }
  for (const u of unready) {
    F.add({ rule: 'not-ready-for-planning', severity: 'low', title: `${wiLabel(u)} is not ready for planning`, workItemIds: [u.id], source: 'azure-boards',
      evidence: [`missing: ${u.missing.join(', ')}`], recommendation: 'Refine before Sprint Planning or leave it out of the forecast.', confidence: 1 });
  }
  if (!candidates.length) gaps.push('no proposed backlog items outside the current sprint were found');

  const velocity = velocityFromHistory(snapshot);
  if (!velocity) gaps.push('insufficient historical data — no velocity reference or cut line');
  let cutLine = null;
  if (velocity) {
    let sum = 0;
    const within = [];
    for (const r of ready) {
      if (typeof r.storyPoints !== 'number') break;
      if (sum + r.storyPoints > velocity.average) break;
      sum += r.storyPoints;
      within.push(r.id);
    }
    cutLine = { basis: `average completed points of ${velocity.sprints.length} past sprint(s) = ${velocity.average}`, itemIds: within, points: sum,
      note: 'Reference only: ordered ready items that fit within historical average velocity. The team decides the forecast.' };
  }
  const next = (snapshot.iterations || []).filter((it) => it.timeFrame === 'future' && toDate(it.startDate)).sort((a, b) => toDate(a.startDate) - toDate(b.startDate))[0] || null;
  let capacity = null;
  if (snapshot.capacity && snapshot.capacity.length) {
    const days = next ? C.weekdays(next.startDate, next.finishDate) : null;
    capacity = { sprint: next ? next.name : null, weekdays: days, members: snapshot.capacity.map((c) => ({ member: c.member, capacityPerDay: c.capacityPerDay,
      hours: days !== null ? c.capacityPerDay * days : null, daysOffEntries: (c.daysOff || []).length })),
    note: 'Capacity collected for the current sprint; days off for the next sprint are not included.' };
  } else gaps.push('team capacity not available');
  const metrics = { nextSprint: next, readyCount: ready.length, unreadyCount: unready.length, ready, unready, velocity, cutLine, capacity };
  return { findings: F.list(), metrics, gaps };
}

module.exports = { analyze, readiness };
