'use strict';
/**
 * Module G — Code <-> board associations. Finds code without board items, board items without code,
 * references to unknown/removed/done items, and contextual candidate matches (suggestions only).
 * add_link is proposed ONLY when a PR's own text or source branch explicitly contains the work-item ID.
 */
const { createFindings, makeAction, wiLabel } = require('./findings');
const { buildActivityIndex, contextualMatches, hasRelatedEvidence } = require('./evidence');
const C = require('./common');
const ids = require('../ids');
const { isoDate, groupBy } = require('../util');

const DOC_RELEVANT = [
  /(^|\/)package\.json$/i, /(^|\/)\.env(\.[a-z]+)?$/i, /(^|\/)docker(file|-compose[^/]*)$/i, /(^|\/)makefile$/i,
  /(^|\/)(config|configs|settings)\//i, /(^|\/)(routes?|controllers?|api)\//i, /(^|\/)(migrations?)\//i,
  /\.(ya?ml|toml|ini)$/i, /(^|\/)(openapi|swagger)[^/]*$/i,
];

function analyze(snapshot, { config, policies }) {
  const F = createFindings('C2B', 'code-to-board');
  const gaps = [];
  const S = C.stateHelpers(snapshot, config);
  const index = buildActivityIndex(snapshot, config);
  const wiMap = C.byId(snapshot);
  const git = snapshot.git || {};
  const prs = snapshot.pullRequests || [];
  const metrics = { commits: (git.commits || []).length, untrackedCommits: index.untrackedCommits.length, pullRequests: prs.length, prsWithoutItems: 0, contextualCandidates: 0 };
  if (!git.available) gaps.push('git data unavailable — commit/branch associations not analyzed');
  if (!prs.length) gaps.push('no pull requests in snapshot — PR associations not analyzed');
  if (!(snapshot.workItems || []).length) gaps.push('no work items in snapshot — references could not be validated');

  // Untracked commits per author.
  for (const [author, commits] of groupBy(index.untrackedCommits, (c) => c.author || 'unknown')) {
    F.add({ rule: 'commit-without-work-item', severity: 'low', key: author, title: `${commits.length} commit(s) by ${author} reference no work item`,
      evidence: commits.slice(0, 6).map((c) => `${String(c.sha).slice(0, 7)} "${c.subject}" (${isoDate(c.date)})`), source: 'git',
      recommendation: 'Reference work items in commit messages (e.g. AB#123) or branch names.', confidence: 1 });
  }

  // Untracked branches: no ID in the name and no ID in any of its commits.
  for (const b of git.branches || []) {
    if (b.isRemote || b.name === git.defaultBranch || ids.isIgnoredBranch(b.name, config)) continue;
    if (ids.idsFromBranch(b.name, config).length) continue;
    const commits = (git.commits || []).filter((c) => (c.branches || []).includes(b.name));
    if (!commits.length) continue;
    if (commits.some((c) => (index.commitRefs.get(c.sha) || []).length)) continue;
    F.add({ rule: 'untracked-branch', severity: 'low', key: b.name, title: `Branch ${b.name} is not associated with any work item`, source: 'git',
      evidence: [`${commits.length} recent commit(s)`, `last commit ${isoDate(b.lastCommitDate)}`], recommendation: 'Rename the branch with the work-item ID or reference it in commits.', confidence: 1 });
  }

  // Pull requests.
  for (const pr of prs) {
    if (pr.status === 'abandoned') continue;
    const ref = index.prRefs.get(pr.id) || { ids: [], explicit: [] };
    if (!ref.ids.length) {
      metrics.prsWithoutItems++;
      F.add({ rule: 'pr-without-work-item', severity: 'medium', key: `pr${pr.id}`, title: `PR ${pr.id} "${pr.title}" is not linked to a work item`, source: 'pull-requests',
        evidence: [`status ${pr.status}`, `source ${pr.sourceBranch}`, `created by ${pr.createdBy || 'unknown'} on ${isoDate(pr.creationDate)}`],
        recommendation: 'Link the PR to its work item (branch policy "Check for linked work items" enforces this).', confidence: 1 });
      continue;
    }
    for (const id of ref.explicit) {
      const wi = wiMap.get(id);
      if (!wi || (pr.workItemIds || []).includes(id)) continue;
      if ((wi.relations || []).some((r) => r.kind === 'pullRequest' && r.prId === pr.id)) continue;
      const where = ids.idsFromBranch(pr.sourceBranch, config).includes(id) ? `source branch ${pr.sourceBranch}` : 'PR title/description';
      F.add({ rule: 'pr-link-missing', severity: 'low', title: `PR ${pr.id} mentions #${id} but is not linked to ${wiLabel(wi)}`, workItemIds: [id], key: `pr${pr.id}`,
        source: 'pull-requests', evidence: [`#${id} found in ${where}`, `PR ${pr.id} "${pr.title}" (${pr.status})`],
        recommendation: `Link PR ${pr.id} to ${wiLabel(wi)} so the board shows the development link.`, automatable: true, confidence: 0.9,
        proposedActions: [makeAction({ type: 'add_link', workItemId: id, payload: { kind: 'pullRequest', prId: pr.id }, evidence: [`#${id} in ${where}`],
          confidence: 0.9, reason: `PR ${pr.id} explicitly references #${id} in its ${where}`, idempotencyKey: `add_link:${id}:pr${pr.id}` })] });
    }
  }

  // In-progress items without code.
  if (git.available) {
    for (const wi of snapshot.workItems || []) {
      if (!S.isInProgress(wi) || !wi.inSprint || C.isPortfolio(wi, config)) continue;
      if (hasRelatedEvidence(index, wi, wiMap)) continue;
      F.add({ rule: 'in-progress-no-activity', severity: 'medium', title: `${wiLabel(wi)} is ${wi.state} but has no linked code activity`, workItemIds: [wi.id], source: 'combined',
        evidence: [`state ${wi.state}`, `no commit, branch or PR references #${wi.id} in the lookback window`],
        recommendation: 'Confirm the work is happening (and link branches/commits) or move it back.', confidence: 0.8 });
    }
  }

  // References to unknown / removed / done items.
  for (const r of index.unknownRefs) {
    F.add({ rule: 'reference-to-unknown-item', severity: 'medium', title: `#${r.id} is referenced in code activity but was not found on the board`, key: `ref${r.id}`, source: 'git',
      evidence: [...r.sources.slice(0, 5), 'the item was not returned by Azure DevOps (missing, in another project, or not collected)'],
      recommendation: 'Check the ID for typos; correct future commit messages.', confidence: 0.7 });
  }
  for (const [id, ev] of index.byItem) {
    const wi = wiMap.get(id);
    if (!wi) continue;
    if (S.isRemoved(wi) && (ev.commits.length || ev.prs.length)) {
      F.add({ rule: 'reference-to-removed-item', severity: 'medium', title: `Code activity references removed ${wiLabel(wi)}`, workItemIds: [id], source: 'combined',
        evidence: [`state ${wi.state}`, ...ev.commits.slice(0, 4).map((c) => `commit ${String(c.sha).slice(0, 7)} "${c.subject}"`), ...ev.prs.map((p) => `PR ${p.id}`)],
        recommendation: 'Restore the item or re-link the work to the correct item.', confidence: 0.9 });
    }
  }

  // Contextual candidate matches (suggestions only — never actions).
  const open = (snapshot.workItems || []).filter((w) => S.isOpen(w));
  const matches = contextualMatches(snapshot, index, policies, open);
  metrics.contextualCandidates = matches.length;
  for (const m of matches) {
    const wi = wiMap.get(m.workItemId);
    F.add({ rule: 'contextual-match', severity: 'info', key: m.commit.sha, title: `Commit ${String(m.commit.sha).slice(0, 7)} may belong to ${wiLabel(wi)} (suggestion)`, workItemIds: [wi.id], source: 'combined',
      evidence: [`commit "${m.commit.subject}" by ${m.commit.author}`, `files: ${(m.commit.files || []).slice(0, 4).join(', ') || 'n/a'}`, `title "${wi.title}"`, `text similarity ${m.similarity}`],
      recommendation: 'If correct, reference the item in future commits or link the commit manually. SAGE will not link contextual matches automatically.',
      automatable: false, confidence: m.confidence });
  }

  // Changes touching documentation-relevant paths.
  const docCommits = (git.commits || []).filter((c) => !c.isMerge && (c.files || []).some((f) => DOC_RELEVANT.some((re) => re.test(f))));
  if (docCommits.length) {
    const files = [...new Set(docCommits.flatMap((c) => (c.files || []).filter((f) => DOC_RELEVANT.some((re) => re.test(f)))))];
    F.add({ rule: 'docs-relevant-change', severity: 'info', key: 'docs', title: `${docCommits.length} commit(s) changed configuration/API files that documentation may describe`, source: 'git',
      evidence: [...files.slice(0, 8).map((f) => `changed ${f}`), ...docCommits.slice(0, 4).map((c) => `${String(c.sha).slice(0, 7)} "${c.subject}"`)],
      recommendation: 'Run `sage wiki` to check whether setup/API documentation needs an update.', confidence: 0.7 });
  }
  return { findings: F.list(), metrics, gaps };
}

module.exports = { analyze, DOC_RELEVANT };
