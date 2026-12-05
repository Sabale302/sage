'use strict';
/**
 * In-memory mock adapter. Implements the same write/read interface the executor uses,
 * backed by a snapshot. Used for tests, demos, and dry rehearsals. It NEVER talks to a network.
 * Behaviour mirrors Azure DevOps where it matters for safety:
 *   - optimistic concurrency (expectedRev mismatch -> 412)
 *   - invalid state names for a type are rejected (400) when process states are known
 */
const { AdoError } = require('./transports');

const clone = (x) => JSON.parse(JSON.stringify(x));
/** Every write adds a work item revision, as in Azure DevOps. */
const bumpRev = (wi) => {
  wi.rev = (wi.rev || 1) + 1;
  wi.changedDate = new Date().toISOString();
};

class MockAdapter {
  constructor(snapshot, { failOn = [] } = {}) {
    this.kind = 'mock';
    this.snapshot = clone(snapshot || {});
    this.snapshot.workItems = this.snapshot.workItems || [];
    this.snapshot.comments = this.snapshot.comments || {};
    this.snapshot.wiki = this.snapshot.wiki || { available: false, pages: [] };
    this.snapshot.pipelines = this.snapshot.pipelines || { available: false, definitions: [], runs: [] };
    this.snapshot.pipelines.definitions = this.snapshot.pipelines.definitions || [];
    this.snapshot.pipelines.runs = this.snapshot.pipelines.runs || [];
    this.writes = [];
    this.failOn = new Set(failOn); // e.g. ['addComment:101'] or ['addComment']
    this.nextId = Math.max(1000, ...this.snapshot.workItems.map((w) => w.id)) + 1;
    this.nextCommentId = 1;
  }

  _maybeFail(op, id) {
    if (this.failOn.has(`${op}:${id}`) || this.failOn.has(op)) throw new AdoError(`mock failure injected for ${op} ${id}`, { status: 500 });
  }
  _wi(id) {
    const wi = this.snapshot.workItems.find((w) => w.id === id);
    if (!wi) throw new AdoError(`work item ${id} does not exist`, { status: 404 });
    return wi;
  }

  /** snapshot.meta.currentUser: "Display Name" or {displayName, uniqueName}; null when unknown. */
  async getMe() {
    const u = (this.snapshot.meta || {}).currentUser;
    if (!u) return null;
    return typeof u === 'string' ? { displayName: u, uniqueName: null } : clone(u);
  }
  /** opts.asName stands in for "me" (CLI --as); the live adapter always uses the signed-in person. */
  async listMyItemIds(iterationPath, opts = {}) {
    const name = opts.asName || ((await this.getMe()) || {}).displayName;
    if (!name) return [];
    const strip = (s) => String(s || '').replace(/\s*<[^>]*>\s*$/, '').trim();
    return this.snapshot.workItems
      .filter((w) => strip(w.assignedTo) === name)
      .filter((w) => !iterationPath || w.iterationPath === iterationPath || String(w.iterationPath || '').startsWith(`${iterationPath}\\`))
      .map((w) => w.id);
  }
  async getCurrentIteration() {
    return this.snapshot.sprint ? clone(this.snapshot.sprint) : null;
  }
  async getWorkItemTypeStates(type) {
    return clone((this.snapshot.processStates || {})[type] || []);
  }

  async getWorkItem(id) {
    return clone(this._wi(id));
  }
  /** WIQL is not interpreted: every work item id is returned (callers filter). */
  async queryIds(wiql, top = 500) {
    return this.snapshot.workItems.slice(0, top).map((w) => w.id);
  }
  async getWorkItems(ids) {
    return this.snapshot.workItems.filter((w) => ids.includes(w.id)).map(clone);
  }
  /** Pull requests from snapshot.pullRequests; status 'all' returns every one. */
  async listPullRequests({ status = 'all', top = 100 } = {}) {
    const prs = this.snapshot.pullRequests || [];
    return prs.filter((p) => status === 'all' || p.status === status).slice(0, top).map(clone);
  }
  async getPullRequestWorkItemIds(prId) {
    const pr = (this.snapshot.pullRequests || []).find((p) => p.id === prId);
    return pr ? [...(pr.workItemIds || [])] : [];
  }

  async getComments(id) {
    this._wi(id);
    return clone(this.snapshot.comments[id] || []).sort((a, b) => String(b.createdDate).localeCompare(String(a.createdDate)));
  }

  async addComment(id, html) {
    this._maybeFail('addComment', id);
    const wi = this._wi(id);
    const c = { id: this.nextCommentId++, text: html, createdBy: 'SAGE (mock)', createdDate: new Date().toISOString() };
    (this.snapshot.comments[id] = this.snapshot.comments[id] || []).push(c);
    bumpRev(wi); // Azure DevOps adds a revision for a comment, so a later expectedRev check sees it.
    this.writes.push({ op: 'addComment', id, text: html });
    return clone(c);
  }

  async updateWorkItem(id, fieldOps, { expectedRev } = {}) {
    this._maybeFail('updateWorkItem', id);
    const wi = this._wi(id);
    if (Number.isInteger(expectedRev) && Number.isInteger(wi.rev) && wi.rev !== expectedRev) {
      throw new AdoError(`work item ${id} changed since it was read (rev ${wi.rev} != ${expectedRev})`, { status: 412 });
    }
    for (const { field, value } of fieldOps) {
      if (field === 'System.State') {
        const proc = (this.snapshot.processStates || {})[wi.type];
        if (proc && proc.length && !proc.some((s) => s.name === value)) {
          throw new AdoError(`"${value}" is not a valid state for ${wi.type}`, { status: 400 });
        }
        wi.state = value;
      } else if (field === 'System.Title') wi.title = value;
      else if (field === 'System.AssignedTo') wi.assignedTo = value;
      else if (field === 'System.IterationPath') wi.iterationPath = value;
      else if (field === 'System.Tags') wi.tags = String(value).split(';').map((t) => t.trim()).filter(Boolean);
      else if (field === 'System.Description') wi.description = value;
      else {
        wi.extraFields = wi.extraFields || {};
        wi.extraFields[field] = value;
      }
    }
    bumpRev(wi);
    this.writes.push({ op: 'updateWorkItem', id, fieldOps: clone(fieldOps) });
    return clone(wi);
  }

  async createWorkItem(type, fields, { parentId, relations = [] } = {}) {
    this._maybeFail('createWorkItem', type);
    const proc = (this.snapshot.processStates || {})[type];
    const wi = {
      id: this.nextId++,
      rev: 1,
      type,
      title: fields['System.Title'] || '',
      state: (proc && proc[0] && proc[0].name) || 'New',
      assignedTo: fields['System.AssignedTo'] || null,
      iterationPath: fields['System.IterationPath'] || null,
      description: fields['System.Description'] || '',
      tags: fields['System.Tags'] ? String(fields['System.Tags']).split(';').map((t) => t.trim()) : [],
      createdDate: new Date().toISOString(),
      changedDate: new Date().toISOString(),
      parentId: parentId || null,
      relations: [...(parentId ? [{ kind: 'parent', targetId: parentId }] : []), ...relations.map((r) => ({ kind: r.kind, targetId: r.targetId }))],
    };
    for (const r of relations) this._wi(r.targetId);
    this.snapshot.workItems.push(wi);
    this.writes.push({ op: 'createWorkItem', type, fields: clone(fields), parentId: parentId || null, relations: clone(relations), newId: wi.id });
    return clone(wi);
  }

  async addRelation(id, kind, targetId) {
    this._maybeFail('addRelation', id);
    const wi = this._wi(id);
    const target = this._wi(targetId);
    wi.relations = wi.relations || [];
    if (!wi.relations.some((r) => r.kind === kind && r.targetId === targetId)) {
      wi.relations.push({ kind, targetId });
      // Azure DevOps adds a revision on both sides: the target gets the reverse link.
      bumpRev(wi);
      bumpRev(target);
    }
    if (kind === 'parent') wi.parentId = targetId;
    this.writes.push({ op: 'addRelation', id, kind, targetId });
    return clone(wi);
  }

  async setParent(id, parentId, expectedFrom) {
    this._maybeFail('setParent', id);
    const wi = this._wi(id);
    this._wi(parentId);
    if (expectedFrom !== undefined && (wi.parentId ?? null) !== (expectedFrom ?? null)) {
      throw new Error(`parent of #${id} changed since the plan (now ${wi.parentId ? `#${wi.parentId}` : 'none'}, planned ${expectedFrom ? `#${expectedFrom}` : 'none'})`);
    }
    wi.relations = (wi.relations || []).filter((r) => r.kind !== 'parent');
    wi.relations.push({ kind: 'parent', targetId: parentId });
    wi.parentId = parentId;
    bumpRev(wi);
    this.writes.push({ op: 'setParent', id, parentId });
    return clone(wi);
  }

  async addPullRequestLink(id, { prId }) {
    this._maybeFail('addPullRequestLink', id);
    const wi = this._wi(id);
    wi.relations = wi.relations || [];
    if (!wi.relations.some((r) => r.kind === 'pullRequest' && r.prId === prId)) wi.relations.push({ kind: 'pullRequest', prId });
    this.writes.push({ op: 'addPullRequestLink', id, prId });
    return clone(wi);
  }

  // ---------- pipelines (snapshot.pipelines) ----------
  _run(id) {
    const run = this.snapshot.pipelines.runs.find((r) => r.id === id);
    if (!run) throw new AdoError(`build ${id} does not exist`, { status: 404 });
    return run;
  }
  async listPipelines({ top = 100 } = {}) {
    return this.snapshot.pipelines.definitions.slice(0, top).map(clone);
  }
  /** Newest first (queue time), like queryOrder=queueTimeDescending. */
  async listBuilds({ minTime, top = 200, definitionIds, branchName } = {}) {
    const min = minTime ? new Date(minTime).getTime() : null;
    return this.snapshot.pipelines.runs
      .filter((r) => !definitionIds || !definitionIds.length || definitionIds.includes(r.definitionId))
      .filter((r) => !branchName || r.sourceBranch === branchName)
      .filter((r) => min === null || new Date(r.queueTime || 0).getTime() >= min)
      .sort((a, b) => String(b.queueTime || '').localeCompare(String(a.queueTime || '')) || b.id - a.id)
      .slice(0, top)
      .map(clone);
  }
  async getBuild(id) {
    return clone(this._run(id));
  }
  async getBuildTimeline(id) {
    return clone(this._run(id).failedSteps || []);
  }
  async getBuildWorkItemIds(id) {
    return [...(this._run(id).workItemIds || [])];
  }
  async queueBuild({ definitionId, sourceBranch, sourceVersion } = {}) {
    this._maybeFail('queueBuild', definitionId);
    const pl = this.snapshot.pipelines;
    const def = pl.definitions.find((d) => d.id === definitionId) || pl.runs.find((r) => r.definitionId === definitionId);
    if (!def) throw new AdoError(`pipeline definition ${definitionId} does not exist`, { status: 404 });
    const id = Math.max(0, ...pl.runs.map((r) => r.id)) + 1;
    const run = { id, buildNumber: `mock-${id}`, definitionId, definitionName: def.name || def.definitionName || null, status: 'notStarted', result: null,
      reason: 'manual', sourceBranch, branch: String(sourceBranch || '').replace(/^refs\/heads\//, ''), sourceVersion: sourceVersion || null, prId: null,
      requestedFor: 'SAGE (mock)', queueTime: new Date().toISOString(), startTime: null, finishTime: null, durationMinutes: null, url: null, workItemIds: [], failedSteps: [] };
    pl.runs.push(run);
    this.writes.push({ op: 'queueBuild', definitionId, sourceBranch, sourceVersion: sourceVersion || null, newId: id });
    return clone(run);
  }

  _etag(pg) {
    return pg.eTag || `"mock-${(pg.content || '').length}"`;
  }

  async getWikiPage(pagePath) {
    const pg = (this.snapshot.wiki.pages || []).find((p) => p.path === pagePath);
    if (!pg) throw new AdoError(`wiki page ${pagePath} not found`, { status: 404 });
    return { path: pg.path, content: pg.content, eTag: this._etag(pg) };
  }

  async updateWikiPage(pagePath, content, eTag) {
    this._maybeFail('updateWikiPage', pagePath);
    const pages = this.snapshot.wiki.pages || (this.snapshot.wiki.pages = []);
    const pg = pages.find((p) => p.path === pagePath);
    if (pg) {
      if (eTag && eTag !== this._etag(pg)) throw new AdoError(`wiki page ${pagePath} changed since it was read`, { status: 412 });
      pg.content = content;
      pg.eTag = `"mock-${content.length}-${this.writes.length + 1}"`;
    } else {
      pages.push({ path: pagePath, content });
    }
    this.writes.push({ op: 'updateWikiPage', path: pagePath, length: content.length });
    return this.getWikiPage(pagePath);
  }
}

module.exports = { MockAdapter };
