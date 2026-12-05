'use strict';
/**
 * Work-item reference extraction from commit messages, branch names and PR text.
 * Patterns are configurable (config.git.workItemPatterns); each regex must have one capture group = the ID.
 */

const DEFAULT_PATTERNS = {
  // AB#123 is the Azure Boards linking syntax; "#123" is the common shorthand.
  commit: [
    'AB#(\\d+)',
    '(?:^|[\\s(\\[,;])#(\\d+)\\b',
    '\\b(?:fixes|fixed|closes|closed|resolves|resolved|refs?|related to)\\s+(?:work ?item\\s+)?#?(\\d+)\\b',
  ],
  // feature/1234-login, users/alex/1234, bug/1234_crash, wi-1234, pbi1234
  branch: [
    '(?:^|/)(\\d{1,7})(?=[-_/]|$)',
    '(?:^|[/_-])(?:wi|ab|item|pbi|bug|task|us|story)[-_]?(\\d{1,7})(?=[-_/]|$)',
  ],
};

const DEFAULT_IGNORED_BRANCHES = ['^release(s)?/', '^hotfix/v?\\d+\\.', '^v?\\d+\\.\\d+', '^dependabot/', '^renovate/'];

function compile(list) {
  return (list || []).map((p) => (p instanceof RegExp ? new RegExp(p.source, 'gi') : new RegExp(p, 'gi')));
}

function extract(text, patterns) {
  if (!text) return [];
  const found = new Map();
  for (const re of compile(patterns)) {
    let m;
    while ((m = re.exec(text)) !== null) {
      const id = parseInt(m[1], 10);
      if (Number.isFinite(id) && id > 0 && !found.has(id)) found.set(id, re.source);
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return [...found.entries()].map(([id, pattern]) => ({ id, pattern }));
}

function patternsFrom(config) {
  const p = (config && config.git && config.git.workItemPatterns) || {};
  return {
    commit: p.commit && p.commit.length ? p.commit : DEFAULT_PATTERNS.commit,
    branch: p.branch && p.branch.length ? p.branch : DEFAULT_PATTERNS.branch,
  };
}

function shortBranch(name) {
  return String(name || '').replace(/^(refs\/heads\/|refs\/remotes\/[^/]+\/|origin\/)/, '');
}

function isIgnoredBranch(name, config) {
  const list = (config && config.git && config.git.ignoreBranches) || DEFAULT_IGNORED_BRANCHES;
  const short = shortBranch(name);
  return list.some((p) => new RegExp(p, 'i').test(short));
}

function idsFromCommit(commit, config) {
  return extract(`${commit.subject || ''}\n${commit.body || ''}`, patternsFrom(config).commit).map((x) => x.id);
}

function idsFromBranch(branchName, config) {
  if (!branchName || isIgnoredBranch(branchName, config)) return [];
  return extract(shortBranch(branchName), patternsFrom(config).branch).map((x) => x.id);
}

function idsFromText(text, config) {
  return extract(text, patternsFrom(config).commit).map((x) => x.id);
}

module.exports = {
  DEFAULT_PATTERNS,
  DEFAULT_IGNORED_BRANCHES,
  extract,
  idsFromCommit,
  idsFromBranch,
  idsFromText,
  isIgnoredBranch,
  shortBranch,
};
