'use strict';
/**
 * Module D — Wiki / documentation drift. Compares documentation pages (Azure DevOps wiki or local
 * markdown docs) with verifiable repository facts (repoScan + git). Never writes; Claude drafts page
 * content per the workflow and proposeWikiUpdate() turns an approved draft into an update_wiki action.
 */
const { createFindings, makeAction } = require('./findings');
const { shortHash } = require('../util');

const IGNORED_DOC_TOKENS = new Set(['TODO', 'README', 'API_KEY', 'NODE_ENV', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'UTF_8', 'ISO_8601']);
const CONTAINER_DIRS = new Set(['src', 'lib', 'app', 'apps', 'packages', 'services', 'modules', 'pkg', 'internal']);
const SKIP_AREAS = /^(docs?|tests?|__tests__|spec|\.github|\.azuredevops|scripts)$/i;

function docText(pages) {
  return pages.map((p) => p.content || '').join('\n');
}

function envTokensIn(text) {
  const out = new Set();
  for (const m of text.matchAll(/\b([A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9])\b/g)) if (!IGNORED_DOC_TOKENS.has(m[1]) && m[1].length >= 4) out.add(m[1]);
  return out;
}

function looksLikePath(s) {
  if (/\s|^https?:|^[a-z]+:\/\/|[<>*{}$|]|^-|^\.?\.?$/.test(s)) return false;
  if (/^(npm|node|git|az|yarn|pnpm)\b/.test(s)) return false;
  return /\//.test(s) && /\.[A-Za-z0-9]{1,6}$/.test(s);
}

function analyze(snapshot, { config }) {
  const F = createFindings('WIKI', 'wiki');
  const gaps = [];
  const wiki = snapshot.wiki || {};
  const pages = (wiki.pages || []).filter((p) => typeof p.content === 'string');
  const scan = snapshot.repoScan || {};
  const metrics = { pages: pages.length, docSource: wiki.source || (wiki.available ? 'azure-wiki' : 'none'), envVarsInCode: (scan.envVars || []).length, routesInCode: (scan.routes || []).length };
  if (!pages.length) {
    gaps.push('no documentation pages available (wiki not configured/collected and no local docs) — drift not analyzed');
    return { findings: [], metrics, gaps };
  }
  if (!scan.available) {
    gaps.push('repository scan unavailable — code-vs-documentation drift not analyzed');
    return { findings: [], metrics, gaps };
  }
  const text = docText(pages);
  const lower = text.toLowerCase();
  const pageOf = (needle) => pages.filter((p) => (p.content || '').includes(needle)).map((p) => p.path);

  // Env vars used in code but not documented anywhere.
  const codeEnv = new Map((scan.envVars || []).map((e) => [e.name, e.files || []]));
  const undocumented = [...codeEnv.keys()].filter((n) => !text.includes(n));
  for (const name of undocumented) {
    F.add({ rule: 'undocumented-env-var', severity: 'medium', key: name, title: `Environment variable ${name} is used in code but not documented`, source: 'repo-scan',
      evidence: codeEnv.get(name).slice(0, 4).map((f) => `read in ${f}`).concat([`not mentioned in ${pages.length} documentation page(s)`]),
      recommendation: 'Document the variable (purpose, required/optional, example value) on the setup page.', confidence: 0.9 });
  }
  // Env-like tokens in docs that the code no longer reads (low confidence).
  for (const tok of envTokensIn(text)) {
    if (codeEnv.has(tok)) continue;
    F.add({ rule: 'stale-doc-env-var', severity: 'low', key: tok, title: `Docs mention ${tok} but the code scan did not find it`, source: 'wiki',
      evidence: [`mentioned in ${pageOf(tok).slice(0, 3).join(', ')}`, 'not found in scanned code or .env.example files (may be read indirectly)'],
      recommendation: 'Verify whether the variable is still used; remove or correct the documentation.', confidence: 0.5 });
  }
  // npm scripts referenced in docs that do not exist.
  const scripts = new Set(scan.scripts || []);
  const seenScripts = new Set();
  for (const m of text.matchAll(/\bnpm\s+(?:run(?:-script)?\s+)([A-Za-z0-9:_.-]+)/g)) {
    const s = m[1];
    if (seenScripts.has(s) || scripts.has(s)) continue;
    seenScripts.add(s);
    if (!scan.scripts) continue;
    F.add({ rule: 'doc-npm-script-missing', severity: 'medium', key: s, title: `Docs reference "npm run ${s}" but package.json has no such script`, source: 'combined',
      evidence: [`mentioned in ${pageOf(`npm run ${s}`).slice(0, 3).join(', ') || 'docs'}`, `package.json scripts: ${[...scripts].join(', ') || 'none'}`],
      recommendation: 'Update the command in the documentation or restore the script.', confidence: 0.9 });
  }
  // Backticked repo-relative paths that do not exist.
  const files = new Set((scan.files || []).map((f) => f.replace(/\\/g, '/')));
  if (files.size) {
    const seen = new Set();
    for (const p of pages) {
      for (const m of (p.content || '').matchAll(/`([^`\n]+)`/g)) {
        const raw = m[1].trim().replace(/^\.\//, '');
        if (!looksLikePath(raw) || seen.has(raw)) continue;
        seen.add(raw);
        if (files.has(raw) || [...files].some((f) => f.endsWith('/' + raw))) continue;
        F.add({ rule: 'doc-broken-file-path', severity: 'medium', key: raw, title: `Docs reference ${raw}, which does not exist in the repository`, source: 'combined',
          evidence: [`referenced on ${p.path}`, `not found among ${files.size} scanned files`], recommendation: 'Fix the path or remove the stale reference.', confidence: 0.85 });
      }
    }
  } else gaps.push('repository file list unavailable — documented file paths not verified');
  // Routes in code not documented.
  const undocRoutes = (scan.routes || []).filter((r) => !lower.includes(String(r.path).toLowerCase()));
  if (undocRoutes.length) {
    F.add({ rule: 'undocumented-route', severity: 'low', key: 'routes', title: `${undocRoutes.length} API route(s) in code are not mentioned in the documentation`, source: 'repo-scan',
      evidence: undocRoutes.slice(0, 15).map((r) => `${r.method} ${r.path} (${r.file})`), recommendation: 'Document the routes on the API page (method, path, purpose, auth).', confidence: 0.8,
      data: { routes: undocRoutes } });
  }
  // Recently changed areas with no documentation mention.
  const areas = new Map();
  for (const c of (snapshot.git && snapshot.git.commits) || []) {
    if (c.isMerge) continue;
    for (const f of c.files || []) {
      const parts = f.replace(/\\/g, '/').split('/');
      if (parts.length < 2) continue;
      const area = CONTAINER_DIRS.has(parts[0]) && parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0];
      const leaf = area.split('/').pop();
      if (SKIP_AREAS.test(leaf) || leaf.startsWith('.')) continue;
      if (!areas.has(area)) areas.set(area, new Set());
      areas.get(area).add(String(c.sha).slice(0, 7));
    }
  }
  const undocAreas = [...areas.entries()].filter(([area]) => !lower.includes(area.split('/').pop().toLowerCase()));
  if (undocAreas.length) {
    F.add({ rule: 'undocumented-changed-area', severity: 'low', key: 'areas', title: `${undocAreas.length} recently changed area(s) are not mentioned in the documentation`, source: 'combined',
      evidence: undocAreas.slice(0, 12).map(([a, shas]) => `${a} (${shas.size} commit(s))`), recommendation: 'Check whether these areas need architecture or usage documentation.', confidence: 0.6 });
  }
  metrics.findingsByRule = F.list().reduce((m, f) => ((m[f.rule] = (m[f.rule] || 0) + 1), m), {});
  return { findings: F.list(), metrics, gaps };
}

/**
 * Turn an approved documentation draft into an update_wiki action (executed only via lib/execute.js).
 * @param {{path: string, eTag?: string}} page
 */
function proposeWikiUpdate(page, newContent, summary, { confidence = 1, evidence = [] } = {}) {
  if (!page || !page.path) throw new Error('proposeWikiUpdate: page.path is required');
  if (String(page.path).startsWith('repo:/')) throw new Error(`${page.path} is a repository file — edit it in the repository, not via the wiki API`);
  if (typeof newContent !== 'string' || !newContent.trim()) throw new Error('proposeWikiUpdate: newContent must be non-empty markdown');
  return makeAction({
    type: 'update_wiki',
    workItemId: null,
    payload: { path: page.path, content: newContent, eTag: page.eTag || null, summary: summary || 'documentation update' },
    evidence,
    confidence,
    reason: summary || 'documentation drift',
    idempotencyKey: `update_wiki:${page.path}:${shortHash(newContent)}`,
  });
}

module.exports = { analyze, proposeWikiUpdate, envTokensIn, looksLikePath };
