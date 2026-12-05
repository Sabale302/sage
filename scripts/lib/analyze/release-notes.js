'use strict';
/**
 * Release notes from a git range + work items. Commits are grouped by the work items they reference
 * (requirement types -> Features, bugs -> Fixes, others -> Other). Untracked commits are listed
 * separately, grouped by conventional-commit prefix when present.
 */
const { createFindings, wiLabel } = require('./findings');
const C = require('./common');
const ids = require('../ids');

const CONVENTIONAL = /^(\w+)(\([^)]*\))?(!)?:\s*(.+)$/;

function conventionalGroup(subject) {
  const m = String(subject || '').match(CONVENTIONAL);
  if (!m) return { group: 'other', text: subject };
  const t = m[1].toLowerCase();
  const group = t === 'feat' ? 'features' : t === 'fix' ? 'fixes' : 'other';
  return { group, text: m[4], breaking: Boolean(m[3]) };
}

/**
 * @param {object} snapshot
 * @param {object} ctx {config, policies, now}
 * @param {{commits?: object[], range?: {from, to}}} [opts] commits default to snapshot commits on the default branch
 */
function analyze(snapshot, ctx, opts = {}) {
  const { config } = ctx;
  const S = C.stateHelpers(snapshot, config);
  const F = createFindings('REL', 'release');
  const gaps = [];
  const git = snapshot.git || {};
  let commits = opts.commits;
  if (!commits) {
    commits = (git.commits || []).filter((c) => c.onDefault);
    gaps.push('no --from/--to range given — using commits on the default branch within the snapshot lookback window');
  }
  commits = commits.filter((c) => !c.isMerge || ids.idsFromCommit(c, config).length);
  const wiMap = C.byId(snapshot);
  const sections = { features: new Map(), fixes: new Map(), other: new Map() };
  const untracked = { features: [], fixes: [], other: [] };
  const unknown = new Map();

  for (const c of commits) {
    const refs = [...new Set([...ids.idsFromCommit(c, config), ...(c.branches || []).flatMap((b) => ids.idsFromBranch(b, config))])];
    const removed = refs.filter((id) => wiMap.has(id) && S.isRemoved(wiMap.get(id)));
    for (const id of removed) {
      F.add({ rule: 'reference-to-removed-item', severity: 'low', key: `rel${c.sha}`, title: `Commit ${String(c.sha).slice(0, 7)} references removed ${wiLabel(wiMap.get(id))}`,
        workItemIds: [id], source: 'combined', evidence: [`"${c.subject}"`], recommendation: 'Listed under "Other changes"; confirm whether it belongs in the release notes.', confidence: 0.9 });
    }
    const known = refs.filter((id) => wiMap.has(id) && !removed.includes(id));
    for (const id of refs.filter((x) => !wiMap.has(x))) unknown.set(id, [...(unknown.get(id) || []), String(c.sha).slice(0, 7)]);
    if (!known.length) {
      if (c.isMerge) continue;
      const g = conventionalGroup(c.subject);
      untracked[g.group].push({ sha: c.sha, subject: c.subject, text: g.text, author: c.author, date: c.date, breaking: Boolean(g.breaking) });
      continue;
    }
    for (const id of known) {
      let wi = wiMap.get(id);
      // Roll tasks up to their parent backlog item when it is known.
      if (C.isTask(wi, config) && wi.parentId && wiMap.has(wi.parentId)) wi = wiMap.get(wi.parentId);
      const group = C.isRequirement(wi, config) || C.typeGroup(wi.type, config) === 'feature' ? 'features' : C.isBug(wi, config) ? 'fixes' : 'other';
      if (!sections[group].has(wi.id)) sections[group].set(wi.id, { id: wi.id, type: wi.type, title: wi.title, state: wi.state, done: S.isDone(wi), url: wi.url || null, commits: [] });
      const entry = sections[group].get(wi.id);
      if (!entry.commits.includes(String(c.sha).slice(0, 7))) entry.commits.push(String(c.sha).slice(0, 7));
    }
  }
  const out = Object.fromEntries(Object.entries(sections).map(([k, m]) => [k, [...m.values()].sort((a, b) => a.id - b.id)]));
  for (const list of Object.values(out)) {
    for (const e of list) {
      if (!e.done) {
        F.add({ rule: 'release-item-not-done', severity: 'low', title: `${wiLabel(e)} is in the release range but is ${e.state}`, workItemIds: [e.id], source: 'combined',
          evidence: [`commits ${e.commits.join(', ')}`], recommendation: 'Confirm whether the item is fully delivered or partially shipped before publishing notes.', confidence: 0.9 });
      }
    }
  }
  for (const [id, shas] of unknown) {
    F.add({ rule: 'reference-to-unknown-item', severity: 'low', key: `ref${id}`, title: `#${id} referenced in the release range was not found on the board`, source: 'git',
      evidence: shas.slice(0, 5).map((s) => `commit ${s}`), recommendation: 'Verify the ID; the change is listed without a work item.', confidence: 0.7 });
  }
  const untrackedCount = untracked.features.length + untracked.fixes.length + untracked.other.length;
  if (untrackedCount) {
    F.add({ rule: 'release-untracked-commits', severity: 'info', key: 'untracked', title: `${untrackedCount} commit(s) in the range reference no work item`, source: 'git',
      evidence: [...untracked.features, ...untracked.fixes, ...untracked.other].slice(0, 8).map((c) => `${String(c.sha).slice(0, 7)} "${c.subject}"`),
      recommendation: 'Review these commits before publishing; they are listed under "Other changes".', confidence: 1 });
  }
  if (!commits.length) gaps.push('no commits in the selected range');
  const metrics = { range: opts.range || null, commitCount: commits.length, sections: out, untracked };
  return { findings: F.list(), metrics, gaps };
}

module.exports = { analyze, conventionalGroup };
