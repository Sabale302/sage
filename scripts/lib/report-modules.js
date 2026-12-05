'use strict';
/**
 * Module-specific markdown sections (metrics) for reports. Values are printed as collected;
 * "n/a" marks missing data instead of guessing.
 */
const { isoDate } = require('./util');

const na = (v) => (v === null || v === undefined ? 'n/a' : v);
const cell = (s) => String(na(s)).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

function sprintBlock(sprint, progress) {
  if (!sprint) return [];
  const out = ['## Sprint facts', '', `- ${sprint.name}: day ${na(sprint.elapsedDays)} of ${na(sprint.totalDays)} (${sprint.elapsedFraction !== null && sprint.elapsedFraction !== undefined ? Math.round(sprint.elapsedFraction * 100) + '%' : 'n/a'} elapsed), ${na(sprint.remainingWeekdays)} weekday(s) left`];
  if (progress) {
    out.push(`- Items: ${progress.doneCount} of ${progress.itemCount} done`);
    out.push(progress.points ? `- Points: ${progress.points.done} of ${progress.points.total} done (${na(progress.points.percentDone)}%) — estimate coverage ${progress.estimateCoverage.estimated}/${progress.estimateCoverage.total} backlog items`
      : `- Points: not available (estimate coverage ${progress.estimateCoverage.estimated}/${progress.estimateCoverage.total})`);
    out.push(`- Remaining task work: ${progress.remainingWorkHours}h`, '', '| State category | Items | Points (estimated items) |', '|---|---|---|');
    for (const [c, v] of Object.entries(progress.byCategory)) if (v.count) out.push(`| ${c} | ${v.count} | ${v.estimated ? v.points : 'n/a'} |`);
  }
  out.push('');
  return out;
}

function velocityBlock(v) {
  if (!v) return ['## Velocity', '', 'Insufficient historical data — no velocity shown.', ''];
  return ['## Velocity (recorded history only)', '', `Average ${v.average} points (min ${v.min}, max ${v.max}) over ${v.sprints.length} sprint(s). Basis: ${v.basis}.`, '',
    '| Sprint | Completed points | Total points | Completed items |', '|---|---|---|---|', ...v.sprints.map((s) => `| ${cell(s.name)} | ${s.completedPoints} | ${na(s.totalPoints)} | ${na(s.completedCount)} |`), ''];
}

function workloadBlock(load) {
  if (!load || !load.length) return [];
  return ['## Workload', '', '| Person | Open items | In progress | Remaining (h) | Capacity left (h) |', '|---|---|---|---|---|',
    ...load.map((l) => `| ${cell(l.person)} | ${l.openItems} | ${l.inProgress} | ${l.remainingWorkHours} | ${na(l.availableHours)} |`), ''];
}

/** One-line CI summary (pulse `ci` metrics); null-safe. */
function ciLine(ci) {
  if (!ci) return '- CI: no Azure Pipelines data in the snapshot';
  const extra = [ci.failingPrBuilds ? `${ci.failingPrBuilds} failing PR build(s)` : null, ci.prsWithoutBuild ? `${ci.prsWithoutBuild} PR(s) with no completed build` : null,ci.flakyPipelines ? `${ci.flakyPipelines} flaky pipeline(s)` : null,
    ci.stuckRuns ? `${ci.stuckRuns} stuck run(s)` : null].filter(Boolean);
  return `- CI: ${ci.runs} run(s) in ${ci.pipelines} pipeline(s), pass rate ${ci.passRate === null || ci.passRate === undefined ? 'n/a' : `${ci.passRate}%`}, ` +
    `${ci.failed} failed, ${ci.inProgress} queued or running; failing on \`${ci.defaultBranch}\`: ${ci.failingOnDefaultBranch.length ? ci.failingOnDefaultBranch.map(cell).join(', ') : 'none'}` +
    (extra.length ? `; ${extra.join(', ')}` : '');
}

const renderers = {
  pipelines: (m) => {
    if (!m.totals) return ['## CI pipelines', '', 'No Azure Pipelines data — nothing to summarize.', ''];
    const t = m.totals;
    const pct = (v) => (v === null || v === undefined ? 'n/a' : `${v}%`);
    return ['## CI pipelines', '', `Default branch \`${m.defaultBranch}\` · ${t.runs} run(s): ${t.succeeded} passed, ${t.failed} failed, ${t.canceled} canceled, ` +
      `${t.inProgress} queued or running · pass rate ${pct(t.passRate)} (completed runs, canceled excluded)`, '',
    '| Pipeline | Runs | Pass rate | Failed | Median (min) | Last on default branch |', '|---|---|---|---|---|---|',
    ...m.definitions.map((d) => `| ${cell(d.name)} | ${d.runs} | ${pct(d.passRate)} | ${d.failed} | ${na(d.medianDurationMinutes)} | ${na(d.lastDefaultBranchResult)} |`), ''];
  },
  health: (m) => [...sprintBlock(m.sprint, m.progress), ...workloadBlock(m.workload), ...velocityBlock(m.velocity)],
  pulse: (m) => {
    const out = ['## Pulse', '', `- Board: ${m.board.total} item(s) — ${Object.entries(m.board.byCategory).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`];
    if (m.repository) out.push(`- Repository: ${m.repository.commitsInWindow} commit(s) in window, ${m.repository.commitsLast7Days} in last 7 days by ${m.repository.activeAuthors} author(s); last commit ${isoDate(m.repository.lastCommit)}`);
    out.push(`- Pull requests: ${Object.entries(m.pullRequests.byStatus).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}; merged last 7 days ${m.pullRequests.mergedLast7Days}; stale active ${m.pullRequests.staleActive}`);
    out.push(ciLine(m.ci));
    out.push(`- Audit totals: ${Object.entries(m.auditSeverityTotals).map(([k, v]) => `${k} ${v}`).join(', ') || 'no findings'}`, '');
    return [...out, ...sprintBlock(m.sprint, m.sprintProgress), ...velocityBlock(m.velocity)];
  },
  retro: (m) => {
    if (!m.completion) return ['## Retrospective', '', 'No current sprint — nothing to summarize.', ''];
    const st = (s) => (s ? `median ${s.median}d, average ${s.average}d, range ${s.min}–${s.max}d (n=${s.count})` : 'n/a');
    return ['## Sprint outcome', '', `- Completed: ${m.completion.completedCount} item(s), ${m.completion.completedPoints} point(s)`,
      `- Not completed: ${m.completion.notCompletedCount} item(s), ${m.completion.notCompletedPoints} point(s)`,
      ...m.completion.notCompleted.map((w) => `  - #${w.id} ${w.title} (${w.state}, ${w.assignedTo || 'unassigned'})`),
      `- Cycle time (activated → closed): ${st(m.cycleTimeDays)}`, `- PR time to merge: ${st(m.prTimeToMergeDays)}`,
      `- Scope: ${na(m.scopeChange && m.scopeChange.createdOrAddedAfterStart)} item(s) added after start; carryover ${na(m.scopeChange && m.scopeChange.carriedOver)}`,
      `- Blockers: ${m.blockers.length ? m.blockers.join('; ') : 'none recorded'}`, '', '## Discussion prompts', '', ...m.discussionPrompts.map((p) => `- ${p}`), '', ...velocityBlock(m.velocity)];
  },
  release: (m) => {
    const out = ['## Release notes', '', m.range ? `Range: \`${m.range.from || '(start)'}..${m.range.to || 'HEAD'}\` · ${m.commitCount} commit(s)` : `${m.commitCount} commit(s)`, ''];
    const sec = (title, list) => {
      out.push(`### ${title}`, '');
      if (!list.length) out.push('_None._');
      for (const e of list) out.push(`- ${e.title} (${e.type} #${e.id}${e.done ? '' : `, state ${e.state}`})`);
      out.push('');
    };
    sec('Features', m.sections.features);
    sec('Fixes', m.sections.fixes);
    sec('Other', m.sections.other);
    const u = m.untracked;
    if (u.features.length + u.fixes.length + u.other.length) {
      out.push('### Other changes (no work item)', '');
      for (const [label, list] of [['feature', u.features], ['fix', u.fixes], ['change', u.other]]) for (const c of list) out.push(`- ${c.text} (${label}, ${String(c.sha).slice(0, 7)})${c.breaking ? ' **BREAKING**' : ''}`);
      out.push('');
    }
    return out;
  },
  daily: (m) => {
    const out = ['## Daily digest', '', `Window: ${m.since} → ${m.until} (${m.hours}h). Git author names and board names are shown as recorded.`, ''];
    for (const p of m.people) {
      out.push(`### ${p.name}`, '');
      out.push(`- Commits: ${p.commits.length ? p.commits.map((c) => `${c.sha} "${c.subject}"`).join('; ') : 'none'}`);
      out.push(`- Items changed: ${p.itemsChanged.length ? p.itemsChanged.map((w) => `#${w.id} (${w.state})`).join(', ') : 'none'}`);
      out.push(`- In progress: ${p.inProgress.length ? p.inProgress.map((w) => `#${w.id} ${w.title}`).join('; ') : 'none'}`);
      if (p.blocked.length) out.push(`- **Blocked:** ${p.blocked.map((w) => `#${w.id} ${w.title}`).join('; ')}`);
      out.push('');
    }
    if (m.noRecentActivity.length) out.push(`In progress but no recorded activity in the window: ${m.noRecentActivity.join(', ')}`, '');
    return out;
  },
  planning: (m) => {
    const out = ['## Planning data', '', m.nextSprint ? `Next sprint: ${m.nextSprint.name} (${isoDate(m.nextSprint.startDate)} → ${isoDate(m.nextSprint.finishDate)})` : 'Next sprint: not found', ''];
    out.push(`### Ready (${m.readyCount})`, '', '| ID | Title | Points | Priority |', '|---|---|---|---|', ...m.ready.map((r) => `| #${r.id} | ${cell(r.title)} | ${na(r.storyPoints)} | ${na(r.priority)} |`), '');
    out.push(`### Not ready (${m.unreadyCount})`, '', ...m.unready.map((r) => `- #${r.id} ${r.title} — missing ${r.missing.join(', ')}`), '');
    out.push(...velocityBlock(m.velocity));
    if (m.cutLine) out.push('### Reference cut line', '', `${m.cutLine.note} Basis: ${m.cutLine.basis}. Items: ${m.cutLine.itemIds.map((i) => `#${i}`).join(', ') || 'none'} (${m.cutLine.points} points).`, '');
    if (m.capacity) out.push('### Capacity', '', `${m.capacity.note}`, '', '| Member | h/day | Hours (next sprint) |', '|---|---|---|', ...m.capacity.members.map((c) => `| ${cell(c.member)} | ${c.capacityPerDay} | ${na(c.hours)} |`), '');
    return out;
  },
};

function genericMetrics(module, metrics) {
  if (!metrics || !Object.keys(metrics).length) return [];
  if (module === 'audit') {
    const out = [];
    if (metrics.health && metrics.health.sprint) out.push(...sprintBlock(metrics.health.sprint, metrics.health.progress));
    const rows = [];
    for (const [fam, m] of Object.entries(metrics)) {
      if (!m || typeof m !== 'object') continue;
      if (fam === 'pipelines') {
        if (m.totals) rows.push(`- **pipelines:** runs=${m.totals.runs}, passed=${m.totals.succeeded}, failed=${m.totals.failed}, canceled=${m.totals.canceled}, ` +
          `inProgress=${m.totals.inProgress}, passRate=${na(m.totals.passRate)}, failingOnDefaultBranch(${m.defaultBranch})=${m.definitions.filter((d) => d.lastDefaultBranchResult === 'failed').length}`);
        continue;
      }
      const flat = Object.entries(m).filter(([, v]) => typeof v === 'number').map(([k, v]) => `${k}=${v}`);
      if (flat.length) rows.push(`- **${fam}:** ${flat.join(', ')}`);
    }
    return [...out, ...(rows.length ? ['## Metrics', '', ...rows, ''] : [])];
  }
  const flat = Object.entries(metrics).filter(([, v]) => ['number', 'string'].includes(typeof v) || Array.isArray(v));
  if (!flat.length) return [];
  return ['## Metrics', '', ...flat.map(([k, v]) => `- **${k}:** ${Array.isArray(v) ? v.join(', ') || 'none' : v}`), ''];
}

module.exports = { renderers, genericMetrics };
