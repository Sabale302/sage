'use strict';
/**
 * Sprint retrospective data pack. Facts only: cycle time from activated/closed dates, PR time to
 * merge, completed vs not completed, carryover, blockers, scope change, plus discussion prompts
 * derived from findings. Nothing is inferred when dates are missing.
 */
const health = require('./sprint-health');
const { renumber } = require('./findings');
const C = require('./common');
const { toDate, daysBetween, round } = require('../util');

function stats(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return { count: s.length, median: round(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2, 1), min: round(s[0], 1), max: round(s[s.length - 1], 1),
    average: round(s.reduce((a, b) => a + b, 0) / s.length, 1) };
}

const PROMPTS = {
  'blocked-item': (n) => `${n} item(s) were blocked — what slowed resolution of impediments?`,
  'scope-creep': (n) => `${n} item(s) entered after the sprint started — how did that affect the Sprint Goal?`,
  carryover: (n) => `${n} item(s) carried over from the previous sprint — what made them hard to finish?`,
  'stale-in-progress': (n) => `${n} item(s) sat in progress without activity — was work too big or waiting on something?`,
  'wip-limit-exceeded': (n) => `${n} person(s) exceeded the WIP limit — can the team swarm more?`,
  'capacity-overload': (n) => `${n} person(s) had more remaining work than capacity — how was work distributed?`,
  'dependency-not-done': (n) => `${n} dependency issue(s) — can dependencies be identified earlier in refinement?`,
  'missing-acceptance-criteria': (n) => `${n} sprint item(s) lacked acceptance criteria — is the Definition of Ready followed?`,
  'not-started-late': (n) => `${n} item(s) had not started late in the sprint — was the forecast realistic?`,
  'in-progress-no-activity': (n) => `${n} in-progress item(s) had no linked code — is the board reflecting reality?`,
};

function analyze(snapshot, ctx) {
  const { config, now = new Date() } = ctx;
  const S = C.stateHelpers(snapshot, config);
  const h = health.analyze(snapshot, ctx);
  const gaps = [...h.gaps];
  const items = C.sprintItems(snapshot);
  const metrics = { sprint: h.metrics.sprint };
  if (!snapshot.sprint) return { findings: [], metrics, gaps };

  const done = items.filter((w) => S.isDone(w));
  const notDone = items.filter((w) => !S.isDone(w) && !S.isRemoved(w));
  const pts = (list) => list.filter((w) => typeof w.storyPoints === 'number').reduce((s, w) => s + w.storyPoints, 0);
  metrics.completion = { completedCount: done.length, notCompletedCount: notDone.length, completedPoints: pts(done), notCompletedPoints: pts(notDone),
    notCompleted: notDone.map((w) => ({ id: w.id, title: w.title, state: w.state, assignedTo: w.assignedTo })) };

  const cycle = [];
  let missingDates = 0;
  for (const w of done) {
    const d = daysBetween(w.activatedDate, w.closedDate || w.resolvedDate);
    if (d === null || d < 0) missingDates++;
    else cycle.push(d);
  }
  metrics.cycleTimeDays = stats(cycle);
  if (done.length && missingDates) gaps.push(`${missingDates} completed item(s) lack activated/closed dates — excluded from cycle time`);

  const start = toDate(snapshot.sprint.startDate);
  const merged = (snapshot.pullRequests || []).filter((p) => p.status === 'completed' && toDate(p.closedDate) && (!start || toDate(p.closedDate) >= start));
  metrics.prTimeToMergeDays = stats(merged.map((p) => daysBetween(p.creationDate, p.closedDate)).filter((d) => d !== null && d >= 0));
  if (!merged.length) gaps.push('no pull requests merged during the sprint — time to merge unavailable');

  const byRule = {};
  for (const f of h.findings) byRule[f.rule] = (byRule[f.rule] || 0) + 1;
  metrics.blockers = h.findings.filter((f) => f.rule === 'blocked-item').map((f) => f.title);
  metrics.scopeChange = h.metrics.scope;
  metrics.findingsByRule = byRule;
  metrics.discussionPrompts = Object.entries(byRule).filter(([r]) => PROMPTS[r]).map(([r, n]) => PROMPTS[r](n));
  if (!metrics.discussionPrompts.length) metrics.discussionPrompts.push('No risk signals were detected in the data — what went well that the team wants to keep?');
  metrics.velocity = h.metrics.velocity;
  metrics.generatedAt = now.toISOString();
  const findings = renumber(h.findings.map((f) => ({ ...f, module: 'retro', proposedActions: [] })), 'RETRO');
  return { findings, metrics, gaps };
}

module.exports = { analyze, stats };
