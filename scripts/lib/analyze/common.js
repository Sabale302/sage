'use strict';
/**
 * Small helpers shared by analyzers: type groups, sprint timing, work-item lookups.
 */
const { toDate, daysBetween, DAY_MS } = require('../util');
const states = require('../states');

function typeGroup(type, config) {
  const t = (config && config.workItems && config.workItems.types) || {};
  for (const [group, names] of Object.entries(t)) if ((names || []).includes(type)) return group;
  return 'other';
}
const isRequirement = (wi, config) => typeGroup(wi.type, config) === 'requirement';
const isBug = (wi, config) => typeGroup(wi.type, config) === 'bug';
const isTask = (wi, config) => typeGroup(wi.type, config) === 'task';
const isPortfolio = (wi, config) => ['feature', 'epic'].includes(typeGroup(wi.type, config));

function byId(snapshot) {
  return new Map((snapshot.workItems || []).map((w) => [w.id, w]));
}

function sprintItems(snapshot) {
  return (snapshot.workItems || []).filter((w) => w.inSprint);
}

/** Weekdays (Mon-Fri) between two dates, fractional days ignored. */
function weekdays(a, b) {
  const da = toDate(a);
  const db = toDate(b);
  if (!da || !db || db <= da) return 0;
  let n = 0;
  const d = new Date(Date.UTC(da.getUTCFullYear(), da.getUTCMonth(), da.getUTCDate()));
  const end = new Date(Date.UTC(db.getUTCFullYear(), db.getUTCMonth(), db.getUTCDate()));
  while (d <= end) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) n++;
    d.setTime(d.getTime() + DAY_MS);
  }
  return n;
}

/** Facts about sprint timing. Returns null when no sprint or dates are missing. */
function sprintTiming(sprint, now) {
  if (!sprint || !toDate(sprint.startDate) || !toDate(sprint.finishDate)) return null;
  const start = toDate(sprint.startDate);
  // Azure DevOps finish dates are the last day of the sprint (00:00) — count the full day.
  const finish = new Date(toDate(sprint.finishDate).getTime() + DAY_MS);
  const total = daysBetween(start, finish);
  const elapsed = Math.min(Math.max(daysBetween(start, now), 0), total);
  return {
    start: start.toISOString(),
    finish: toDate(sprint.finishDate).toISOString(),
    totalDays: Math.round(total),
    elapsedDays: Math.round(elapsed * 10) / 10,
    remainingDays: Math.round((total - elapsed) * 10) / 10,
    elapsedFraction: total > 0 ? Math.round((elapsed / total) * 100) / 100 : null,
    remainingWeekdays: weekdays(now > start ? now : start, toDate(sprint.finishDate)),
    totalWeekdays: weekdays(start, toDate(sprint.finishDate)),
  };
}

function isBlocked(wi, config) {
  if (wi.blocked === true) return true;
  const tags = (config.workItems && config.workItems.blockedTags) || [];
  return (wi.tags || []).some((t) => tags.includes(t));
}

function estimateOf(wi, config) {
  if (typeof wi.storyPoints === 'number') return { kind: 'points', value: wi.storyPoints };
  if (isTask(wi, config)) {
    if (typeof wi.remainingWork === 'number') return { kind: 'hours', value: wi.remainingWork };
    if (typeof wi.originalEstimate === 'number') return { kind: 'hours', value: wi.originalEstimate };
  }
  return null;
}

/** Bound helpers so analyzers can write cat(wi) instead of passing snapshot/config each time. */
function stateHelpers(snapshot, config) {
  return {
    cat: (wi) => states.categoryOf(wi.state, wi.type, snapshot, config),
    isDone: (wi) => states.isDone(wi, snapshot, config),
    isOpen: (wi) => states.isOpen(wi, snapshot, config),
    isInProgress: (wi) => states.isInProgress(wi, snapshot, config),
    isProposed: (wi) => states.isProposed(wi, snapshot, config),
    isRemoved: (wi) => states.isRemoved(wi, snapshot, config),
  };
}

const latest = (...dates) => {
  const ds = dates.map(toDate).filter(Boolean);
  return ds.length ? new Date(Math.max(...ds.map((d) => d.getTime()))).toISOString() : null;
};

module.exports = {
  typeGroup,
  isRequirement,
  isBug,
  isTask,
  isPortfolio,
  byId,
  sprintItems,
  weekdays,
  sprintTiming,
  isBlocked,
  estimateOf,
  stateHelpers,
  latest,
};
