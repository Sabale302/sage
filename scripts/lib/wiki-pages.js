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

function hasRef(ref, cwd) {
  try {
    git(['rev-parse', '--verify', '--quiet', ref], cwd);
    return true;
  } catch {
    return false;
  }
}

/** null when no localPath is set; else whether the local wiki clone folder exists. */
function cloneFound(localPath, repoPath = '.') {
  return localPath ? fs.existsSync(path.resolve(repoPath, localPath)) : null;
}

const noCloneMsg = (p) => `wiki clone ${p} not found: page existence unknown (clone it, or run in the main checkout)`;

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

/** Fill a new-page template (azureDevOps.wiki.pageTemplate): {title} = last part of the page path, {page} = the full path. */
function renderPageTemplate(template, pagePath) {
  const page = String(pagePath).trim();
  const title = page.split('/').filter(Boolean).pop() || '';
  const text = String(template).replace(/\{title\}/g, () => title).replace(/\{page\}/g, () => page);
  return text.endsWith('\n') ? text : `${text}\n`;
}

/** Characters that Azure DevOps encodes in git-wiki file names ("-" becomes %2D), so pageToFile() cannot map them. */
const ENCODED_NAME_CHARS = [':', '<', '>', '*', '?', '|', '-', '"', '#'];

/** Problems with the page names in a path, as short messages (empty = fine). */
function pageNameProblems(pagePath) {
  const problems = [];
  for (const seg of String(pagePath).split('/').filter(Boolean)) {
    const bad = ENCODED_NAME_CHARS.filter((c) => seg.includes(c));
    if (bad.length) problems.push(`page name "${seg}" contains ${bad.map((c) => `"${c}"`).join(', ')}: the wiki encodes these in file names; use a plain name`);
  }
  return problems;
}

/**
 * Everything needed to add a new page to a local git-wiki clone (read-only: nothing is written).
 * @returns {{page, title, file, exists, order: {file, name, listed}, content, warnings}}
 */
function newPagePlan(pagePath, { template, localPath = null, repoPath = '.' } = {}) {
  const page = String(pagePath).trim();
  if (/^[A-Za-z]:[\\/]/.test(page)) throw new Error(`"${page}" looks like Git Bash turned "/Area/Page" into a Windows path; run with MSYS_NO_PATHCONV=1`);
  if (!page.startsWith('/') || !page.split('/').filter(Boolean).length) throw new Error(`not a wiki page path (must start with "/"): ${pagePath}`);
  const warnings = pageNameProblems(page);
  const out = { page, title: page.split('/').filter(Boolean).pop(), file: null, exists: null, order: null, content: renderPageTemplate(template, page), warnings };
  if (!localPath) return out;
  // Paths are shown relative to the repo (as in wiki-pages) and checked against the repo root.
  const file = pageToFile(page, localPath);
  const orderFile = path.join(path.dirname(file), '.order');
  const name = path.basename(file, '.md');
  const orderAbs = path.resolve(repoPath, orderFile);
  const listed = fs.existsSync(orderAbs) ? fs.readFileSync(orderAbs, 'utf8').split(/\r?\n/).map((s) => s.trim()).includes(name) : false;
  out.file = file.replace(/\\/g, '/');
  out.order = { file: orderFile.replace(/\\/g, '/'), name, listed };
  if (!cloneFound(localPath, repoPath)) {
    warnings.push(noCloneMsg(localPath)); // exists stays null: unknown
    return out;
  }
  out.exists = fs.existsSync(path.resolve(repoPath, file));
  if (out.exists) warnings.push(`${out.file} already exists: edit the page, do not seed it again`);
  return out;
}

function renderNewPage(plan) {
  const out = [];
  for (const w of plan.warnings) out.push(`WARNING: ${w}`);
  if (plan.file) {
    const state = plan.exists === null ? '  (unknown: no wiki clone)' : plan.exists ? '  (exists)' : '  (new)';
    out.push(`File:   ${plan.file}${state}`);
    out.push(`.order: ${plan.order.file} — ${plan.order.listed ? `already lists "${plan.order.name}"` : `add the line "${plan.order.name}"`}`);
  }
  out.push('', '----- page content (fill the sections from the code) -----', plan.content.replace(/\n$/, ''));
  return out.join('\n') + '\n';
}

/**
 * Files changed on this branch: committed since the merge-base with `base`, plus uncommitted and untracked ones.
 * @returns {{base: string, mergeBase: string, files: string[]}}
 */
function changedFiles(repoPath = '.', base = null) {
  let ref = base;
  if (!ref) {
    const b = detectDefaultBranch(repoPath, null);
    if (!b) throw new Error('cannot find the base branch; pass --base <ref>');
    // The local default branch is often behind; the remote one is what the PR merges into.
    ref = hasRef(`refs/remotes/origin/${b}`, repoPath) ? `origin/${b}` : b;
  }
  let mergeBase;
  try {
    [mergeBase] = git(['merge-base', 'HEAD', ref], repoPath);
  } catch (e) {
    throw new Error(`git merge-base HEAD ${ref} failed: ${String(e.stderr || e.message).trim()}`);
  }
  const files = new Set([...git(['diff', '--name-only', mergeBase], repoPath), ...git(['ls-files', '--others', '--exclude-standard'], repoPath)]);
  return { base: ref, mergeBase, files: [...files].sort() };
}

function renderPages(result, { base, localPath, repoPath = '.' } = {}) {
  const out = [];
  const found = cloneFound(localPath, repoPath);
  if (found === false) out.push(noCloneMsg(localPath), '');
  for (const { page, files } of result.pages) {
    const file = localPath ? pageToFile(page, localPath) : null;
    const isNew = found && !fs.existsSync(path.resolve(repoPath, file)) ? `  NEW PAGE: start from sage wiki-template --page "${page}"` : '';
    out.push(file ? `${page}    (${file.replace(/\\/g, '/')})${isNew}` : page);
    for (const f of files) out.push(`    ${f}`);
  }
  if (result.unmapped.length) {
    out.push('', 'UNMAPPED (pick a page by reading the wiki, or add a page-map line):');
    for (const f of result.unmapped) out.push(`    ${f}`);
  }
  if (!result.pages.length && !result.unmapped.length) out.push(`No documented code changed against ${base || 'the base branch'}.`);
  return out.join('\n') + '\n';
}

module.exports = { normalizePageMap, loadPageMap, mapFiles, pageToFile, changedFiles, cloneFound, renderPages, renderPageTemplate, pageNameProblems, newPagePlan, renderNewPage };
