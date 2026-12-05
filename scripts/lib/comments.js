'use strict';
/**
 * Evidence-based work-item comments. Comments state only facts present in the evidence (commit
 * messages, PR descriptions). They never claim testing, review outcomes or anything not in the data.
 */
const { escapeHtml, shortHash, stripHtml, textSimilarity, toDate, daysBetween, truncate } = require('./util');

const REF_RE = /SAGE ref ([0-9a-f]{8})/i;

function commitUrl(meta, sha) {
  if (!meta || !meta.organization || !meta.project || !meta.repository) return null;
  return `${meta.organization}/${encodeURIComponent(meta.project)}/_git/${encodeURIComponent(meta.repository)}/commit/${sha}`;
}

// Commit / PR text that says nothing about the code: trailers, ticket refs, merge and PR boilerplate.
const NOISE_RE = /^(refs?|fixes|closes|resolves|co-authored-by|signed-off-by|reviewed-by|related work items?)\b|^merged? (pr|pull request)\b|^[-=*_]{3,}$/i;
const CONVENTIONAL_RE = /^[a-z]+(\([^)]*\))?!?:\s*/i;
const MAX_POINTS = 12;

function cleanLine(line) {
  const s = String(line || '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
  if (!s || NOISE_RE.test(s)) return null;
  const t = s.replace(/\s*\(?\bAB#\d+\b\)?:?\s*/gi, ' ').trim().replace(CONVENTIONAL_RE, '');
  if (t.length < 3) return null;
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : null;
}

/** What a commit changed in the code, from its subject and body (not its SHA, author or branch). */
function commitPoints(c) {
  const subject = cleanLine(c.subject);
  const body = String(c.body || '').split(/\r?\n/).map(cleanLine).filter(Boolean).slice(0, 5);
  return subject ? [subject, ...body.map((b) => `  ${b}`)] : body;
}

/** What a PR changed, from its title and description (not its number, status or merge date). */
function prPoints(pr) {
  const title = cleanLine(pr.title);
  const desc = String(pr.description || '').split(/\r?\n/).map(cleanLine).filter(Boolean).slice(0, 6);
  return title ? [title, ...desc.map((d) => `  ${d}`)] : desc;
}

function pointsHtml(points) {
  const seen = new Set();
  const items = [];
  for (const p of points) {
    const key = p.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const nested = p.startsWith('  ');
    items.push(`<li${nested ? ' style="margin-left:1.5em"' : ''}>${escapeHtml(truncate(p.trim(), 200))}</li>`);
    if (items.length >= MAX_POINTS) break;
  }
  return items.length ? `<ul>${items.join('')}</ul>` : '';
}

/** Commits are the detail; a PR's own text is used only when none of its commits are in the evidence. */
function changePoints(prs, commits) {
  const fromCommits = commits.flatMap(commitPoints);
  return fromCommits.length ? fromCommits : prs.flatMap(prPoints);
}

/** Stable reference key for dedupe: same kind + item + same evidence => same ref. */
function refKey(kind, workItemId, prs, commits) {
  const parts = [kind, workItemId, ...prs.map((p) => `pr${p.id}:${p.status}`).sort(), ...commits.map((c) => String(c.sha).slice(0, 12)).sort()];
  return shortHash(parts.join('|'));
}

/**
 * Compose a comment that says what was implemented in the code, drafted from commit messages and PR
 * descriptions. It does not list PR numbers, merge status, SHAs or branches: the ticket's Development
 * links already show them. Claude rewrites the draft from the diff before it is posted (ticket-sync workflow).
 * @param {object} o
 * @param {'completed'|'progress'|'started'} o.kind
 * @param {object} o.workItem
 * @param {object[]} o.prs      evidence PR entries
 * @param {object[]} o.commits  evidence commit entries
 * @param {object} [o.meta]     snapshot.meta (unused; kept for callers)
 * @param {number} [o.maxLength]
 * @returns {{html: string, ref: string}}
 */
function composeComment({ kind, workItem, prs = [], commits = [], meta, maxLength = 4000 }) {
  const completedPrs = prs.filter((p) => p.status === 'completed');
  const openPrs = prs.filter((p) => p.status === 'active');
  const merged = commits.filter((c) => c.onDefault && !c.isMerge);
  const unmerged = commits.filter((c) => !c.onDefault && !c.isMerge);
  const ref = refKey(kind, workItem.id, prs, commits);
  const heading = { completed: 'What was implemented', progress: 'Implemented so far', started: 'Implemented so far' }[kind] || 'What was implemented';
  const parts = [`<p><strong>${heading}</strong></p>`];
  const done = pointsHtml(changePoints(completedPrs, merged));
  const remaining = pointsHtml(changePoints(openPrs, unmerged));
  if (done) parts.push(done);
  if (remaining) parts.push(done ? '<p><strong>Still in progress</strong></p>' : '', remaining);
  if (!done && !remaining) parts.push('<p>The commit messages do not describe the change. Write the summary from the diff.</p>');
  const footer = `<p><em>SAGE ref ${ref}</em></p>`;
  let html = parts.join('') + footer;
  if (html.length > maxLength) html = truncate(parts.join(''), Math.max(0, maxLength - footer.length - 20)) + footer;
  return { html, ref };
}

/** Plain user text -> HTML comment with the SAGE ref footer. */
function composeTextComment(workItemId, text, maxLength = 4000) {
  const ref = shortHash(`text|${workItemId}|${String(text).trim()}`);
  const body = String(text).split(/\r?\n\s*\r?\n/).map((p) => `<p>${escapeHtml(p.trim()).replace(/\r?\n/g, '<br>')}</p>`).join('');
  const footer = `<p><em>SAGE ref ${ref}</em></p>`;
  return { html: truncate(body, Math.max(0, maxLength - footer.length)) + footer, ref };
}

function extractRef(html) {
  const m = String(html || '').match(REF_RE);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Is this comment a duplicate of an existing one?
 * Duplicate when an existing comment carries the same SAGE ref, or when the text similarity is
 * >= thresholds.commentDedupeSimilarity and the existing comment is within commentDedupeDays.
 * @returns {{duplicate: boolean, reason?: string, commentId?: any}}
 */
function isDuplicate(html, existingComments, policies, now = new Date()) {
  const th = (policies && policies.thresholds) || {};
  const simTh = th.commentDedupeSimilarity !== undefined ? th.commentDedupeSimilarity : 0.85;
  const days = th.commentDedupeDays !== undefined ? th.commentDedupeDays : 14;
  const ref = extractRef(html);
  const plain = stripHtml(html).replace(REF_RE, '');
  for (const c of existingComments || []) {
    if (ref && extractRef(c.text) === ref) return { duplicate: true, reason: `existing comment ${c.id} has the same SAGE ref ${ref}`, commentId: c.id };
    const age = daysBetween(c.createdDate, now);
    const recent = age === null || age <= days;
    if (recent) {
      const sim = textSimilarity(plain, stripHtml(c.text || '').replace(REF_RE, ''));
      if (sim >= simTh) return { duplicate: true, reason: `existing comment ${c.id} is ${Math.round(sim * 100)}% similar`, commentId: c.id };
    }
  }
  return { duplicate: false };
}

module.exports = { composeComment, composeTextComment, isDuplicate, extractRef, commitUrl, toDate };
