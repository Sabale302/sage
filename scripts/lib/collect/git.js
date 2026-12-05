'use strict';
/**
 * Read-only git collection. Uses only read-only git commands.
 * Author e-mails are never collected — names only.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const RS = '\x1e';
const US = '\x1f';
const LOG_FORMAT = `--pretty=format:${RS}%H${US}%an${US}%aI${US}%P${US}%s${US}%b${US}`;

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

function tryGit(args, cwd) {
  try {
    return git(args, cwd);
  } catch {
    return null;
  }
}

function isGitRepo(repoPath) {
  if (!fs.existsSync(repoPath)) return false;
  const out = tryGit(['rev-parse', '--is-inside-work-tree'], repoPath);
  return Boolean(out && out.trim() === 'true');
}

function parseLog(out) {
  const commits = [];
  for (const rec of String(out || '').split(RS)) {
    if (!rec.trim()) continue;
    const parts = rec.split(US);
    if (parts.length < 7) continue;
    const [sha, author, date, parents, subject, body, rest] = parts;
    const parentList = parents.trim() ? parents.trim().split(' ') : [];
    commits.push({
      sha: sha.trim(),
      author: author.trim(),
      date: date.trim(),
      parents: parentList,
      isMerge: parentList.length > 1,
      subject: subject.trim(),
      body: body.trim(),
      files: String(rest || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
      branches: [],
      onDefault: false,
    });
  }
  return commits;
}

function detectDefaultBranch(repoPath, configured) {
  if (configured) return configured;
  const sym = tryGit(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], repoPath);
  if (sym) return sym.trim().replace(/^refs\/remotes\/origin\//, '');
  for (const b of ['main', 'master', 'develop']) {
    if (tryGit(['rev-parse', '--verify', '--quiet', `refs/heads/${b}`], repoPath)) return b;
    if (tryGit(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`], repoPath)) return b;
  }
  return null;
}

function resolveRef(repoPath, branch) {
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    if (tryGit(['rev-parse', '--verify', '--quiet', ref], repoPath)) return ref;
  }
  return null;
}

function parseStatus(out) {
  const status = { staged: [], modified: [], untracked: [], deleted: [], conflicted: [] };
  for (const line of String(out || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const xy = line.slice(0, 2);
    const file = line.slice(3).replace(/^"|"$/g, '');
    if (xy === '??') status.untracked.push(file);
    else if (/U/.test(xy) || xy === 'AA' || xy === 'DD') status.conflicted.push(file);
    else {
      if (xy[0] !== ' ' && xy[0] !== '?') status.staged.push(file);
      if (xy[1] === 'M') status.modified.push(file);
      if (xy[1] === 'D' || xy[0] === 'D') status.deleted.push(file);
    }
  }
  return status;
}

/** Collect git activity -> snapshot.git */
function collectGit({ repoPath = '.', sinceDays = 14, maxCommits = 400, defaultBranch = null, now = new Date() } = {}) {
  const abs = path.resolve(repoPath);
  if (!isGitRepo(abs)) return { available: false, reason: `${abs} is not a git work tree`, commits: [], branches: [], tags: [] };
  const warnings = [];
  const since = new Date(now.getTime() - sinceDays * 86400000).toISOString();
  const currentBranch = (tryGit(['rev-parse', '--abbrev-ref', 'HEAD'], abs) || '').trim() || null;
  const dflt = detectDefaultBranch(abs, defaultBranch);
  if (!dflt) warnings.push('could not detect the default branch; set git.defaultBranch');
  const status = parseStatus(tryGit(['status', '--porcelain=v1', '-uall'], abs));

  const branches = [];
  const refOut = tryGit(['for-each-ref', '--format=%(refname)%09%(committerdate:iso-strict)%09%(objectname)', 'refs/heads', 'refs/remotes'], abs) || '';
  for (const line of refOut.split(/\r?\n/)) {
    const [ref, date, sha] = line.split('\t');
    if (!ref || /\/HEAD$/.test(ref)) continue;
    const name = ref.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\/[^/]+\//, '');
    branches.push({ name, ref, isRemote: ref.startsWith('refs/remotes/'), lastCommitDate: date || null, sha: sha || null });
  }

  const logOut = tryGit(['log', '--all', `--since=${since}`, `--max-count=${maxCommits}`, '--name-only', LOG_FORMAT], abs);
  const commits = logOut === null ? [] : parseLog(logOut);
  if (logOut === null) warnings.push('git log failed (empty repository?)');
  const bySha = new Map(commits.map((c) => [c.sha, c]));

  const defaultRef = dflt ? resolveRef(abs, dflt) : null;
  if (defaultRef) {
    const onDefault = tryGit(['log', defaultRef, '--format=%H', `--since=${since}`, `--max-count=${maxCommits}`], abs) || '';
    for (const sha of onDefault.split(/\r?\n/)) if (bySha.has(sha.trim())) bySha.get(sha.trim()).onDefault = true;
  }
  const seen = new Set();
  for (const b of branches) {
    if (b.name === dflt || seen.has(b.name)) continue;
    if (b.lastCommitDate && new Date(b.lastCommitDate) < new Date(since)) continue;
    seen.add(b.name);
    const out = tryGit(['log', defaultRef ? `${defaultRef}..${b.ref}` : b.ref, '--format=%H', '--max-count=200'], abs) || '';
    for (const sha of out.split(/\r?\n/)) {
      const c = bySha.get(sha.trim());
      if (c && !c.branches.includes(b.name)) c.branches.push(b.name);
    }
  }

  const tagOut = tryGit(['for-each-ref', '--sort=-creatordate', '--count=30', '--format=%(refname:short)%09%(creatordate:iso-strict)', 'refs/tags'], abs) || '';
  const tags = tagOut.split(/\r?\n/).filter(Boolean).map((l) => {
    const [name, date] = l.split('\t');
    return { name, date: date || null };
  });

  return { available: true, repoPath: abs, currentBranch, defaultBranch: dflt, since, status, branches, commits, tags, warnings };
}

/** Commits in a revision range (for release notes). */
function logRange(repoPath, from, to = 'HEAD', maxCommits = 2000) {
  const abs = path.resolve(repoPath);
  if (!isGitRepo(abs)) throw new Error(`${abs} is not a git work tree`);
  return parseLog(git(['log', from ? `${from}..${to}` : to, `--max-count=${maxCommits}`, '--name-only', LOG_FORMAT], abs));
}

module.exports = { collectGit, logRange, parseLog, parseStatus, isGitRepo, detectDefaultBranch };
