'use strict';
/**
 * Markdown / JSON report rendering. Every report has: header (scope, sources, collectedAt), severity
 * summary, findings by severity, metrics, proposed actions, and a Data gaps section.
 */
const { SEVERITIES, severityCounts } = require('./analyze/findings');
const { isoDate, truncate } = require('./util');
const modules = require('./report-modules');

const TITLES = {
  audit: 'Scrum Audit', sync: 'Ticket Sync', health: 'Sprint Health', pulse: 'Project Pulse', backlog: 'Backlog Refinement',
  'code-to-board': 'Code ↔ Board', wiki: 'Documentation Drift', retro: 'Retrospective Data Pack', release: 'Release Notes',
  daily: 'Daily Scrum Digest', planning: 'Sprint Planning Data Pack', pipelines: 'CI Pipelines',
};

const cell = (s) => String(s === null || s === undefined ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

function header(module, snapshot, now) {
  const m = snapshot.meta || {};
  const scope = [m.organization && m.project ? `${m.project} (${m.organization})` : m.project || 'local repository only',
    m.team ? `team ${m.team}` : null, m.repository ? `repo ${m.repository}` : null].filter(Boolean).join(' · ');
  const sources = [`source: ${m.source || 'unknown'}`, (snapshot.git || {}).available ? 'git' : null, (snapshot.pullRequests || []).length ? 'pull requests' : null,
    (snapshot.wiki || {}).available ? `docs (${(snapshot.wiki || {}).source || 'wiki'})` : null,
    (snapshot.pipelines || {}).available ? 'pipelines' : null].filter(Boolean).join(', ');
  return [
    `# SAGE ${TITLES[module] || module}`,
    '',
    `- **Scope:** ${scope}`,
    snapshot.sprint ? `- **Sprint:** ${snapshot.sprint.name} (${isoDate(snapshot.sprint.startDate)} → ${isoDate(snapshot.sprint.finishDate)})` : '- **Sprint:** none determined',
    `- **Sources:** ${sources}`,
    `- **Data collected:** ${m.collectedAt || 'unknown'} · **Report generated:** ${now.toISOString()}`,
    '',
  ];
}

function severitySummary(findings) {
  const c = severityCounts(findings);
  return ['## Summary', '', '| Severity | Count |', '|---|---|', ...SEVERITIES.map((s) => `| ${s} | ${c[s]} |`), `| **total** | **${findings.length}** |`, ''];
}

function renderFinding(f) {
  const lines = [`### ${f.id} · ${f.title}`, '', `- **Rule:** \`${f.rule}\`${f.sourceModule ? ` (${f.sourceModule})` : ''} · **Severity:** ${f.severity} · **Confidence:** ${f.confidence}`,
    f.workItemIds.length ? `- **Work items:** ${f.workItemIds.map((id) => `#${id}`).join(', ')}` : null,
    `- **Source:** ${f.source}`];
  if (f.evidence.length) lines.push('- **Evidence:**', ...f.evidence.map((e) => `  - ${e}`));
  if (f.recommendation) lines.push(`- **Recommendation:** ${f.recommendation}`);
  if (f.suggestion) lines.push('- **Suggested draft (review before use):**', '', '  ```text', ...String(f.suggestion).split('\n').map((l) => `  ${l}`), '  ```');
  lines.push(`- **Automatable:** ${f.automatable ? 'yes' : 'no'} · **Requires approval:** ${f.requiresApproval ? 'yes' : 'no'}${f.proposedActions && f.proposedActions.length ? ` · **Proposed actions:** ${f.proposedActions.length}` : ''}`, '');
  return lines.filter((l) => l !== null);
}

function findingsSection(findings) {
  if (!findings.length) return ['## Findings', '', 'No findings.', ''];
  const out = ['## Findings', ''];
  for (const sev of SEVERITIES) {
    const list = findings.filter((f) => f.severity === sev);
    if (!list.length) continue;
    out.push(`## ${sev[0].toUpperCase() + sev.slice(1)} (${list.length})`, '');
    for (const f of list) out.push(...renderFinding(f));
  }
  return out;
}

function actionsSection(plan) {
  if (!plan || (!plan.actions.length && !plan.skipped.length)) return [];
  const out = ['## Proposed actions', '', `Plan \`${plan.planId}\` · mode ${plan.mode}. Nothing has been written. Review, then run ` +
    '`node scripts/sage.js apply --plan <file> --approve A-001,...` (dry-run) and add `--execute` to apply.', ''];
  if (plan.actions.length) {
    out.push('| ID | Type | Work item | Change | Confidence | Approval | Finding | Reason |', '|---|---|---|---|---|---|---|---|');
    for (const a of plan.actions) {
      const change = a.type === 'update_state' ? `${a.payload.from} → ${a.payload.to}` : a.type === 'add_link' ? (a.payload.kind === 'pullRequest' ? `link PR ${a.payload.prId}` : `${a.payload.kind} #${a.payload.targetId}`)
        : a.type === 'update_wiki' ? a.payload.path : a.type === 'add_comment' ? 'evidence comment'
          : a.type === 'queue_pipeline_run' ? `run ${a.payload.definitionName || `definition ${a.payload.definitionId}`} on ${String(a.payload.sourceBranch || '').replace(/^refs\/heads\//, '')}` : a.type;
      out.push(`| ${a.id} | ${a.type} | ${a.workItemId ? `#${a.workItemId}` : ''} | ${cell(change)} | ${a.confidence} | ${a.approval} | ${a.findingId} | ${cell(truncate(a.reason, 90))} |`);
    }
    out.push('');
  }
  if (plan.skipped.length) {
    out.push('Skipped proposals:', '', ...plan.skipped.map((s) => `- ${s.action.type} #${s.action.workItemId || ''}: ${s.reason}`), '');
  }
  return out;
}

function gapsSection(gaps, snapshot) {
  const warnings = (snapshot.meta && snapshot.meta.warnings) || [];
  const gitWarnings = (snapshot.git && snapshot.git.warnings) || [];
  const all = [...new Set([...(gaps || []), ...warnings, ...gitWarnings])];
  return ['## Data gaps', '', all.length ? 'The following data was missing or skipped; related checks were **not** performed:' : 'None — all expected data sources were available.',
    '', ...all.map((g) => `- ${g}`), ''];
}

/**
 * @param {{module: string, snapshot: object, result: {findings, metrics, gaps}, plan?: object, format?: 'md'|'json', now?: Date}} o
 */
function render({ module, snapshot, result, plan = null, format = 'md', now = new Date() }) {
  if (format === 'json') {
    return JSON.stringify({ module, generatedAt: now.toISOString(), meta: snapshot.meta || {}, sprint: snapshot.sprint || null,
      summary: severityCounts(result.findings), findings: result.findings, metrics: result.metrics, gaps: result.gaps,
      warnings: (snapshot.meta && snapshot.meta.warnings) || [], plan }, null, 2);
  }
  const out = [...header(module, snapshot, now)];
  const special = modules.renderers[module];
  if (special) out.push(...special(result.metrics, snapshot));
  out.push(...severitySummary(result.findings));
  if (!special) out.push(...modules.genericMetrics(module, result.metrics));
  out.push(...findingsSection(result.findings), ...actionsSection(plan), ...gapsSection(result.gaps, snapshot));
  return out.join('\n');
}

function renderExecution(exec) {
  const out = [`# SAGE apply — ${exec.planId}`, '', exec.execute ? '**Mode: EXECUTE** — approved actions were written.' : '**Mode: DRY-RUN** — nothing was written. Add `--execute` to apply approved actions.', '',
    '| ID | Type | Work item | Status | Verified | Detail |', '|---|---|---|---|---|---|'];
  for (const r of exec.results) out.push(`| ${r.id} | ${r.type} | ${r.workItemId ? `#${r.workItemId}` : ''} | ${r.status} | ${r.verified === null ? 'n/a' : r.verified ? 'yes' : 'NO'} | ${cell(r.detail)} |`);
  out.push('', `Summary: ${Object.entries(exec.summary).map(([k, v]) => `${k}=${v}`).join(', ') || 'no actions'}`);
  if (exec.logFile) out.push(`Log: ${exec.logFile}`);
  return out.join('\n') + '\n';
}

module.exports = { render, renderExecution, TITLES };
