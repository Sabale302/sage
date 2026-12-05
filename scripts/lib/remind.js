'use strict';
/**
 * `sage remind` — a short, read-only nudge, meant to run at the start of a Claude session (SessionStart hook).
 * Shows: the ticket behind the current branch, my open tickets, my tickets whose PR is merged but which are
 * still open ("run /sage-sync my"), and an active PR for the current branch ("run /sage-wiki").
 * Never writes anything. In --hook mode it never fails: errors and slowness become a one-line note.
 */
const { execFileSync } = require('child_process');
const ids = require('./ids');
const { gatherContext, listMyOpenItems } = require('./start-work');

const MAX_LISTED = 10;
const MERGED_PR_SCAN = 30;

function currentBranch(repoPath) {
  try {
    const b = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoPath || process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return b && b !== 'HEAD' ? b : null;
  } catch {
    return null;
  }
}

async function prWorkItemIds(adapter, pr, config) {
  if (Array.isArray(pr.workItemIds) && pr.workItemIds.length) return pr.workItemIds;
  if (typeof adapter.getPullRequestWorkItemIds === 'function') {
    const linked = await adapter.getPullRequestWorkItemIds(pr.id).catch(() => []);
    if (linked.length) return linked;
  }
  return ids.idsFromBranch(pr.sourceBranch, config);
}

/**
 * @returns {{branch, branchIds:number[], ado:boolean, adoNote:string|null, myOpen:object[], mergedNotDone:object[], activePr:object|null}}
 */
async function remind({ adapter, config, snapshot = {}, repoPath = null, as = null, branch } = {}) {
  const br = branch !== undefined ? branch : currentBranch(repoPath);
  const report = { branch: br, branchIds: br ? ids.idsFromBranch(br, config) : [], ado: false, adoNote: null, myOpen: [], mergedNotDone: [], activePr: null };
  if (!adapter) {
    const ado = (config && config.azureDevOps) || {};
    report.adoNote = (!ado.organization || !ado.project)
      ? 'Azure DevOps is not set up for this repository (no organization/project in config; run `sage init`); showing git only'
      : 'Azure DevOps not reachable; showing git only';
    return report;
  }
  const ctx = await gatherContext({ adapter, snapshot, as });
  const mine = await listMyOpenItems(ctx, config, { allSprints: true });
  report.ado = true;
  report.myOpen = mine.map((w) => ({ id: w.id, title: w.title, state: w.state, type: w.type }));

  if (typeof adapter.listPullRequests === 'function') {
    const [active, merged] = await Promise.all([
      br ? adapter.listPullRequests({ status: 'active', top: 100 }).catch(() => []) : [],
      mine.length ? adapter.listPullRequests({ status: 'completed', top: MERGED_PR_SCAN }).catch(() => []) : [],
    ]);
    const pr = active.find((p) => ids.shortBranch(p.sourceBranch) === br);
    if (pr) report.activePr = { id: pr.id, title: pr.title, targetBranch: ids.shortBranch(pr.targetBranch) };

    const myIds = new Map(mine.map((w) => [w.id, w]));
    const linked = await Promise.all(merged.map(async (p) => ({ pr: p, wis: await prWorkItemIds(adapter, p, config) })));
    const seen = new Set();
    for (const { pr: p, wis } of linked) {
      for (const id of wis) {
        if (!myIds.has(id) || seen.has(id)) continue;
        seen.add(id);
        const w = myIds.get(id);
        report.mergedNotDone.push({ id, title: w.title, state: w.state, prId: p.id });
      }
    }
  }
  return report;
}

function renderRemind(r, { hook = false } = {}) {
  const lines = [];
  lines.push(hook ? '[SAGE] reminders' : '# SAGE reminders', '');
  if (r.branch) {
    const t = r.branchIds.length ? ` → ticket ${r.branchIds.map((i) => `#${i}`).join(', ')}` : ' (no ticket id in the branch name)';
    lines.push(`- Branch \`${r.branch}\`${t}`);
  }
  if (r.adoNote) lines.push(`- ${r.adoNote}`);
  if (r.activePr) lines.push(`- PR !${r.activePr.id} is open for this branch → run /sage-wiki to update the wiki pages this change touches`);
  if (r.mergedNotDone.length) {
    lines.push(`- ${r.mergedNotDone.length} of your ticket(s) have merged code but are still open → run /sage-sync my`);
    for (const w of r.mergedNotDone.slice(0, MAX_LISTED)) lines.push(`  - #${w.id} ${w.title} [${w.state}] (PR !${w.prId})`);
  }
  if (r.ado) {
    if (!r.myOpen.length) lines.push('- No open tickets assigned to you');
    else {
      lines.push(`- Your open tickets: ${r.myOpen.length}${hook ? ' (run /sage-start to pick one)' : ''}`);
      if (!hook) for (const w of r.myOpen.slice(0, MAX_LISTED)) lines.push(`  - #${w.id} ${w.title} [${w.state}]`);
    }
  }
  if (lines.length === 2) lines.push('- Nothing to remind you about');
  return lines.join('\n') + '\n';
}

/** Run remind with a time limit. In hook mode, never throws. */
async function runRemind(args, { hook = false, timeoutMs = 8000 } = {}) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
  });
  try {
    return await Promise.race([remind(args), timeout]);
  } catch (e) {
    if (!hook) throw e;
    const br = args.branch !== undefined ? args.branch : currentBranch(args.repoPath);
    return { branch: br, branchIds: br ? ids.idsFromBranch(br, args.config) : [], ado: false,
      adoNote: `Azure DevOps check skipped (${String(e.message || e).split('\n')[0]})`, myOpen: [], mergedNotDone: [], activePr: null };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { remind, runRemind, renderRemind, currentBranch };
