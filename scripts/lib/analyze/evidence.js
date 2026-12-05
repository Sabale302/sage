'use strict';
/**
 * Evidence index: which commits, branches and pull requests relate to which work item, with
 * match provenance and confidence. Confidence scale:
 *   existing Azure DevOps artifact link 1.0 | PR work-item link 0.95 | ID in branch name 0.9 |
 *   ID in commit message / PR text 0.9 | contextual (text similarity) <= policies.evidence.contextualMaxConfidence
 * Contextual matches are suggestions only — they never produce actions.
 */
const ids = require('../ids');
const { textSimilarity, toDate, round } = require('../util');

const CONF = { adoLink: 1.0, prLink: 0.95, branch: 0.9, commit: 0.9, prText: 0.9 };

function emptyEntry(id) {
  return { id, commits: [], branches: [], prs: [], links: [], lastActivity: null, maxConfidence: 0 };
}

function touch(entry, date, confidence) {
  const d = toDate(date);
  if (d && (!entry.lastActivity || d > toDate(entry.lastActivity))) entry.lastActivity = d.toISOString();
  if (confidence > entry.maxConfidence) entry.maxConfidence = confidence;
}

function pushUnique(list, item, keyFn) {
  const k = keyFn(item);
  const existing = list.find((x) => keyFn(x) === k);
  if (!existing) {
    list.push(item);
    return item;
  }
  if (item.confidence > existing.confidence) {
    existing.confidence = item.confidence;
    existing.via = item.via;
  }
  return existing;
}

/**
 * @returns {{byItem: Map<number, object>, get(id), untrackedCommits: object[], unknownRefs: object[],
 *            commitRefs: Map<string, number[]>, prRefs: Map<number, {ids:number[], explicit:number[]}>}}
 */
function buildActivityIndex(snapshot, config) {
  const wiById = new Map((snapshot.workItems || []).map((w) => [w.id, w]));
  const byItem = new Map();
  const entry = (id) => {
    if (!byItem.has(id)) byItem.set(id, emptyEntry(id));
    return byItem.get(id);
  };
  const unknown = new Map();
  const noteRef = (id, source) => {
    if (wiById.has(id)) return;
    if (!unknown.has(id)) unknown.set(id, []);
    if (!unknown.get(id).includes(source)) unknown.get(id).push(source);
  };
  const git = snapshot.git || {};
  const commits = git.commits || [];
  const commitRefs = new Map();

  // Existing Azure DevOps artifact links on work items (strongest evidence).
  const linkedShas = new Map();
  for (const wi of snapshot.workItems || []) {
    for (const r of wi.relations || []) {
      if (r.kind === 'commit' && r.sha) {
        entry(wi.id).links.push({ kind: 'commit', sha: r.sha, via: 'ado-link', confidence: CONF.adoLink });
        linkedShas.set(r.sha.toLowerCase(), [...(linkedShas.get(r.sha.toLowerCase()) || []), wi.id]);
        touch(entry(wi.id), null, CONF.adoLink);
      } else if (r.kind === 'pullRequest' && r.prId) {
        entry(wi.id).links.push({ kind: 'pullRequest', prId: r.prId, via: 'ado-link', confidence: CONF.adoLink });
        touch(entry(wi.id), null, CONF.adoLink);
      } else if (r.kind === 'branch' && r.name) {
        entry(wi.id).links.push({ kind: 'branch', name: r.name, via: 'ado-link', confidence: CONF.adoLink });
        touch(entry(wi.id), null, CONF.adoLink);
      }
    }
  }

  const untrackedCommits = [];
  for (const c of commits) {
    const found = new Map();
    for (const id of ids.idsFromCommit(c, config)) found.set(id, { via: 'commit-message', confidence: CONF.commit });
    for (const b of c.branches || []) {
      for (const id of ids.idsFromBranch(b, config)) if (!found.has(id)) found.set(id, { via: `branch:${b}`, confidence: CONF.branch });
    }
    const sha = String(c.sha || '').toLowerCase();
    for (const [s, list] of linkedShas) {
      if (sha && (sha.startsWith(s) || s.startsWith(sha))) for (const id of list) found.set(id, { via: 'ado-link', confidence: CONF.adoLink });
    }
    commitRefs.set(c.sha, [...found.keys()]);
    if (!found.size && !c.isMerge) untrackedCommits.push(c);
    for (const [id, m] of found) {
      noteRef(id, `commit ${String(c.sha).slice(0, 7)}`);
      if (!wiById.has(id)) continue;
      const e = entry(id);
      pushUnique(e.commits, { sha: c.sha, subject: c.subject, body: c.body || '', author: c.author, date: c.date, onDefault: Boolean(c.onDefault),
        isMerge: Boolean(c.isMerge), files: c.files || [], via: m.via, confidence: m.confidence }, (x) => x.sha);
      touch(e, c.date, m.confidence);
    }
  }

  for (const b of git.branches || []) {
    if (b.name === git.defaultBranch) continue;
    for (const id of ids.idsFromBranch(b.name, config)) {
      noteRef(id, `branch ${b.name}`);
      if (!wiById.has(id)) continue;
      const e = entry(id);
      pushUnique(e.branches, { name: b.name, lastCommitDate: b.lastCommitDate, via: 'branch-name', confidence: CONF.branch }, (x) => x.name);
      touch(e, b.lastCommitDate, CONF.branch);
    }
  }

  const prRefs = new Map();
  for (const pr of snapshot.pullRequests || []) {
    const found = new Map();
    for (const id of pr.workItemIds || []) found.set(id, { via: 'pr-link', confidence: CONF.prLink });
    const explicit = new Set();
    for (const id of ids.idsFromText(`${pr.title || ''}\n${pr.description || ''}`, config)) {
      explicit.add(id);
      if (!found.has(id)) found.set(id, { via: 'pr-text', confidence: CONF.prText });
    }
    for (const id of ids.idsFromBranch(pr.sourceBranch, config)) {
      explicit.add(id);
      if (!found.has(id)) found.set(id, { via: 'pr-branch', confidence: CONF.branch });
    }
    for (const wi of snapshot.workItems || []) {
      if ((wi.relations || []).some((r) => r.kind === 'pullRequest' && r.prId === pr.id)) found.set(wi.id, { via: 'ado-link', confidence: CONF.adoLink });
    }
    prRefs.set(pr.id, { ids: [...found.keys()], explicit: [...explicit] });
    for (const [id, m] of found) {
      noteRef(id, `PR ${pr.id}`);
      if (!wiById.has(id)) continue;
      const e = entry(id);
      pushUnique(e.prs, { id: pr.id, title: pr.title, description: pr.description || '', status: pr.status, isDraft: Boolean(pr.isDraft), sourceBranch: pr.sourceBranch,
        targetBranch: pr.targetBranch, creationDate: pr.creationDate, closedDate: pr.closedDate, createdBy: pr.createdBy,
        url: pr.url || null, via: m.via, confidence: m.confidence }, (x) => x.id);
      touch(e, pr.closedDate || pr.creationDate, m.confidence);
    }
  }

  const unknownRefs = [...unknown.entries()].map(([id, sources]) => ({ id, sources })).sort((a, b) => a.id - b.id);
  return {
    byItem,
    get: (id) => byItem.get(id) || emptyEntry(id),
    untrackedCommits,
    unknownRefs,
    commitRefs,
    prRefs,
  };
}

/** Does this item have any explicit (non-contextual) evidence? */
function hasEvidence(e) {
  return Boolean(e && (e.commits.length || e.prs.length || e.branches.length || e.links.length));
}

/** Dev activity strictly after a date (commits, branch tips, PR events). */
function activityAfter(e, date) {
  const d = toDate(date);
  if (!d) return [];
  const out = [];
  for (const c of e.commits) if (toDate(c.date) > d) out.push({ kind: 'commit', ref: String(c.sha).slice(0, 7), date: c.date, item: c });
  for (const p of e.prs) {
    if (toDate(p.creationDate) > d) out.push({ kind: 'pr-created', ref: `PR ${p.id}`, date: p.creationDate, item: p });
    if (p.status === 'completed' && toDate(p.closedDate) > d) out.push({ kind: 'pr-merged', ref: `PR ${p.id}`, date: p.closedDate, item: p });
  }
  return out;
}

/**
 * Contextual (text-similarity) candidates for untracked commits. Suggestions only.
 * @returns {Array<{commit, workItemId, similarity, confidence}>}
 */
function contextualMatches(snapshot, index, policies, candidates) {
  const ev = (policies && policies.evidence) || {};
  const minSim = ev.contextualMinSimilarity !== undefined ? ev.contextualMinSimilarity : 0.3;
  const maxConf = ev.contextualMaxConfidence !== undefined ? ev.contextualMaxConfidence : 0.6;
  const items = candidates || snapshot.workItems || [];
  const out = [];
  for (const c of index.untrackedCommits) {
    const text = `${c.subject || ''} ${(c.files || []).join(' ')}`;
    let best = null;
    for (const wi of items) {
      const sim = textSimilarity(text, wi.title);
      if (sim >= minSim && (!best || sim > best.similarity)) best = { commit: c, workItemId: wi.id, similarity: round(sim, 2) };
    }
    if (best) out.push({ ...best, confidence: round(Math.min(maxConf, best.similarity), 2) });
  }
  return out;
}

/** Own evidence plus that of the parent and children (a task's code usually references its PBI). */
function hasRelatedEvidence(index, wi, wiMap) {
  if (hasEvidence(index.get(wi.id))) return true;
  const related = [wi.parentId, ...(wi.relations || []).filter((r) => r.kind === 'child').map((r) => r.targetId)].filter((id) => id && wiMap.has(id));
  return related.some((id) => hasEvidence(index.get(id)));
}

module.exports = { hasRelatedEvidence, CONF, buildActivityIndex, hasEvidence, activityAfter, contextualMatches };
