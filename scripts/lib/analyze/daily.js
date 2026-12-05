'use strict';
/**
 * Daily Scrum digest: per person, over the last N hours — commits, work items changed, items in
 * progress, blockers. Git author names and Azure DevOps display names are shown as recorded; they are
 * matched only when identical (no guessing).
 */
const { createFindings, wiLabel } = require('./findings');
const C = require('./common');
const { toDate, isoDate } = require('../util');

function analyze(snapshot, ctx, { hours = 24 } = {}) {
  const { config, now = new Date() } = ctx;
  const S = C.stateHelpers(snapshot, config);
  const F = createFindings('DAILY', 'daily');
  const gaps = [];
  const since = new Date(now.getTime() - hours * 3600000);
  const inWindow = (d) => toDate(d) && toDate(d) >= since && toDate(d) <= now;
  const people = new Map();
  const person = (name) => {
    const key = name || 'Unassigned';
    if (!people.has(key)) people.set(key, { name: key, commits: [], itemsChanged: [], inProgress: [], blocked: [] });
    return people.get(key);
  };
  const git = snapshot.git || {};
  if (!git.available) gaps.push('git data unavailable — commits not included');
  for (const c of git.commits || []) {
    if (c.isMerge || !inWindow(c.date)) continue;
    person(c.author).commits.push({ sha: String(c.sha).slice(0, 7), subject: c.subject, date: c.date });
  }
  const scope = snapshot.sprint ? C.sprintItems(snapshot) : snapshot.workItems || [];
  if (!snapshot.sprint) gaps.push('no current sprint — digest covers all collected work items');
  for (const wi of snapshot.workItems || []) {
    if (inWindow(wi.changedDate)) person(wi.changedBy).itemsChanged.push({ id: wi.id, title: wi.title, state: wi.state, changedDate: wi.changedDate });
  }
  for (const wi of scope) {
    if (S.isInProgress(wi)) person(wi.assignedTo).inProgress.push({ id: wi.id, title: wi.title, state: wi.state });
    if (!S.isDone(wi) && C.isBlocked(wi, config)) {
      person(wi.assignedTo).blocked.push({ id: wi.id, title: wi.title });
      F.add({ rule: 'blocked-item', severity: 'high', title: `${wiLabel(wi)} is blocked`, workItemIds: [wi.id], source: 'azure-boards',
        evidence: [`assigned to ${wi.assignedTo || 'nobody'}`, `last changed ${isoDate(wi.changedDate)}`], recommendation: 'Discuss the impediment in the Daily Scrum.', confidence: 1 });
    }
  }
  const digest = [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
  const quiet = digest.filter((p) => p.inProgress.length && !p.commits.length && !p.itemsChanged.length).map((p) => p.name);
  return { findings: F.list(), metrics: { hours, since: since.toISOString(), until: now.toISOString(), people: digest, noRecentActivity: quiet }, gaps };
}

module.exports = { analyze };
