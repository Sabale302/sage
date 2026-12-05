'use strict';
/**
 * Read-only repository scan that extracts verifiable facts used for documentation drift checks:
 * environment variables read by code, HTTP routes declared in code, npm scripts, and the file list.
 * It never executes anything from the repository.
 */
const fs = require('fs');
const path = require('path');

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'out', 'bin', 'obj', 'vendor', '.venv', 'venv',
  '__pycache__', 'coverage', '.next', '.nuxt', 'target', '.idea', '.vscode', '.sage', '.terraform']);
const CODE_EXT = new Set(['.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx', '.py', '.cs', '.java', '.kt', '.go', '.rb', '.php', '.rs']);
const DOC_EXT = new Set(['.md', '.markdown']);
const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 20000;

const ENV_PATTERNS = [
  /process\.env\.([A-Z][A-Z0-9_]{2,})/g,
  /process\.env\[\s*['"]([A-Z][A-Z0-9_]{2,})['"]\s*\]/g,
  /import\.meta\.env\.([A-Z][A-Z0-9_]{2,})/g,
  /os\.environ\[\s*['"]([A-Z][A-Z0-9_]{2,})['"]\s*\]/g,
  /os\.environ\.get\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
  /os\.getenv\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
  /Environment\.GetEnvironmentVariable\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /System\.getenv\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /os\.Getenv\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /ENV\[\s*['"]([A-Z][A-Z0-9_]{2,})['"]\s*\]/g,
];
const IGNORED_ENV = new Set(['NODE_ENV', 'PATH', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'CI', 'PWD', 'SHELL', 'DEBUG']);

const ROUTE_PATTERNS = [
  { re: /\b(?:app|router|server|api)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`\s]+)['"`]/g },
  { re: /@(?:app|router|bp|api|blueprint)\.(get|post|put|patch|delete|route)\(\s*['"]([^'"]+)['"]/g },
  { re: /\[Http(Get|Post|Put|Patch|Delete)\(\s*"([^"]+)"/g },
  { re: /@(Get|Post|Put|Patch|Delete)Mapping\(\s*(?:value\s*=\s*|path\s*=\s*)?"([^"]+)"/g },
  { re: /\bMap(Get|Post|Put|Patch|Delete)\(\s*"([^"]+)"/g },
];

function walk(root) {
  const files = [];
  const stack = [''];
  while (stack.length && files.length < MAX_FILES) {
    const rel = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) stack.push(r);
      } else if (e.isFile()) files.push(r);
    }
  }
  return files.sort();
}

function readSmall(abs) {
  try {
    if (fs.statSync(abs).size > MAX_FILE_BYTES) return null;
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

function addEnv(map, name, file) {
  if (IGNORED_ENV.has(name)) return;
  if (!map.has(name)) map.set(name, new Set());
  map.get(name).add(file);
}

function scanRepo(repoPath = '.') {
  const root = path.resolve(repoPath);
  if (!fs.existsSync(root)) return { available: false, reason: `${root} does not exist` };
  const files = walk(root);
  const env = new Map();
  const routes = new Map();
  const docs = [];
  for (const rel of files) {
    const ext = path.extname(rel).toLowerCase();
    const base = path.basename(rel);
    if (DOC_EXT.has(ext)) {
      docs.push(rel);
      continue;
    }
    const isEnvExample = /^\.env\.(example|sample|template)$|^env\.example$/i.test(base);
    if (!CODE_EXT.has(ext) && !isEnvExample) continue;
    const text = readSmall(path.join(root, rel));
    if (text === null) continue;
    if (isEnvExample) {
      for (const m of text.matchAll(/^\s*([A-Z][A-Z0-9_]{2,})\s*=/gm)) addEnv(env, m[1], rel);
      continue;
    }
    for (const re of ENV_PATTERNS) for (const m of text.matchAll(re)) addEnv(env, m[1], rel);
    for (const { re } of ROUTE_PATTERNS) {
      for (const m of text.matchAll(re)) {
        const method = m[1].toUpperCase() === 'ROUTE' ? 'ANY' : m[1].toUpperCase();
        const key = `${method} ${m[2]}`;
        if (!routes.has(key)) routes.set(key, { method, path: m[2], file: rel });
      }
    }
  }
  let scripts = [];
  const pkgText = readSmall(path.join(root, 'package.json'));
  if (pkgText) {
    try {
      scripts = Object.keys(JSON.parse(pkgText).scripts || {});
    } catch {
      scripts = [];
    }
  }
  const makeText = readSmall(path.join(root, 'Makefile'));
  const makeTargets = makeText ? [...makeText.matchAll(/^([A-Za-z0-9_.-]+):(?!=)/gm)].map((m) => m[1]) : [];
  return {
    available: true,
    root,
    fileCount: files.length,
    truncated: files.length >= MAX_FILES,
    files,
    docs,
    envVars: [...env.entries()].map(([name, f]) => ({ name, files: [...f].slice(0, 5) })).sort((a, b) => a.name.localeCompare(b.name)),
    routes: [...routes.values()].sort((a, b) => a.path.localeCompare(b.path)),
    scripts,
    makeTargets,
  };
}

/** Read local markdown docs (README, docs/) as pseudo wiki pages, for repos that keep docs in code. */
function readLocalDocs(repoPath, docs, max = 60) {
  const root = path.resolve(repoPath);
  return docs.slice(0, max).map((rel) => ({ path: `repo:/${rel}`, content: readSmall(path.join(root, rel)) || '' }));
}

module.exports = { scanRepo, readLocalDocs, walk };
