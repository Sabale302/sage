'use strict';
/**
 * Wiki page map: which wiki pages document the files a branch changed.
 * Config: azureDevOps.wiki.pageMap (JSON file, repo-relative) and azureDevOps.wiki.ignore (regex strings).
 * The page map is { "<repo path prefix>": ["/Wiki/Page", ...] }; keys starting with "_" are comments.
 * The longest matching prefix wins. Read-only: uses only `git merge-base`, `git diff --name-only`, `git ls-files`.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { detectDefaultBranch } = require('./collect/git');

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Parse a page-map object: drops "_" keys, checks every value is a list of page paths. */
function normalizePageMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('page map must be a JSON object of "path prefix": ["/Page", ...]');
  const map = {};
  for (const [prefix, pages] of Object.entries(raw)) {
    if (prefix.startsWith('_')) continue;
    const list = Array.isArray(pages) ? pages : [pages];
    if (!list.length || list.some((p) => typeof p !== 'string' || !p.trim())) throw new Error(`page map entry "${prefix}" must list one or more page paths`);
    map[prefix.replace(/\\/g, '/')] = list.map((p) => p.trim());
  }
  return map;
}

function loadPageMap(file) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`cannot read wiki page map ${file}: ${e.message}`);
  }
  return normalizePageMap(raw);
}

function compileIgnore(list) {
  return (list || []).map((p) => (p instanceof RegExp ? p : new RegExp(p)));
}

/**
 * @returns {{pages: {page: string, files: string[]}[], unmapped: string[], ignored: string[]}}
 */
function mapFiles(files, map, ignore = []) {
  const prefixes = Object.keys(map).sort((a, b) => b.length - a.length);
  const ignoreRes = compileIgnore(ignore);
  const pages = new Map();
  const unmapped = [];
  const ignored = [];
  for (const raw of files) {
    const file = String(raw).replace(/\\/g, '/');
    if (ignoreRes.some((re) => re.test(file))) {
      ignored.push(file);
      continue;
    }
    const hit = prefixes.find((p) => file.startsWith(p));
    if (!hit) {
      unmapped.push(file);
      continue;
    }
    for (const page of map[hit]) {
      if (!pages.has(page)) pages.set(page, []);
      pages.get(page).push(file);
    }
  }
  return { pages: [...pages.entries()].map(([page, list]) => ({ page, files: list })), unmapped, ignored };
}

/** Wiki page "/Area/My Page" ↔ file "<clone>/Area/My-Page.md" (Azure DevOps git-wiki naming: spaces become "-"). */
function pageToFile(pagePath, localPath = '.') {
  const segs = String(pagePath).split('/').filter(Boolean).map((s) => s.replace(/ /g, '-'));
  if (!segs.length) throw new Error(`not a wiki page path: ${pagePath}`);
  segs[segs.length - 1] += '.md';
  return path.join(localPath, ...segs);
}

/**
 * Files changed on this branch: committed since the merge-base with `base`, plus uncommitted and untracked ones.
 * @returns {{base: string, mergeBase: string, files: string[]}}
 */
function changedFiles(repoPath = '.', base = null) {
  const ref = base || detectDefaultBranch(repoPath, null);
  if (!ref) throw new Error('cannot find the base branch; pass --base <ref>');
  let mergeBase;
  try {
    [mergeBase] = git(['merge-base', 'HEAD', ref], repoPath);
  } catch (e) {
    throw new Error(`git merge-base HEAD ${ref} failed: ${String(e.stderr || e.message).trim()}`);
  }
  const files = new Set([...git(['diff', '--name-only', mergeBase], repoPath), ...git(['ls-files', '--others', '--exclude-standard'], repoPath)]);
  return { base: ref, mergeBase, files: [...files].sort() };
}

function renderPages(result, { base, localPath } = {}) {
  const out = [];
  for (const { page, files } of result.pages) {
    out.push(localPath ? `${page}    (${pageToFile(page, localPath).replace(/\\/g, '/')})` : page);
    for (const f of files) out.push(`    ${f}`);
  }
  if (result.unmapped.length) {
    out.push('', 'UNMAPPED (pick a page by reading the wiki, or add a page-map line):');
    for (const f of result.unmapped) out.push(`    ${f}`);
  }
  if (!result.pages.length && !result.unmapped.length) out.push(`No documented code changed against ${base || 'the base branch'}.`);
  return out.join('\n') + '\n';
}

module.exports = { normalizePageMap, loadPageMap, mapFiles, pageToFile, changedFiles, renderPages };
