'use strict';
/**
 * Module B — Smart ticket sync. Compares Azure Boards state with repository evidence and proposes
 * evidence-backed updates. Contextual (similarity) matches are reported as suggestions only.
 */
const { createFindings, makeAction, wiLabel } = require('./findings');
const { buildActivityIndex, hasEvidence, activityAfter } = require('./evidence');
const { stateHelpers, byId, latest, isPortfolio } = require('./common');
const { targetState, completionTarget } = require('../states');
const { composeComment } = require('../comments');
const { toDate, daysBetween, isoDate, textSimilarity, groupBy, round } = require('../util');

const { dodPath, localIdFor } = require('../quality');
const { notesFor } = require('../collect/notes');

const EXPLICIT = 0.9;

/** Definition of Done + work notes that mention the item: extra evidence for closing it. */
function closingContext(wi, snapshot, config) {
  const evidence = [];
  const data = {};
  const dod = dodPath(config);
  if (dod) {
    evidence.push(`check against the team's Definition of Done: ${dod}`);
    data.definitionOfDone = dod;
  }
  const localId = localIdFor(snapshot, wi.id);
  if (localId) data.localBacklogId = localId;
  const notes = notesFor(snapshot, wi.id, localId).slice(0, 3);
  if (notes.length) {
    evidence.push(...notes.map((n) => `work note ${n.path} (${isoDate(n.mtime)})${n.outcome ? ' has an outcome section' : ''}`));
    data.notes = notes.map((n) => ({ path: n.path, mtime: n.mtime, outcome: n.outcome }));
  }
  return { evidence, data: Object.keys(data).length ? data : null };
}

function commentAction(wi, kind, ev, snapshot, policies, reason) {
  const prs = ev.prs.filter((p) => p.confidence >= EXPLICIT);
  const commits = ev.commits.filter((c) => c.confidence >= EXPLICIT);
  const { html, ref } = composeComment({ kind, workItem: wi, prs, commits, meta: snapshot.meta, maxLength: policies.limits.maxCommentLength });
  return makeAction({
    type: 'add_comment',
    workItemId: wi.id,
    payload: { html },
    evidence: [...prs.map((p) => `PR ${p.id} (${p.status}, ${p.via})`), ...commits.slice(0, 5).map((c) => `commit ${String(c.sha).slice(0, 7)} (${c.via})`)],
    confidence: Math.max(...prs.map((p) => p.confidence), ...commits.map((c) => c.confidence), 0),
    reason,
    idempotencyKey: `add_comment:${wi.id}:${ref}`,
  });
}

function stateAction(wi, to, confidence, reason, evidence) {
  return makeAction({
    type: 'update_state',
    workItemId: wi.id,
    payload: { from: wi.state, to, expectedRev: Number.isInteger(wi.rev) ? wi.rev : null },
    evidence,
    confidence,
    reason,
    idempotencyKey: `update_state:${wi.id}:${to}`,
  });
}

function analyze(snapshot, { config, policies, now = new Date() }) {
  const F = createFindings('SYNC', 'sync');
  const gaps = [];
  const S = stateHelpers(snapshot, config);
  const index = buildActivityIndex(snapshot, config);
  const items = snapshot.workItems || [];
  const wiMap = byId(snapshot);
  const git = snapshot.git || {};
  const defaultBranch = git.defaultBranch || config.git.defaultBranch;
  const th = policies.thresholds;
  const lookback = (snapshot.meta && snapshot.meta.lookbackDays) || config.git.lookbackDays;
  const handled = new Set();
  const metrics = { itemsAnalyzed: items.length, itemsWithEvidence: 0, completedProposals: 0, startedProposals: 0, progressProposals: 0 };

  if (!items.length) gaps.push('no work items in snapshot — board/repository comparison skipped');
  if (!git.available) gaps.push('git data unavailable — commit evidence not analyzed');
  if (!(snapshot.pullRequests || []).length) gaps.push('no pull requests in snapshot — PR evidence not analyzed');

  for (const wi of items) {
    const ev = index.get(wi.id);
    if (hasEvidence(ev)) metrics.itemsWithEvidence++;
    if (S.isRemoved(wi)) continue;

    // 1. Completed work not reflected on the board.
    //    qaSignOff true: tickets already in the hand-off state are waiting for QA, not out of date.
    //    qaSignOff false (no QA): tickets handed off (Resolved) can be finished by the dev too.
    const mergedPrs = ev.prs.filter((p) => p.status === 'completed' && p.confidence >= EXPLICIT && (!defaultBranch || p.targetBranch === defaultBranch));
    const noQa = config.workItems.transitions && config.workItems.transitions.qaSignOff === false;
    if ((S.isOpen(wi) || (noQa && S.cat(wi) === 'Resolved')) && mergedPrs.length) {
      const t = completionTarget(wi.type, snapshot, config);
      if (t.state && t.state.toLowerCase() === String(wi.state).toLowerCase()) {
        handled.add(wi.id);
        continue;
      }
      const openPrs = ev.prs.filter((p) => p.status === 'active' && p.confidence >= EXPLICIT);
      const openChildren = (wi.relations || []).filter((r) => r.kind === 'child').map((r) => wiMap.get(r.targetId)).filter((c) => c && S.isOpen(c));
      const evidence = mergedPrs.map((p) => `PR ${p.id} "${p.title}" merged into ${p.targetBranch} on ${isoDate(p.closedDate)} (${p.via})`);
      const closing = closingContext(wi, snapshot, config);
      evidence.push(...closing.evidence);
      const actions = [];
      let recommendation;
      if (openPrs.length || openChildren.length) {
        evidence.push(...openPrs.map((p) => `PR ${p.id} still active`), ...openChildren.map((c) => `child ${wiLabel(c)} is ${c.state}`));
        recommendation = 'Merged work exists but other work for this item is still open; post a progress comment and review the state manually.';
        actions.push(commentAction(wi, 'progress', ev, snapshot, policies, 'merged PR evidence while other work remains open'));
      } else {
        const conf = Math.max(...mergedPrs.map((p) => p.confidence));
        if (t.state) {
          actions.push(stateAction(wi, t.state, conf, `PR ${mergedPrs.map((p) => p.id).join(', ')} linked to #${wi.id} merged into ${defaultBranch || 'default branch'}`, evidence));
          recommendation = `Move ${wiLabel(wi)} from ${wi.state} to ${t.state} and record the evidence comment.`;
          metrics.completedProposals++;
        } else if (t.waitingForQa) {
          evidence.push(`no state change proposed: ${t.reason}`);
          recommendation = `Record the evidence comment and let QA move ${wiLabel(wi)} on; set workItems.transitions.workCompleted to your hand-off state so SAGE can move it there.`;
        } else {
          evidence.push(`no state change proposed: ${t.reason}`);
          recommendation = `Configure workItems.transitions.workCompleted (or byType["${wi.type}"]) so SAGE can propose the target state; meanwhile update the state manually.`;
        }
        actions.push(commentAction(wi, 'completed', ev, snapshot, policies, 'record merged PR evidence on the work item'));
      }
      F.add({
        rule: 'completed-work-not-reflected', severity: 'high', title: `${wiLabel(wi)} has merged work but is still ${wi.state}`,
        evidence, workItemIds: [wi.id], source: 'combined', recommendation, automatable: true, confidence: Math.max(...mergedPrs.map((p) => p.confidence)),
        proposedActions: actions, ...(closing.data ? { data: closing.data } : {}),
      });
      handled.add(wi.id);
      continue;
    }

    // 2. Work started but item still proposed.
    if (S.isProposed(wi)) {
      const explicit = [...ev.commits, ...ev.prs, ...ev.branches].filter((x) => x.confidence >= EXPLICIT);
      if (explicit.length) {
        const t = targetState('workStarted', wi.type, snapshot, config);
        const evidence = [...ev.commits.filter((c) => c.confidence >= EXPLICIT).slice(0, 5).map((c) => `commit ${String(c.sha).slice(0, 7)} "${c.subject}" by ${c.author} on ${isoDate(c.date)} (${c.via})`),
          ...ev.prs.filter((p) => p.confidence >= EXPLICIT).map((p) => `PR ${p.id} ${p.status} (${p.via})`),
          ...ev.branches.map((b) => `branch ${b.name}`)];
        const actions = [];
        if (t.state) {
          actions.push(stateAction(wi, t.state, EXPLICIT, `development activity references #${wi.id} while it is ${wi.state}`, evidence));
          metrics.startedProposals++;
        } else evidence.push(`no state change proposed: ${t.reason}`);
        F.add({
          rule: 'work-started-not-reflected', severity: 'medium', title: `${wiLabel(wi)} has development activity but is still ${wi.state}`,
          evidence, workItemIds: [wi.id], source: 'combined',
          recommendation: t.state ? `Move ${wiLabel(wi)} to ${t.state}.` : 'Configure workItems.transitions.workStarted so SAGE can propose the state; update it manually meanwhile.',
          automatable: Boolean(t.state), confidence: EXPLICIT, proposedActions: actions,
        });
        handled.add(wi.id);
        continue;
      }
    }

    // 3. Progress not reflected (activity after last board update).
    if (S.isInProgress(wi)) {
      const after = activityAfter(ev, wi.changedDate).filter((a) => a.item.confidence >= EXPLICIT);
      if (after.length) {
        F.add({
          rule: 'progress-not-reflected', severity: 'low', title: `${wiLabel(wi)} has ${after.length} development update(s) since its last board change`,
          evidence: [`last board change ${isoDate(wi.changedDate)}`, ...after.slice(0, 6).map((a) => `${a.kind} ${a.ref} on ${isoDate(a.date)}`)],
          workItemIds: [wi.id], source: 'combined', recommendation: 'Post an evidence-based progress comment so the board reflects current work.',
          automatable: true, confidence: EXPLICIT,
          proposedActions: [commentAction(wi, 'progress', ev, snapshot, policies, `development activity after last board update ${isoDate(wi.changedDate)}`)],
        });
        metrics.progressProposals++;
      }
    }

    // 4. Stale in progress — no board change and no dev activity (portfolio items excluded).
    if (S.isInProgress(wi) && !isPortfolio(wi, config)) {
      const last = latest(wi.changedDate, ev.lastActivity);
      const idle = daysBetween(last, now);
      if (idle !== null && idle > th.staleDays) {
        F.add({
          rule: 'stale-in-progress', severity: 'medium', title: `${wiLabel(wi)} in ${wi.state} with no activity for ${Math.floor(idle)} days`,
          evidence: [`last board change ${isoDate(wi.changedDate)}`, ev.lastActivity ? `last dev activity ${isoDate(ev.lastActivity)}` : 'no linked dev activity in lookback window', `threshold ${th.staleDays} days`],
          workItemIds: [wi.id], source: 'combined', recommendation: 'Confirm with the assignee whether the item is blocked, still active, or should return to the backlog.',
          confidence: 0.9,
        });
      }
    }

    // 5. Done without evidence.
    if (S.isDone(wi) && (config.workItems.evidenceRequiredTypes || []).includes(wi.type)) {
      const closed = wi.closedDate || wi.resolvedDate || wi.stateChangeDate || wi.changedDate;
      const recent = wi.inSprint || (daysBetween(closed, now) !== null && daysBetween(closed, now) <= lookback);
      if (recent && !hasEvidence(ev)) {
        F.add({
          rule: 'done-without-evidence', severity: (git.available || (snapshot.pullRequests || []).length) ? 'high' : 'low', title: `${wiLabel(wi)} is ${wi.state} but has no linked PR, branch or commit`,
          evidence: [`state=${wi.state} since ${isoDate(closed)}`, `no commit, branch, PR or artifact link references #${wi.id} in the last ${lookback} days`],
          workItemIds: [wi.id], source: 'combined', recommendation: 'Ask the assignee to link the PR/commit or confirm the item was completed without code changes.',
          confidence: git.available ? 0.85 : 0.5,
        });
      }
      // 6. Activity after done.
      const after = activityAfter(ev, closed).filter((a) => a.kind === 'commit' && a.item.confidence >= EXPLICIT);
      if (after.length) {
        F.add({
          rule: 'activity-after-done', severity: 'medium', title: `${wiLabel(wi)} has commits after it was marked ${wi.state}`,
          evidence: [`state=${wi.state} since ${isoDate(closed)}`, ...after.slice(0, 5).map((a) => `commit ${a.ref} "${a.item.subject}" on ${isoDate(a.date)}`)],
          workItemIds: [wi.id], source: 'combined', recommendation: 'Check whether the item was reopened in practice; consider a follow-up bug/task instead of reusing a Done item.',
          confidence: EXPLICIT,
        });
      }
    }
  }

  // 7. Unplanned / out-of-sprint work.
  if (!snapshot.sprint) gaps.push('no current sprint — unplanned-work check skipped');
  else {
    for (const wi of items) {
      if (wi.inSprint || !S.isOpen(wi)) continue;
      const ev = index.get(wi.id);
      const recent = ev.commits.filter((c) => c.confidence >= EXPLICIT && toDate(c.date) >= toDate(snapshot.sprint.startDate));
      if (!recent.length) continue;
      F.add({
        rule: 'unplanned-work', severity: 'medium', title: `Commits reference ${wiLabel(wi)} which is not in ${snapshot.sprint.name}`,
        evidence: [`iteration ${wi.iterationPath || 'none'}`, ...recent.slice(0, 5).map((c) => `commit ${String(c.sha).slice(0, 7)} "${c.subject}" by ${c.author} on ${isoDate(c.date)}`)],
        workItemIds: [wi.id], source: 'combined', recommendation: 'Discuss with the Product Owner: pull the item into the sprint or pause the work.', confidence: EXPLICIT,
      });
    }
  }

  // 8. Commits without work-item references (per author).
  const byAuthor = groupBy(index.untrackedCommits, (c) => c.author || 'unknown');
  for (const [author, commits] of byAuthor) {
    F.add({
      rule: 'commit-without-work-item', severity: 'low', key: author,
      title: `${commits.length} commit(s) by ${author} reference no work item`,
      evidence: commits.slice(0, 6).map((c) => `${String(c.sha).slice(0, 7)} "${c.subject}" (${isoDate(c.date)})`),
      source: 'git', recommendation: 'Reference work items in commit messages (e.g. AB#123) or branch names.', confidence: 1,
    });
  }

  // 9. Duplicate titles among open items.
  const open = items.filter((w) => S.isOpen(w));
  for (let i = 0; i < open.length; i++) {
    for (let j = i + 1; j < open.length; j++) {
      const sim = textSimilarity(open[i].title, open[j].title);
      if (sim >= th.duplicateTitleSimilarity) {
        F.add({
          rule: 'duplicate-title', severity: 'low', title: `Possible duplicates: ${wiLabel(open[i])} and ${wiLabel(open[j])}`,
          evidence: [`"${open[i].title}"`, `"${open[j].title}"`, `title similarity ${round(sim, 2)}`],
          workItemIds: [open[i].id, open[j].id], source: 'azure-boards', recommendation: 'Review both items; close one as duplicate or clarify the difference.', confidence: round(sim, 2),
        });
      }
    }
  }

  metrics.untrackedCommits = index.untrackedCommits.length;
  metrics.unknownReferences = index.unknownRefs.map((r) => r.id);
  return { findings: F.list(), metrics, gaps };
}

module.exports = { analyze };
