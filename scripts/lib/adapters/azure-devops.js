'use strict';
/**
 * Azure DevOps REST adapter (API version 7.1). Implements the SAGE adapter interface
 * documented in ./index.js. Every method returns NORMALIZED objects (see references/engine-contract.md).
 */
const { AdoError } = require('./transports');
const { toDate, round, truncate } = require('../util');

const enc = encodeURIComponent;
const shortRef = (ref) => String(ref || '').replace(/^refs\/heads\//, '');
// Build issue text can quote commit authors; keep display names only.
const noEmail = (s) => String(s || '').replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<e-mail>');

const REL_KIND = {
  'System.LinkTypes.Hierarchy-Reverse': 'parent',
  'System.LinkTypes.Hierarchy-Forward': 'child',
  'System.LinkTypes.Dependency-Reverse': 'predecessor',
  'System.LinkTypes.Dependency-Forward': 'successor',
  'System.LinkTypes.Related': 'related',
  'System.LinkTypes.Duplicate-Forward': 'duplicate',
  'System.LinkTypes.Duplicate-Reverse': 'duplicate-of',
};
const KIND_REL = Object.fromEntries(Object.entries(REL_KIND).map(([k, v]) => [v, k]));

/** Parse Azure DevOps relations into SAGE's normalized relation list. */
function normalizeRelations(relations) {
  const out = [];
  for (const r of relations || []) {
    const rel = r.rel || '';
    const url = r.url || '';
    const idMatch = url.match(/\/workItems\/(\d+)$/i);
    const targetId = idMatch ? parseInt(idMatch[1], 10) : null;
    if (REL_KIND[rel] && targetId) {
      out.push({ kind: REL_KIND[rel], targetId });
    } else if (rel === 'ArtifactLink') {
      const decoded = decodeURIComponent(url);
      let m;
      if ((m = decoded.match(/^vstfs:\/\/\/Git\/Commit\/[^/]+\/[^/]+\/([0-9a-f]{7,40})$/i))) out.push({ kind: 'commit', sha: m[1].toLowerCase() });
      else if ((m = decoded.match(/^vstfs:\/\/\/Git\/PullRequestId\/[^/]+\/[^/]+\/(\d+)$/i))) out.push({ kind: 'pullRequest', prId: parseInt(m[1], 10) });
      else if ((m = decoded.match(/^vstfs:\/\/\/Git\/Ref\/[^/]+\/[^/]+\/GB(.+)$/i))) out.push({ kind: 'branch', name: m[1] });
      else out.push({ kind: 'artifact', name: (r.attributes && r.attributes.name) || 'artifact' });
    } else if (rel === 'Hyperlink') {
      out.push({ kind: 'hyperlink', url });
    } else if (targetId) {
      out.push({ kind: 'other', rel, targetId });
    }
  }
  return out;
}

/** Display name only — e-mail addresses are deliberately dropped. */
function identityName(v) {
  if (!v) return null;
  if (typeof v === 'string') return v.replace(/\s*<[^>]*>\s*$/, '');
  return v.displayName || null;
}

function normalizeWorkItem(raw, fieldMap, webBase) {
  const f = raw.fields || {};
  const pick = (k) => (fieldMap[k] && f[fieldMap[k]] !== undefined ? f[fieldMap[k]] : null);
  const relations = normalizeRelations(raw.relations);
  const parent = relations.find((r) => r.kind === 'parent');
  const blockedField = pick('blocked');
  const points = [pick('storyPoints'), pick('effort'), pick('size')].find((x) => typeof x === 'number');
  return {
    id: raw.id,
    rev: raw.rev,
    type: f['System.WorkItemType'] || null,
    title: f['System.Title'] || '',
    state: f['System.State'] || null,
    reason: f['System.Reason'] || null,
    assignedTo: identityName(f['System.AssignedTo']),
    iterationPath: f['System.IterationPath'] || null,
    areaPath: f['System.AreaPath'] || null,
    tags: f['System.Tags'] ? String(f['System.Tags']).split(';').map((t) => t.trim()).filter(Boolean) : [],
    description: f['System.Description'] || pick('reproSteps') || '',
    acceptanceCriteria: pick('acceptanceCriteria') || '',
    storyPoints: points === undefined ? null : points,
    remainingWork: pick('remainingWork'),
    originalEstimate: pick('originalEstimate'),
    priority: pick('priority'),
    backlogPriority: pick('backlogPriority') !== null ? pick('backlogPriority') : pick('stackRank'),
    blocked: blockedField === null ? null : /^(yes|true)$/i.test(String(blockedField)),
    targetDate: pick('targetDate') || pick('dueDate'),
    createdDate: f['System.CreatedDate'] || null,
    createdBy: identityName(f['System.CreatedBy']),
    changedDate: f['System.ChangedDate'] || null,
    changedBy: identityName(f['System.ChangedBy']),
    stateChangeDate: f['Microsoft.VSTS.Common.StateChangeDate'] || null,
    activatedDate: pick('activatedDate'),
    resolvedDate: pick('resolvedDate'),
    closedDate: pick('closedDate'),
    commentCount: typeof f['System.CommentCount'] === 'number' ? f['System.CommentCount'] : null,
    parentId: parent ? parent.targetId : f['System.Parent'] || null,
    relations,
    url: webBase ? `${webBase}/_workitems/edit/${raw.id}` : null,
  };
}

function normalizeIteration(it) {
  const a = it.attributes || {};
  return { id: it.id, name: it.name, path: it.path, startDate: a.startDate || null, finishDate: a.finishDate || null, timeFrame: a.timeFrame || null };
}

function normalizePullRequest(pr, webBase, repo) {
  return {
    id: pr.pullRequestId,
    title: pr.title || '',
    description: pr.description || '',
    status: pr.status || null,
    isDraft: Boolean(pr.isDraft),
    sourceBranch: shortRef(pr.sourceRefName),
    targetBranch: shortRef(pr.targetRefName),
    createdBy: identityName(pr.createdBy),
    creationDate: pr.creationDate || null,
    closedDate: pr.closedDate || null,
    mergeStatus: pr.mergeStatus || null,
    lastMergeCommit: pr.lastMergeCommit && pr.lastMergeCommit.commitId ? pr.lastMergeCommit.commitId : null,
    reviewers: (pr.reviewers || []).map((r) => ({ name: r.displayName, vote: r.vote, isRequired: Boolean(r.isRequired) })),
    workItemIds: [],
    url: webBase && repo ? `${webBase}/_git/${enc(repo)}/pullrequest/${pr.pullRequestId}` : null,
  };
}

function normalizeComment(c) {
  return { id: c.id, text: c.text || '', createdBy: identityName(c.createdBy), createdDate: c.createdDate || null };
}

function normalizeUpdates(updates) {
  const iterationChanges = [];
  const stateChanges = [];
  for (const u of updates || []) {
    const fields = u.fields || {};
    const date = (fields['System.ChangedDate'] && fields['System.ChangedDate'].newValue) || u.revisedDate || null;
    const it = fields['System.IterationPath'];
    if (it) iterationChanges.push({ date, from: it.oldValue || null, to: it.newValue || null });
    const st = fields['System.State'];
    if (st) stateChanges.push({ date, from: st.oldValue || null, to: st.newValue || null });
  }
  return { iterationChanges, stateChanges };
}

/** Azure Pipelines build -> SAGE pipeline run (references/engine-contract.md §1, pipelines). */
function normalizeBuild(b, webBase) {
  const def = b.definition || {};
  const ti = b.triggerInfo || {};
  const sourceBranch = b.sourceBranch || null;
  let prId = parseInt(ti['pr.number'], 10);
  if (!Number.isInteger(prId)) {
    const m = String(sourceBranch || '').match(/^refs\/pull\/(\d+)\/merge$/);
    prId = m ? parseInt(m[1], 10) : null;
  }
  const start = toDate(b.startTime);
  const finish = toDate(b.finishTime);
  return {
    id: b.id,
    buildNumber: b.buildNumber || String(b.id),
    definitionId: def.id ?? null,
    definitionName: def.name || null,
    status: b.status || null,
    result: b.result || null,
    reason: b.reason || null,
    sourceBranch,
    branch: sourceBranch ? shortRef(sourceBranch) : null,
    sourceVersion: b.sourceVersion || null,
    prId,
    requestedFor: identityName(b.requestedFor),
    queueTime: b.queueTime || null,
    startTime: b.startTime || null,
    finishTime: b.finishTime || null,
    durationMinutes: start && finish && finish >= start ? round((finish - start) / 60000, 1) : null,
    url: webBase && b.id ? `${webBase}/_build/results?buildId=${b.id}` : null,
    workItemIds: [],
    failedSteps: [],
  };
}

/** Failed timeline records only, with the first 3 error messages (300 chars each). */
function normalizeTimeline(records) {
  return (records || []).filter((r) => r && r.result === 'failed').map((r) => {
    const errors = (r.issues || []).filter((i) => i && i.type === 'error');
    return { name: r.name || '', type: r.type || null, result: r.result, errorCount: typeof r.errorCount === 'number' ? r.errorCount : errors.length,
      issues: errors.slice(0, 3).map((i) => truncate(noEmail(i.message), 300)) };
  });
}

class AzureDevOpsAdapter {
  /**
   * @param {object} opts
   * @param {import('./transports').HttpTransport} opts.transport
   * @param {object} opts.config  merged SAGE config
   */
  constructor({ transport, config }) {
    const ado = config.azureDevOps;
    this.kind = 'azure-devops';
    this.t = transport;
    this.org = ado.organization;
    this.project = ado.project;
    this.team = ado.team;
    this.repo = ado.repository;
    this.wiki = ado.wiki && ado.wiki.name;
    this.v = ado.apiVersion || '7.1';
    this.fields = config.workItems.fields;
    this.webBase = `${this.org}/${enc(this.project)}`;
  }

  url(path, query = {}) {
    const q = new URLSearchParams({ ...query, 'api-version': query['api-version'] || this.v });
    return `${this.org}/${path}?${q.toString()}`;
  }
  p() {
    return enc(this.project);
  }
  pt() {
    if (!this.team) throw new AdoError('azureDevOps.team is required for sprint/iteration operations');
    return `${enc(this.project)}/${enc(this.team)}`;
  }
  requireRepo() {
    if (!this.repo) throw new AdoError('azureDevOps.repository is required for pull-request operations');
  }
  requireWiki() {
    if (!this.wiki) throw new AdoError('azureDevOps.wiki.name is required for wiki operations');
  }
  async get(path, query) {
    return (await this.t.request('GET', this.url(path, query))).json;
  }
  async patch(id, patch) {
    const r = await this.t.request('PATCH', this.url(`${this.p()}/_apis/wit/workitems/${id}`), { body: patch, contentType: 'application/json-patch+json' });
    return normalizeWorkItem(r.json, this.fields, this.webBase);
  }

  // ---------- identity ----------
  /**
   * The signed-in person. uniqueName is the account (often an e-mail): use it only to assign
   * work items, never print it.
   */
  async getMe() {
    const r = await this.get('_apis/connectionData', { 'api-version': `${this.v}-preview` });
    const u = (r && r.authenticatedUser) || {};
    const acct = u.properties && u.properties.Account && u.properties.Account.$value;
    if (!u.providerDisplayName && !acct) return null;
    return { displayName: u.providerDisplayName || null, uniqueName: acct || null };
  }
  /** IDs of work items assigned to the signed-in person (optionally only those under an iteration path). */
  async listMyItemIds(iterationPath) {
    const esc = (s) => String(s).replace(/'/g, "''");
    let wiql = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.AssignedTo] = @Me`;
    if (iterationPath) wiql += ` AND [System.IterationPath] UNDER '${esc(iterationPath)}'`;
    wiql += ' ORDER BY [System.ChangedDate] DESC';
    return this.queryIds(wiql, 200);
  }

  // ---------- discovery ----------
  async getProject() {
    const r = await this.get(`_apis/projects/${this.p()}`);
    return { id: r.id, name: r.name };
  }
  async listWorkItemTypes() {
    const r = await this.get(`${this.p()}/_apis/wit/workitemtypes`);
    return (r.value || []).map((t) => t.name);
  }
  async getWorkItemTypeStates(type) {
    const r = await this.get(`${this.p()}/_apis/wit/workitemtypes/${enc(type)}/states`);
    return (r.value || []).map((s) => ({ name: s.name, category: s.category }));
  }
  async getRepository() {
    this.requireRepo();
    const r = await this.get(`${this.p()}/_apis/git/repositories/${enc(this.repo)}`);
    return { id: r.id, name: r.name, defaultBranch: shortRef(r.defaultBranch), projectId: r.project && r.project.id };
  }

  // ---------- sprints ----------
  async listIterations(timeframe) {
    const r = await this.get(`${this.pt()}/_apis/work/teamsettings/iterations`, timeframe ? { $timeframe: timeframe } : {});
    return (r.value || []).map(normalizeIteration);
  }
  async getCurrentIteration() {
    return (await this.listIterations('current'))[0] || null;
  }
  async getIterationWorkItemIds(iterationId) {
    const r = await this.get(`${this.pt()}/_apis/work/teamsettings/iterations/${enc(iterationId)}/workitems`);
    const ids = new Set();
    for (const rel of r.workItemRelations || []) if (rel.target && rel.target.id) ids.add(rel.target.id);
    return [...ids];
  }
  async getCapacities(iterationId) {
    const r = await this.get(`${this.pt()}/_apis/work/teamsettings/iterations/${enc(iterationId)}/capacities`);
    const members = r.teamMembers || r.value || [];
    return members.map((m) => ({
      member: identityName(m.teamMember),
      capacityPerDay: (m.activities || []).reduce((s, a) => s + (a.capacityPerDay || 0), 0),
      daysOff: (m.daysOff || []).map((d) => ({ start: d.start, end: d.end })),
    }));
  }

  // ---------- work items ----------
  async queryIds(wiql, top = 500) {
    const r = await this.t.request('POST', this.url(`${this.p()}/_apis/wit/wiql`, { $top: String(top) }), { body: { query: wiql } });
    return ((r.json && r.json.workItems) || []).map((w) => w.id);
  }
  async getWorkItems(ids) {
    const out = [];
    const unique = [...new Set(ids)].filter((x) => Number.isInteger(x));
    for (let i = 0; i < unique.length; i += 200) {
      const r = await this.t.request('POST', this.url(`${this.p()}/_apis/wit/workitemsbatch`), {
        body: { ids: unique.slice(i, i + 200), $expand: 'Relations', errorPolicy: 'Omit' },
      });
      for (const raw of (r.json && r.json.value) || []) if (raw) out.push(normalizeWorkItem(raw, this.fields, this.webBase));
    }
    return out;
  }
  async getWorkItem(id) {
    const r = await this.get(`${this.p()}/_apis/wit/workitems/${id}`, { $expand: 'relations' });
    return normalizeWorkItem(r, this.fields, this.webBase);
  }
  async getComments(id, top = 50) {
    const r = await this.get(`${this.p()}/_apis/wit/workItems/${id}/comments`, { $top: String(top), order: 'desc', 'api-version': '7.1-preview.4' });
    return (r.comments || []).map(normalizeComment);
  }
  async getUpdates(id) {
    const r = await this.get(`${this.p()}/_apis/wit/workItems/${id}/updates`);
    return normalizeUpdates(r.value || []);
  }

  // ---------- repos ----------
  async listPullRequests({ status = 'all', top = 100 } = {}) {
    this.requireRepo();
    const r = await this.get(`${this.p()}/_apis/git/repositories/${enc(this.repo)}/pullrequests`, { 'searchCriteria.status': status, $top: String(top) });
    return (r.value || []).map((pr) => normalizePullRequest(pr, this.webBase, this.repo));
  }
  async getPullRequestWorkItemIds(prId) {
    this.requireRepo();
    const r = await this.get(`${this.p()}/_apis/git/repositories/${enc(this.repo)}/pullRequests/${prId}/workitems`);
    return (r.value || []).map((w) => parseInt(w.id, 10)).filter(Number.isFinite);
  }

  // ---------- pipelines (Azure Pipelines builds; YAML and classic are both build definitions) ----------
  async listPipelines({ top = 100 } = {}) {
    const r = await this.get(`${this.p()}/_apis/build/definitions`, { $top: String(top) });
    return (r.value || []).map((d) => ({ id: d.id, name: d.name, path: d.path || null, queueStatus: d.queueStatus || null }));
  }
  /** Newest first. branchName is a full ref (refs/heads/main). */
  async listBuilds({ minTime, top = 200, definitionIds, branchName } = {}) {
    const q = {};
    if (minTime) q.minTime = minTime;
    q.$top = String(top);
    q.queryOrder = 'queueTimeDescending';
    if (definitionIds && definitionIds.length) q.definitions = definitionIds.join(',');
    if (branchName) q.branchName = branchName;
    const r = await this.get(`${this.p()}/_apis/build/builds`, q);
    return (r.value || []).map((b) => normalizeBuild(b, this.webBase));
  }
  async getBuild(id) {
    return normalizeBuild(await this.get(`${this.p()}/_apis/build/builds/${id}`), this.webBase);
  }
  async getBuildTimeline(id) {
    const r = await this.get(`${this.p()}/_apis/build/builds/${id}/timeline`);
    return normalizeTimeline(r && r.records);
  }
  async getBuildWorkItemIds(id) {
    const r = await this.get(`${this.p()}/_apis/build/builds/${id}/workitems`);
    return (r.value || []).map((w) => parseInt(w.id, 10)).filter(Number.isFinite);
  }

  // ---------- wiki ----------
  async listWikis() {
    const r = await this.get(`${this.p()}/_apis/wiki/wikis`);
    return (r.value || []).map((w) => ({ id: w.id, name: w.name, type: w.type }));
  }
  async listWikiPages(rootPath = '/') {
    this.requireWiki();
    const r = await this.get(`${this.p()}/_apis/wiki/wikis/${enc(this.wiki)}/pages`, { path: rootPath, recursionLevel: 'full' });
    const out = [];
    const walk = (pg) => {
      if (!pg) return;
      if (pg.path && pg.path !== '/') out.push(pg.path);
      for (const s of pg.subPages || []) walk(s);
    };
    walk(r);
    return [...new Set(out)];
  }
  async getWikiPage(pagePath) {
    this.requireWiki();
    const res = await this.t.request('GET', this.url(`${this.p()}/_apis/wiki/wikis/${enc(this.wiki)}/pages`, { path: pagePath, includeContent: 'true' }));
    return { path: pagePath, content: (res.json && res.json.content) || '', eTag: res.headers.etag || null };
  }

  // ---------- writes (called only by the executor after approval) ----------
  async addComment(id, html) {
    const r = await this.t.request('POST', this.url(`${this.p()}/_apis/wit/workItems/${id}/comments`, { 'api-version': '7.1-preview.4' }), { body: { text: html } });
    return normalizeComment(r.json || {});
  }
  /** fieldOps: [{field, value}] ; expectedRev enables optimistic concurrency (HTTP 412 on conflict). */
  async updateWorkItem(id, fieldOps, { expectedRev } = {}) {
    const patch = [];
    if (Number.isInteger(expectedRev)) patch.push({ op: 'test', path: '/rev', value: expectedRev });
    for (const o of fieldOps) patch.push({ op: 'add', path: `/fields/${o.field}`, value: o.value });
    return this.patch(id, patch);
  }
  async createWorkItem(type, fields, { parentId, relations = [] } = {}) {
    const patch = Object.entries(fields).map(([field, value]) => ({ op: 'add', path: `/fields/${field}`, value }));
    if (parentId) patch.push({ op: 'add', path: '/relations/-', value: { rel: KIND_REL.parent, url: `${this.org}/_apis/wit/workItems/${parentId}` } });
    for (const r of relations) {
      if (!KIND_REL[r.kind] || r.kind.startsWith('duplicate') || r.kind === 'parent') throw new AdoError(`unsupported relation kind ${r.kind}`);
      patch.push({ op: 'add', path: '/relations/-', value: { rel: KIND_REL[r.kind], url: `${this.org}/_apis/wit/workItems/${r.targetId}` } });
    }
    const r = await this.t.request('POST', this.url(`${this.p()}/_apis/wit/workitems/$${enc(type)}`), { body: patch, contentType: 'application/json-patch+json' });
    return normalizeWorkItem(r.json, this.fields, this.webBase);
  }
  async addRelation(id, kind, targetId) {
    if (!KIND_REL[kind] || kind.startsWith('duplicate')) throw new AdoError(`unsupported relation kind ${kind}`);
    return this.patch(id, [{ op: 'add', path: '/relations/-', value: { rel: KIND_REL[kind], url: `${this.org}/_apis/wit/workItems/${targetId}` } }]);
  }
  /**
   * Make parentId the parent of id. A work item has one parent, so the old parent link (if any) is removed in
   * the same patch. The patch tests the revision it read, so a change in between fails (HTTP 412).
   */
  async setParent(id, parentId, expectedFrom) {
    const raw = await this.get(`${this.p()}/_apis/wit/workitems/${id}`, { $expand: 'relations' });
    // Check the planned old parent against this read: the rev test below guards this read, not an earlier one.
    const now = normalizeWorkItem(raw, this.fields, this.webBase).parentId ?? null;
    if (expectedFrom !== undefined && now !== (expectedFrom ?? null)) {
      throw new AdoError(`parent of #${id} changed since the plan (now ${now ? `#${now}` : 'none'}, planned ${expectedFrom ? `#${expectedFrom}` : 'none'})`);
    }
    const old = (raw.relations || []).findIndex((r) => r.rel === KIND_REL.parent);
    const patch = [{ op: 'test', path: '/rev', value: raw.rev }];
    if (old >= 0) patch.push({ op: 'remove', path: `/relations/${old}` });
    patch.push({ op: 'add', path: '/relations/-', value: { rel: KIND_REL.parent, url: `${this.org}/_apis/wit/workItems/${parentId}` } });
    return this.patch(id, patch);
  }
  async addPullRequestLink(id, { projectId, repositoryId, prId }) {
    if (!projectId || !repositoryId) throw new AdoError('projectId and repositoryId are required to link a pull request');
    const url = `vstfs:///Git/PullRequestId/${projectId}%2F${repositoryId}%2F${prId}`;
    return this.patch(id, [{ op: 'add', path: '/relations/-', value: { rel: 'ArtifactLink', url, attributes: { name: 'Pull Request' } } }]);
  }
  /** Queue a new run of a pipeline (never cancels, deletes or edits one). */
  async queueBuild({ definitionId, sourceBranch, sourceVersion } = {}) {
    const body = { definition: { id: definitionId }, sourceBranch };
    if (sourceVersion) body.sourceVersion = sourceVersion;
    const r = await this.t.request('POST', this.url(`${this.p()}/_apis/build/builds`), { body });
    return normalizeBuild(r.json || {}, this.webBase);
  }
  async updateWikiPage(pagePath, content, eTag) {
    this.requireWiki();
    const headers = eTag ? { 'If-Match': eTag } : {};
    const res = await this.t.request('PUT', this.url(`${this.p()}/_apis/wiki/wikis/${enc(this.wiki)}/pages`, { path: pagePath }), { body: { content }, headers });
    return { path: pagePath, content: (res.json && res.json.content) || content, eTag: res.headers.etag || null };
  }
}

module.exports = {
  AzureDevOpsAdapter,
  normalizeWorkItem,
  normalizeRelations,
  normalizePullRequest,
  normalizeIteration,
  normalizeUpdates,
  normalizeComment,
  normalizeBuild,
  normalizeTimeline,
};
