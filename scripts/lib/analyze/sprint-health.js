'use strict';
/**
 * Module E — Sprint health. Reports facts about the current sprint: progress by state category,
 * elapsed time, risks (blocked, stale, unassigned, unestimated, scope creep, carryover, dependencies,
 * workload). No predictions: velocity is shown only from recorded history.
 */
const { createFindings, wiLabel } = require('./findings');
const { buildActivityIndex, hasRelatedEvidence } = require('./evidence');
const C = require('./common');
const { CATEGORIES } = require('../states');
const { toDate, daysBetween, isoDate, isBlank, round, groupBy } = require('../util');

function velocityFromHistory(snapshot) {
  const sprints = ((snapshot.history && snapshot.history.sprints) || []).filter((s) => typeof s.completedPoints === 'number');
  if (!sprints.length) return null;
  const pts = sprints.map((s) => s.completedPoints);
  return {
    basis: 'snapshot.history.sprints (completed points recorded per past sprint)',
    sprints: sprints.map((s) => ({ name: s.name, completedPoints: s.completedPoints, totalPoints: s.totalPoints ?? null, completedCount: s.completedCount ?? null })),
    average: round(pts.reduce((a, b) => a + b, 0) / pts.length, 1),
    min: Math.min(...pts),
    max: Math.max(...pts),
  };
}

function analyze(snapshot, { config, policies, now = new Date() }) {
  const F = createFindings('HEALTH', 'health');
  const gaps = [];
  const th = policies.thresholds;
  const S = C.stateHelpers(snapshot, config);
  const sprint = snapshot.sprint;
  const metrics = { sprint: null };
  if (!sprint) {
    gaps.push('no current sprint in snapshot — sprint health not analyzed (configure sprint.current or team iterations)');
    return { findings: [], metrics, gaps };
  }
  const items = C.sprintItems(snapshot);
  const timing = C.sprintTiming(sprint, now);
  metrics.sprint = { name: sprint.name, path: sprint.path, ...(timing || {}) };
  if (!timing) gaps.push('sprint start/finish dates missing — elapsed-time checks skipped');
  if (!items.length) gaps.push('no work items found in the current sprint');

  // Progress by state category.
  const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, { count: 0, points: 0, estimated: 0 }]));
  byCategory.Unknown = { count: 0, points: 0, estimated: 0 };
  const req = items.filter((w) => !C.isTask(w, config));
  for (const wi of items) {
    const c = S.cat(wi) || 'Unknown';
    byCategory[c].count++;
    if (typeof wi.storyPoints === 'number') {
      byCategory[c].points += wi.storyPoints;
      byCategory[c].estimated++;
    }
  }
  const estimated = req.filter((w) => typeof w.storyPoints === 'number');
  const totalPts = estimated.reduce((s, w) => s + w.storyPoints, 0);
  const donePts = estimated.filter((w) => S.isDone(w)).reduce((s, w) => s + w.storyPoints, 0);
  metrics.progress = {
    byCategory,
    itemCount: items.length,
    doneCount: items.filter((w) => S.isDone(w)).length,
    estimateCoverage: { estimated: estimated.length, total: req.length, note: 'story points counted only for estimated backlog items (tasks excluded)' },
    points: estimated.length ? { done: donePts, total: totalPts, percentDone: totalPts ? round((donePts / totalPts) * 100, 0) : null } : null,
    remainingWorkHours: items.filter((w) => C.isTask(w, config) && typeof w.remainingWork === 'number' && !S.isDone(w)).reduce((s, w) => s + w.remainingWork, 0),
  };
  if (!estimated.length && req.length) gaps.push('no sprint backlog items are estimated — point-based progress unavailable');

  const index = buildActivityIndex(snapshot, config);
  const wiMap = C.byId(snapshot);

  for (const wi of items) {
    const ev = index.get(wi.id);
    if (S.isDone(wi) || S.isRemoved(wi)) continue;
    if (C.isBlocked(wi, config)) {
      F.add({ rule: 'blocked-item', severity: 'high', title: `${wiLabel(wi)} is blocked`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: [wi.blocked === true ? 'Blocked field = Yes' : `tags: ${(wi.tags || []).join(', ')}`, `assigned to ${wi.assignedTo || 'nobody'}`, `state ${wi.state}`],
        recommendation: 'Raise in the Daily Scrum; identify who can remove the impediment and by when.', confidence: 1 });
    }
    if (!wi.assignedTo) {
      F.add({ rule: 'unassigned-sprint-item', severity: 'medium', title: `${wiLabel(wi)} in the sprint has no assignee`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: [`state ${wi.state}`, `iteration ${wi.iterationPath}`], recommendation: 'Agree an owner or move it back to the Product Backlog.', confidence: 1 });
    }
    if (!C.isTask(wi, config) && !C.estimateOf(wi, config)) {
      F.add({ rule: 'missing-estimate', severity: 'low', title: `${wiLabel(wi)} in the sprint has no estimate`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: ['story points / effort empty'], recommendation: 'Estimate the item with the team.', confidence: 1 });
    }
    if (C.isRequirement(wi, config) && isBlank(wi.acceptanceCriteria)) {
      F.add({ rule: 'missing-acceptance-criteria', severity: 'medium', title: `${wiLabel(wi)} has no acceptance criteria`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: ['Acceptance Criteria field is empty'], recommendation: 'Agree acceptance criteria with the Product Owner before further work.', confidence: 1 });
    }
    if (S.isInProgress(wi)) {
      const last = C.latest(wi.changedDate, ev.lastActivity);
      const idle = daysBetween(last, now);
      if (idle !== null && idle > th.staleDays) {
        F.add({ rule: 'stale-in-progress', severity: 'medium', title: `${wiLabel(wi)} in ${wi.state} with no activity for ${Math.floor(idle)} days`, workItemIds: [wi.id], source: 'combined',
          evidence: [`last board change ${isoDate(wi.changedDate)}`, ev.lastActivity ? `last dev activity ${isoDate(ev.lastActivity)}` : 'no linked dev activity', `threshold ${th.staleDays} days`],
          recommendation: 'Check whether the item is blocked or should be re-planned.', confidence: 0.9 });
      }
      if (!hasRelatedEvidence(index, wi, wiMap) && (snapshot.git || {}).available) {
        F.add({ rule: 'in-progress-no-activity', severity: 'medium', title: `${wiLabel(wi)} is ${wi.state} but has no linked code activity`, workItemIds: [wi.id], source: 'combined',
          evidence: [`state ${wi.state}`, `no commit, branch or PR references #${wi.id} in the lookback window`],
          recommendation: 'Confirm the work is happening (and link branches/commits) or move it back.', confidence: 0.8 });
      }
    }
    if (S.isProposed(wi) && timing && timing.elapsedFraction !== null && timing.elapsedFraction >= th.notStartedAfterSprintFraction) {
      F.add({ rule: 'not-started-late', severity: 'medium', title: `${wiLabel(wi)} not started with ${Math.round(timing.elapsedFraction * 100)}% of the sprint elapsed`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: [`state ${wi.state}`, `${timing.elapsedDays} of ${timing.totalDays} days elapsed`], recommendation: 'Discuss whether the item can still be completed this sprint.', confidence: 1 });
    }
    // Dependencies.
    for (const r of (wi.relations || []).filter((x) => x.kind === 'predecessor')) {
      const pred = wiMap.get(r.targetId);
      if (!pred) continue;
      if (!S.isDone(pred)) {
        F.add({ rule: 'dependency-not-done', severity: S.isInProgress(wi) ? 'high' : 'medium', title: `${wiLabel(wi)} depends on ${wiLabel(pred)} which is ${pred.state}`,
          workItemIds: [wi.id, pred.id], source: 'azure-boards', evidence: [`predecessor ${wiLabel(pred)} "${pred.title}" state ${pred.state}`, `${pred.inSprint ? 'in' : 'not in'} current sprint`],
          recommendation: 'Sequence the predecessor first or negotiate scope.', confidence: 1 });
      }
    }
  }

  // Scope creep and carryover.
  const start = toDate(sprint.startDate);
  const hasHistory = items.some((w) => w.history && Array.isArray(w.history.iterationChanges));
  let creep = 0;
  let carry = 0;
  for (const wi of items) {
    const created = toDate(wi.createdDate);
    const changes = ((wi.history && wi.history.iterationChanges) || []).filter((c) => c.to === sprint.path);
    const movedInLate = changes.find((c) => toDate(c.date) > start && toDate(c.date) - start > 86400000);
    const fromPrevSprint = changes.find((c) => c.from && c.from !== sprint.path && (snapshot.iterations || []).some((it) => it.path === c.from && toDate(it.finishDate) < start));
    if (start && created && created > new Date(start.getTime() + 86400000)) {
      creep++;
      F.add({ rule: 'scope-creep', severity: 'medium', title: `${wiLabel(wi)} was created after the sprint started`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: [`created ${isoDate(wi.createdDate)}`, `sprint started ${isoDate(sprint.startDate)}`], recommendation: 'Make the scope change visible; confirm the Sprint Goal is still achievable.', confidence: 1 });
    } else if (movedInLate) {
      creep++;
      F.add({ rule: 'scope-creep', severity: 'medium', title: `${wiLabel(wi)} was added to the sprint after it started`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: [`moved from ${movedInLate.from || 'none'} on ${isoDate(movedInLate.date)}`, `sprint started ${isoDate(sprint.startDate)}`], recommendation: 'Make the scope change visible; confirm the Sprint Goal is still achievable.', confidence: 1 });
    }
    if (fromPrevSprint) {
      carry++;
      F.add({ rule: 'carryover', severity: 'low', title: `${wiLabel(wi)} was carried over from ${fromPrevSprint.from.split('\\').pop()}`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: [`moved from ${fromPrevSprint.from} on ${isoDate(fromPrevSprint.date)}`], recommendation: 'Discuss why it carried over in the Retrospective.', confidence: 1 });
    }
  }
  metrics.scope = { createdOrAddedAfterStart: creep, carriedOver: hasHistory ? carry : null };
  if (!hasHistory) gaps.push('work-item history not collected (collect --updates) — carryover and mid-sprint additions not fully analyzed');

  // Workload.
  const open = items.filter((w) => S.isOpen(w) && w.assignedTo);
  const load = [];
  for (const [person, list] of groupBy(open, (w) => w.assignedTo)) {
    const wip = list.filter((w) => S.isInProgress(w)).length;
    const remaining = list.filter((w) => typeof w.remainingWork === 'number').reduce((s, w) => s + w.remainingWork, 0);
    const cap = (snapshot.capacity || []).find((c) => c.member === person);
    const available = cap && timing ? cap.capacityPerDay * timing.remainingWeekdays : null;
    load.push({ person, openItems: list.length, inProgress: wip, remainingWorkHours: remaining, availableHours: available });
    if (wip > th.wipPerPerson) {
      F.add({ rule: 'wip-limit-exceeded', severity: 'medium', key: person, title: `${person} has ${wip} items in progress (limit ${th.wipPerPerson})`, source: 'azure-boards',
        workItemIds: list.filter((w) => S.isInProgress(w)).map((w) => w.id), evidence: list.filter((w) => S.isInProgress(w)).map((w) => `${wiLabel(w)} ${w.state}`),
        recommendation: 'Finish work before starting new work; swarm on the oldest item.', confidence: 1 });
    }
    if (available !== null && remaining > available * th.overloadFactor) {
      F.add({ rule: 'capacity-overload', severity: 'high', key: person, title: `${person} has ${remaining}h remaining work vs ${available}h capacity left`, source: 'azure-boards',
        workItemIds: list.map((w) => w.id), evidence: [`remaining work ${remaining}h`, `capacity ${cap.capacityPerDay}h/day x ${timing.remainingWeekdays} weekdays`, `overload factor ${th.overloadFactor}`],
        recommendation: 'Rebalance tasks or renegotiate scope with the Product Owner.', confidence: 0.9 });
    }
  }
  metrics.workload = load;
  if (!snapshot.capacity) gaps.push('team capacity not available — capacity-based overload check skipped');

  const velocity = velocityFromHistory(snapshot);
  metrics.velocity = velocity;
  if (!velocity) gaps.push('insufficient historical data — velocity not reported');
  return { findings: F.list(), metrics, gaps };
}

module.exports = { analyze, velocityFromHistory };
