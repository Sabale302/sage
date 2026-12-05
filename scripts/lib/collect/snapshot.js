'use strict';
/**
 * Snapshot collector (references/engine-contract.md §1). Every step is isolated: a failure records a
 * warning in meta.warnings and collection continues. Nothing is fabricated — sections without data
 * are left empty/null and the warning explains why.
 */
const path = require('path');
const { collectGit } = require('./git');
const { scanRepo, readLocalDocs } = require('./repo-scan');
const ids = require('../ids');
const { toDate } = require('../util');
const fs = require('fs');
const { collectNotes } = require('./notes');
const localBacklog = require('../local-backlog');

/** Parse config.localBacklog.path when set. Returns null when not configured. */
function readLocalBacklog(repoPath, config) {
  const lb = config.localBacklog || {};
  if (!lb.path) return null;
  const file = path.resolve(repoPath, lb.path);
  if (!fs.existsSync(file)) throw new Error(`${lb.path} not found`);
  return { available: true, path: lb.path, items: localBacklog.parse(fs.readFileSync(file, 'utf8'), lb) };
}

const lc = (s) => String(s || '').toLowerCase();
const wiqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;

async function step(warnings, label, fn, fallback = null) {
  try {
    return await fn();
  } catch (e) {
    warnings.push(`${label}: ${e.message}`);
    return fallback;
  }
}

function emptySnapshot(config, method, now, lookbackDays) {
  const ado = config.azureDevOps || {};
  return {
    meta: { schemaVersion: 1, source: method, collectedAt: now.toISOString(), organization: ado.organization || null, project: ado.project || null,
      team: ado.team || null, repository: ado.repository || null, projectId: null, repositoryId: null, lookbackDays, warnings: [] },
    processStates: {}, sprint: null, iterations: [], workItems: [], comments: {}, git: { available: false },
    pullRequests: [], wiki: { available: false, pages: [] }, repoScan: { available: false }, capacity: null, history: { sprints: [] },
    pipelines: { available: false, definitions: [], runs: [] },
  };
}

const PIPELINE_LINK_CALLS = 60;

/**
 * Azure Pipelines: definitions (filtered by config), runs in the lookback window, failed steps of the newest
 * failed runs and the work items linked to runs. A failed list call leaves available=false with a warning.
 */
async function collectPipelines({ adapter, config, now, lookbackDays, cliDays, W }) {
  const pc = config.azureDevOps.pipelines || {};
  const out = { available: false, definitions: [], runs: [] };
  if (typeof adapter.listBuilds !== 'function') {
    W.push(`pipelines: adapter "${adapter.kind}" cannot read pipeline runs`);
    return out;
  }
  const maxDefs = pc.maxDefinitions ?? 100;
  const defs = await step(W, 'pipeline definitions', () => adapter.listPipelines({ top: maxDefs }));
  if (!defs) return out;
  if (defs.length >= maxDefs) W.push(`pipeline definitions capped at azureDevOps.pipelines.maxDefinitions=${maxDefs}`);
  const wanted = (pc.definitions || []).map((d) => String(d).trim()).filter(Boolean);
  const selected = wanted.length ? defs.filter((d) => wanted.some((w) => w === String(d.id) || lc(w) === lc(d.name))) : defs;
  if (wanted.length && selected.length < wanted.length) {
    const found = new Set(selected.flatMap((d) => [String(d.id), lc(d.name)]));
    const missing = wanted.filter((w) => !found.has(w) && !found.has(lc(w)));
    if (missing.length) W.push(`pipelines: not found (azureDevOps.pipelines.definitions): ${missing.join(', ')}`);
  }
  if (wanted.length && !selected.length) return { ...out, available: true };
  const days = cliDays || pc.lookbackDays || lookbackDays; // collect --days wins over the config
  const maxRuns = pc.maxRuns ?? 200;
  const minTime = new Date(now.getTime() - days * 86400000).toISOString();
  const listed = await step(W, 'pipeline runs', () => adapter.listBuilds({ minTime, top: maxRuns, definitionIds: wanted.length ? selected.map((d) => d.id) : undefined }));
  if (!listed) return out;
  const ids = new Set(selected.map((d) => d.id));
  const runs = wanted.length ? listed.filter((r) => ids.has(r.definitionId)) : listed;
  const res = { available: true, definitions: selected, runs, truncated: listed.length >= maxRuns, timelinesLimited: false, workItemsLimited: false };
  if (res.truncated) W.push(`pipeline runs capped at azureDevOps.pipelines.maxRuns=${maxRuns}; older runs in the last ${days} days were not collected`);

  const failed = runs.filter((r) => r.result === 'failed');
  const maxTl = pc.maxTimelines ?? 10;
  for (const r of failed.slice(0, maxTl)) r.failedSteps = (await step(W, `build ${r.id} timeline`, () => adapter.getBuildTimeline(r.id), [])) || [];
  if (failed.length > maxTl) {
    res.timelinesLimited = true;
    W.push(`failed steps read for the ${maxTl} newest failed runs only (azureDevOps.pipelines.maxTimelines); ${failed.length - maxTl} more failed run(s) have no step details`);
  }
  let calls = 0;
  for (const r of runs) {
    if (calls++ >= PIPELINE_LINK_CALLS) {
      res.workItemsLimited = true;
      W.push(`pipeline run work-item links fetched for the ${PIPELINE_LINK_CALLS} newest runs only`);
      break;
    }
    r.workItemIds = (await step(W, `build ${r.id} work items`, () => adapter.getBuildWorkItemIds(r.id), [])) || [];
  }
  return res;
}

function resolveSprint(iterations, current, configured) {
  if (configured && configured !== 'auto') return iterations.find((it) => lc(it.path) === lc(configured) || lc(it.name) === lc(configured)) || null;
  return current || null;
}

/**
 * @param {{config, policies, adapter: object|null, method: string, now?: Date,
 *          opts?: {days?, history?, comments?, updates?, wiki?: boolean, prs?: boolean, pipelines?: boolean}}} args
 */
async function collectSnapshot({ config, adapter = null, method = 'git-only', now = new Date(), opts = {} }) {
  const lookbackDays = opts.days || config.git.lookbackDays;
  const snap = emptySnapshot(config, adapter ? method : 'git-only', now, lookbackDays);
  const W = snap.meta.warnings;
  const repoPath = path.resolve(config.git.repoPath || '.');

  // Git + repo scan (local, read-only).
  const git = await step(W, 'git', () => collectGit({ repoPath, sinceDays: lookbackDays, maxCommits: config.git.maxCommits, defaultBranch: config.git.defaultBranch, now }));
  if (git) {
    snap.git = git;
    if (!git.available) W.push(`git: ${git.reason}`);
  }
  const scan = await step(W, 'repository scan', () => scanRepo(repoPath));
  if (scan) snap.repoScan = scan;
  const local = await step(W, 'local backlog', () => readLocalBacklog(repoPath, config));
  if (local) snap.localBacklog = local;
  const localIds = new Set(((local && local.items) || []).map((i) => i.id));
  const notes = await step(W, 'work notes', () => collectNotes({ repoPath, config, localIds }));
  if (notes) {
    snap.notes = notes;
    if (notes.truncated) W.push(`work notes: more than ${config.notes.maxFiles} files; only the first ${config.notes.maxFiles} were read`);
  }

  const live = adapter && typeof adapter.listIterations === 'function';
  if (!adapter) W.push('Azure DevOps not connected — git-only snapshot (no work items, sprint, PRs or wiki)');
  else if (!live) W.push(`adapter "${adapter.kind}" does not support live collection — git-only snapshot`);

  if (live) {
    const ado = config.azureDevOps;
    const project = await step(W, 'project lookup', () => adapter.getProject());
    if (project) snap.meta.projectId = project.id;
    if (ado.repository) {
      const repo = await step(W, 'repository lookup', () => adapter.getRepository());
      if (repo) {
        snap.meta.repositoryId = repo.id;
        if (snap.git.available && !snap.git.defaultBranch && repo.defaultBranch) snap.git.defaultBranch = repo.defaultBranch;
      }
    } else W.push('azureDevOps.repository not set — pull requests not collected');

    // Iterations / sprint.
    if (ado.team) {
      snap.iterations = (await step(W, 'iterations', () => adapter.listIterations(), [])) || [];
      const current = await step(W, 'current iteration', () => adapter.getCurrentIteration());
      snap.sprint = resolveSprint(snap.iterations, current, config.sprint.current);
      if (!snap.sprint) W.push(`current sprint not found (sprint.current = ${config.sprint.current})`);
    } else W.push('azureDevOps.team not set — sprint, capacity and history not collected');

    const sprintIds = snap.sprint ? (await step(W, 'sprint work items', () => adapter.getIterationWorkItemIds(snap.sprint.id), [])) || [] : [];

    // Process states for configured types.
    const configuredTypes = [...new Set(Object.values(config.workItems.types || {}).flat())];
    const available = await step(W, 'work item types', () => adapter.listWorkItemTypes(), null);
    const loadStates = async (type) => {
      if (snap.processStates[type]) return;
      const st = await step(W, `states for ${type}`, () => adapter.getWorkItemTypeStates(type));
      if (st && st.length) snap.processStates[type] = st;
    };
    for (const t of configuredTypes) if (!available || available.includes(t)) await loadStates(t);

    // Open backlog + recently changed items via WIQL (category-based exclusion with known state names).
    const closed = new Set();
    for (const list of Object.values(snap.processStates)) for (const s of list) if (['Completed', 'Removed'].includes(s.category)) closed.add(s.name);
    const max = config.collect.maxWorkItems;
    let openIds = [];
    if (closed.size) {
      openIds = (await step(W, 'open backlog query', () => adapter.queryIds(
        `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.State] NOT IN (${[...closed].map(wiqlStr).join(', ')}) ORDER BY [System.ChangedDate] DESC`, max), [])) || [];
    } else W.push('process states unknown — open backlog query skipped');
    const recentIds = (await step(W, 'recently changed query', () => adapter.queryIds(
      `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.ChangedDate] >= @today - ${Number(lookbackDays)} AND [System.State] <> 'Removed' ORDER BY [System.ChangedDate] DESC`, max), [])) || [];

    // Items referenced by git (filled after PRs as well).
    const gitRefs = new Set();
    for (const c of snap.git.commits || []) for (const id of ids.idsFromCommit(c, config)) gitRefs.add(id);
    for (const b of snap.git.branches || []) for (const id of ids.idsFromBranch(b.name, config)) gitRefs.add(id);

    // Pull requests.
    if (opts.prs !== false && ado.repository) {
      const prs = (await step(W, 'pull requests', () => adapter.listPullRequests({ status: 'all', top: config.collect.maxPullRequests }), [])) || [];
      const since = new Date(now.getTime() - lookbackDays * 86400000 * 2);
      snap.pullRequests = prs.filter((p) => p.status === 'active' || toDate(p.closedDate || p.creationDate) >= since);
      let linkCalls = 0;
      for (const pr of snap.pullRequests) {
        if (linkCalls++ >= 60) { W.push('PR work-item links fetched for the 60 most recent PRs only'); break; }
        pr.workItemIds = (await step(W, `PR ${pr.id} work items`, () => adapter.getPullRequestWorkItemIds(pr.id), [])) || [];
        for (const id of pr.workItemIds) gitRefs.add(id);
        for (const id of ids.idsFromText(`${pr.title}\n${pr.description}`, config)) gitRefs.add(id);
        for (const id of ids.idsFromBranch(pr.sourceBranch, config)) gitRefs.add(id);
      }
    } else if (opts.prs === false) W.push('pull requests skipped (--no-prs)');

    // Azure Pipelines (CI). Work items linked to runs are collected like git references.
    const pcfg = ado.pipelines || {};
    if (opts.pipelines === false) W.push('pipelines skipped (--no-pipelines)');
    else if (pcfg.enabled === false) W.push('pipelines not collected (azureDevOps.pipelines.enabled is false)');
    else {
      snap.pipelines = await collectPipelines({ adapter, config, now, lookbackDays, cliDays: opts.days, W });
      for (const r of snap.pipelines.runs) for (const id of r.workItemIds || []) gitRefs.add(id);
    }

    const allIds = [...new Set([...sprintIds, ...openIds, ...recentIds, ...gitRefs])].slice(0, max);
    if (sprintIds.length + openIds.length + recentIds.length + gitRefs.size > max) W.push(`work items capped at collect.maxWorkItems=${max}`);
    snap.workItems = (await step(W, 'work items', () => adapter.getWorkItems(allIds), [])) || [];
    const sprintSet = new Set(sprintIds);
    for (const wi of snap.workItems) wi.inSprint = sprintSet.has(wi.id) || Boolean(snap.sprint && wi.iterationPath && lc(wi.iterationPath) === lc(snap.sprint.path));
    // Parents referenced but not collected (needed for hierarchy checks).
    const have = new Set(snap.workItems.map((w) => w.id));
    const parents = [...new Set(snap.workItems.map((w) => w.parentId).filter((p) => p && !have.has(p)))].slice(0, 200);
    if (parents.length) snap.workItems.push(...(((await step(W, 'parent work items', () => adapter.getWorkItems(parents), [])) || []).map((w) => ({ ...w, inSprint: false }))));
    for (const t of new Set(snap.workItems.map((w) => w.type))) await loadStates(t);

    const sprintItems = snap.workItems.filter((w) => w.inSprint);
    if (opts.comments) {
      for (const wi of sprintItems) {
        const c = await step(W, `comments for ${wi.id}`, () => adapter.getComments(wi.id, config.collect.maxComments));
        if (c) snap.comments[wi.id] = c;
      }
    }
    if (opts.updates) {
      for (const wi of sprintItems.slice(0, config.collect.maxUpdates)) {
        const h = await step(W, `history for ${wi.id}`, () => adapter.getUpdates(wi.id));
        if (h) wi.history = h;
      }
    }
    if (snap.sprint) snap.capacity = await step(W, 'capacity', () => adapter.getCapacities(snap.sprint.id));
    if (snap.capacity && !snap.capacity.length) snap.capacity = null;

    // History: completed work of past sprints (items currently in each iteration).
    const historyCount = opts.history !== undefined ? opts.history : config.sprint.historyCount;
    const past = snap.iterations.filter((it) => it.timeFrame === 'past' && toDate(it.finishDate)).sort((a, b) => toDate(b.finishDate) - toDate(a.finishDate)).slice(0, historyCount);
    for (const it of past) {
      const res = await step(W, `history ${it.name}`, async () => {
        const itemIds = await adapter.getIterationWorkItemIds(it.id);
        const items = await adapter.getWorkItems(itemIds);
        for (const w of items) if (!snap.processStates[w.type]) await loadStates(w.type);
        const cat = (w) => ((snap.processStates[w.type] || []).find((s) => s.name === w.state) || {}).category;
        const est = items.filter((w) => typeof w.storyPoints === 'number');
        const done = items.filter((w) => ['Completed', 'Resolved'].includes(cat(w)));
        return { name: it.name, path: it.path, startDate: it.startDate, finishDate: it.finishDate,
          completedPoints: done.filter((w) => typeof w.storyPoints === 'number').reduce((s, w) => s + w.storyPoints, 0),
          totalPoints: est.reduce((s, w) => s + w.storyPoints, 0), completedCount: done.length, totalCount: items.length,
          basis: 'items currently assigned to the iteration and their current state (not a point-in-time record)' };
      });
      if (res) snap.history.sprints.push(res);
    }
  }

  // Documentation: Azure DevOps wiki or local markdown docs.
  if (opts.wiki === false) W.push('documentation skipped (--no-wiki)');
  else if (live && config.azureDevOps.wiki && config.azureDevOps.wiki.name) {
    const wcfg = config.azureDevOps.wiki;
    const paths = await step(W, 'wiki page list', () => adapter.listWikiPages(wcfg.rootPath || '/'));
    if (paths) {
      const pages = [];
      if (paths.length > wcfg.maxPages) W.push(`wiki has ${paths.length} pages; only the first ${wcfg.maxPages} were read`);
      for (const p of paths.slice(0, wcfg.maxPages)) {
        const pg = await step(W, `wiki page ${p}`, () => adapter.getWikiPage(p));
        if (pg) pages.push(pg);
      }
      snap.wiki = { available: true, source: 'azure-wiki', name: wcfg.name, pages };
    }
  } else {
    const local = (config.azureDevOps.wiki && config.azureDevOps.wiki.localPath) || null;
    const root = local ? path.resolve(local) : repoPath;
    const localScan = local ? scanRepo(root) : snap.repoScan;
    if (localScan && localScan.available && localScan.docs.length) {
      snap.wiki = { available: true, source: 'local', name: local ? 'local docs' : 'repository docs', pages: readLocalDocs(root, localScan.docs, config.azureDevOps.wiki.maxPages) };
    } else W.push('no Azure DevOps wiki configured and no local markdown docs found');
  }
  return snap;
}

module.exports = { collectSnapshot, collectPipelines, resolveSprint, readLocalBacklog };
