'use strict';
/**
 * The ONLY git write SAGE performs: create (or switch to) a local work branch for `sage start`.
 * Kept separate from lib/collect/git.js, which stays strictly read-only.
 * Never pushes, never deletes, never resets, never stashes, never force-switches.
 */
const { execFileSync } = require('child_process');
const { isGitRepo, detectDefaultBranch, parseStatus } = require('./collect/git');

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}
function tryGit(args, cwd) {
  try {
    return git(args, cwd);
  } catch {
    return null;
  }
}
const refExists = (ref, cwd) => Boolean(tryGit(['rev-parse', '--verify', '--quiet', ref], cwd));

/**
 * Describe what `createWorkBranch` would do, without changing anything.
 * @returns {{ok, branch, base, baseRef, exists, current, dirty, warnings, reason?}}
 */
function inspectBranch(repoPath, branch, { defaultBranch } = {}) {
  if (!isGitRepo(repoPath)) return { ok: false, branch, reason: `${repoPath} is not a git work tree`, warnings: [] };
  const warnings = [];
  const current = (tryGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoPath) || '').trim();
  const exists = refExists(`refs/heads/${branch}`, repoPath);
  const base = detectDefaultBranch(repoPath, defaultBranch);
  const baseRef = base ? (refExists(`refs/remotes/origin/${base}`, repoPath) ? `origin/${base}` : refExists(`refs/heads/${base}`, repoPath) ? base : null) : null;
  const status = parseStatus(tryGit(['status', '--porcelain'], repoPath));
  const dirty = status.staged.length + status.modified.length + status.deleted.length > 0;
  if (status.conflicted.length) return { ok: false, branch, reason: 'the working tree has merge conflicts — resolve them first', warnings };
  if (!exists && !baseRef) return { ok: false, branch, reason: 'could not determine the default branch to start from (set git.defaultBranch)', warnings };
  if (dirty) warnings.push('the working tree has uncommitted changes; they will be carried onto the work branch');
  return { ok: true, branch, base, baseRef, exists, current, dirty, warnings };
}

/**
 * Create the branch from the (freshly fetched) default branch and switch to it, or switch to it if it exists.
 * @returns {{status: 'created'|'switched'|'already-on'|'failed', branch, base?, detail, warnings}}
 */
function createWorkBranch(repoPath, branch, { defaultBranch, fetch = true } = {}) {
  const pre = inspectBranch(repoPath, branch, { defaultBranch });
  if (!pre.ok) return { status: 'failed', branch, detail: pre.reason, warnings: pre.warnings };
  const warnings = [...pre.warnings];
  if (pre.current === branch) return { status: 'already-on', branch, detail: `already on ${branch}`, warnings };
  try {
    if (pre.exists) {
      git(['switch', branch], repoPath);
      return { status: 'switched', branch, detail: `switched to existing branch ${branch}`, warnings };
    }
    let baseRef = pre.baseRef;
    const remotes = (tryGit(['remote'], repoPath) || '').split(/\r?\n/);
    if (fetch && remotes.includes('origin')) {
      if (tryGit(['fetch', '--quiet', 'origin', pre.base], repoPath) === null) warnings.push(`could not fetch origin/${pre.base}; branching from the local copy`);
      else if (refExists(`refs/remotes/origin/${pre.base}`, repoPath)) baseRef = `origin/${pre.base}`;
    }
    git(['switch', '--no-track', '-c', branch, baseRef], repoPath);
    return { status: 'created', branch, base: baseRef, detail: `created ${branch} from ${baseRef}`, warnings };
  } catch (e) {
    const msg = String((e.stderr && e.stderr.toString()) || e.message).trim().split(/\r?\n/)[0];
    return { status: 'failed', branch, detail: `git: ${msg}`, warnings };
  }
}

module.exports = { inspectBranch, createWorkBranch };
