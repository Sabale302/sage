'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AzureDevOpsAdapter, normalizeRelations } = require('../scripts/lib/adapters/azure-devops');
const { createTransport, HttpTransport } = require('../scripts/lib/adapters/transports');
const { createAdapter } = require('../scripts/lib/adapters');
const { collectSnapshot } = require('../scripts/lib/collect/snapshot');
const { createFakeFetch } = require('./mocks/fake-fetch');
const H = require('./mocks/helpers');
const { deepMerge } = require('../scripts/lib/util');

const ORG = 'https://dev.azure.com/example-org';
const cfg = () => deepMerge(H.ctx().config, { git: { repoPath: H.tmpDir('sage-nogit-') } });
const adapterWith = (routes) => {
  const fetch = createFakeFetch(routes);
  const transport = new HttpTransport({ kind: 'pat', authHeader: 'Basic dGVzdA==', fetchImpl: fetch });
  return { adapter: new AzureDevOpsAdapter({ transport, config: cfg() }), fetch };
};
const rawWi = (id, state = 'Committed', rev = 3) => ({ id, rev, fields: { 'System.WorkItemType': 'Product Backlog Item', 'System.Title': `Item ${id}`, 'System.State': state,
  'System.AssignedTo': { displayName: 'Dev A', uniqueName: 'hidden@example.invalid' }, 'Microsoft.VSTS.Scheduling.Effort': 3 },
  relations: [{ rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${ORG}/_apis/wit/workItems/20` }, { rel: 'ArtifactLink', url: 'vstfs:///Git/PullRequestId/p%2Fr%2F42' }] });

test('adapter: GET URLs, api-version, normalization drops e-mails', async () => {
  const { adapter, fetch } = adapterWith([{ method: 'GET', match: '/_apis/wit/workitems/101', json: rawWi(101) }]);
  const wi = await adapter.getWorkItem(101);
  assert.equal(fetch.calls[0].url, `${ORG}/Example/_apis/wit/workitems/101?%24expand=relations&api-version=7.1`);
  assert.equal(fetch.calls[0].headers.Authorization, 'Basic dGVzdA==');
  assert.equal(wi.assignedTo, 'Dev A');
  assert.equal(wi.storyPoints, 3);
  assert.equal(wi.parentId, 20);
  assert.ok(wi.relations.some((r) => r.kind === 'pullRequest' && r.prId === 42));
  assert.doesNotMatch(JSON.stringify(wi), /@example/);
  assert.equal(wi.url, `${ORG}/Example/_workitems/edit/101`);
});

test('adapter: write bodies — state patch with rev test, comment, PR link, wiki If-Match', async () => {
  const { adapter, fetch } = adapterWith([
    { method: 'PATCH', match: '/_apis/wit/workitems/101', json: rawWi(101, 'Done', 4) },
    { method: 'POST', match: '/comments', json: { id: 9, text: '<p>x</p>', createdBy: { displayName: 'SAGE' } } },
    { method: 'PUT', match: '/_apis/wiki/wikis/', json: { content: 'new' }, headers: { ETag: '"2"' } },
  ]);
  await adapter.updateWorkItem(101, [{ field: 'System.State', value: 'Done' }], { expectedRev: 3 });
  const patch = fetch.calls[0];
  assert.equal(patch.headers['Content-Type'], 'application/json-patch+json');
  assert.deepEqual(patch.json, [{ op: 'test', path: '/rev', value: 3 }, { op: 'add', path: '/fields/System.State', value: 'Done' }]);
  await adapter.addComment(101, '<p>x</p>');
  assert.match(fetch.calls[1].url, /\/_apis\/wit\/workItems\/101\/comments\?api-version=7\.1-preview\.4$/);
  assert.deepEqual(fetch.calls[1].json, { text: '<p>x</p>' });
  await adapter.addPullRequestLink(101, { projectId: 'p1', repositoryId: 'r1', prId: 42 });
  assert.equal(fetch.calls[2].json[0].value.url, 'vstfs:///Git/PullRequestId/p1%2Fr1%2F42');
  assert.equal(fetch.calls[2].json[0].value.rel, 'ArtifactLink');
  await assert.rejects(adapter.addPullRequestLink(101, { prId: 42 }), /projectId and repositoryId/);
  const page = await adapter.updateWikiPage('/Setup', 'new', '"1"');
  const put = fetch.calls.find((c) => c.method === 'PUT');
  assert.equal(put.headers['If-Match'], '"1"');
  assert.match(put.url, /wikis\/Example\.wiki\/pages\?path=%2FSetup/);
  assert.equal(page.eTag, '"2"');
});

test('adapter: HTTP errors are sanitized AdoErrors; 203 sign-in page is an auth failure', async () => {
  const { adapter } = adapterWith([{ match: '/_apis/projects/', status: 401, json: { message: 'TF400813: not authorized' } }]);
  await assert.rejects(adapter.getProject(), (e) => e.name === 'AdoError' && e.status === 401 && !/dGVzdA/.test(e.message));
  const { adapter: a2 } = adapterWith([{ match: '/_apis/projects/', status: 203, text: '<html>sign in</html>' }]);
  await assert.rejects(a2.getProject(), /authentication was not accepted/);
});

test('adapter: relations normalization', () => {
  const rel = normalizeRelations([
    { rel: 'System.LinkTypes.Dependency-Reverse', url: `${ORG}/_apis/wit/workItems/7` },
    { rel: 'ArtifactLink', url: 'vstfs:///Git/Commit/p%2Fr%2Fabcdef1234567' },
    { rel: 'ArtifactLink', url: 'vstfs:///Git/Ref/p%2Fr%2FGBfeature%2F1-x' },
  ]);
  assert.deepEqual(rel, [{ kind: 'predecessor', targetId: 7 }, { kind: 'commit', sha: 'abcdef1234567' }, { kind: 'branch', name: 'feature/1-x' }]);
});

test('transport selection: PAT from injected env, az fallback, never real network', async () => {
  const fetchImpl = createFakeFetch();
  const base = H.ctx().config;
  const pat = await createTransport(deepMerge(base, { auth: { method: 'auto', patEnvVar: 'X_PAT' } }), { env: { X_PAT: 'secret' }, fetchImpl, azToken: async () => assert.fail('az must not be called') });
  assert.equal(pat.method, 'pat');
  assert.equal(pat.transport._auth, 'Basic ' + Buffer.from(':secret').toString('base64'));
  assert.ok(!Object.keys(pat.transport).includes('_auth'), 'auth header is not enumerable');
  const az = await createTransport(deepMerge(base, { auth: { method: 'auto', patEnvVar: 'X_PAT' } }), { env: {}, fetchImpl, azToken: async () => ({ ok: true, token: 'tok' }) });
  assert.equal(az.method, 'azure-cli');
  const none = await createTransport(deepMerge(base, { auth: { method: 'pat', patEnvVar: 'X_PAT' } }), { env: {}, fetchImpl });
  assert.equal(none.transport, null);
  assert.match(none.reason, /X_PAT is not set/);
  const failAz = await createTransport(deepMerge(base, { auth: { method: 'azure-cli' } }), { env: {}, fetchImpl, azToken: async () => ({ ok: false, reason: 'run az login' }) });
  assert.equal(failAz.transport, null);
  const mock = await createAdapter(base, { liveReady: true }, { snapshot: H.snapshot() });
  assert.equal(mock.adapter.kind, 'mock');
});

test('collectSnapshot: live collection via fake API; failures become warnings', async () => {
  const states = { value: [{ name: 'New', category: 'Proposed' }, { name: 'Committed', category: 'InProgress' }, { name: 'Done', category: 'Completed' }, { name: 'Removed', category: 'Removed' }] };
  const iters = { value: [{ id: 'it-14', name: 'Sprint 14', path: 'Example\\Sprint 14', attributes: { startDate: '2026-11-10T00:00:00Z', finishDate: '2026-11-23T00:00:00Z', timeFrame: 'current' } },
    { id: 'it-13', name: 'Sprint 13', path: 'Example\\Sprint 13', attributes: { startDate: '2026-10-27T00:00:00Z', finishDate: '2026-11-09T00:00:00Z', timeFrame: 'past' } }] };
  const { adapter, fetch } = adapterWith([
    { match: '/_apis/projects/Example', json: { id: 'proj-1', name: 'Example' } },
    { match: '/_apis/git/repositories/example-app?', json: { id: 'repo-1', name: 'example-app', defaultBranch: 'refs/heads/main' } },
    { match: /teamsettings\/iterations\?.*timeframe=current/, json: { value: [iters.value[0]] } },
    { match: /teamsettings\/iterations\/it-14\/workitems/, json: { workItemRelations: [{ target: { id: 101 } }] } },
    { match: /teamsettings\/iterations\/it-13\/workitems/, json: { workItemRelations: [{ target: { id: 90 } }] } },
    { match: /teamsettings\/iterations\/it-14\/capacities/, status: 500, json: { message: 'boom' } },
    { match: /teamsettings\/iterations\?/, json: iters },
    { match: '/_apis/wit/workitemtypes?', json: { value: [{ name: 'Product Backlog Item' }] } },
    { match: /workitemtypes\/.+\/states/, json: states },
    { match: '/_apis/wit/wiql', json: { workItems: [{ id: 101 }] } },
    (req) => (req.url.includes('workitemsbatch') ? { json: { value: req.json.ids.map((id) => rawWi(id, id === 90 ? 'Done' : 'Committed')) } } : null),
    { match: /pullrequests\?/, json: { value: [{ pullRequestId: 42, title: 'PR AB#101', status: 'active', sourceRefName: 'refs/heads/feature/101-x', targetRefName: 'refs/heads/main', creationDate: '2026-11-19T00:00:00Z', createdBy: { displayName: 'Dev A' } }] } },
    { match: /pullRequests\/42\/workitems/, json: { value: [{ id: '101' }] } },
    { match: /wikis\/Example\.wiki\/pages\?path=%2F&recursionLevel/, status: 404, json: { message: 'wiki not found' } },
  ]);
  const snap = await collectSnapshot({ config: cfg(), policies: H.ctx().policies, adapter, method: 'pat', now: H.NOW, opts: { history: 1 } });
  assert.equal(snap.meta.source, 'pat');
  assert.equal(snap.meta.projectId, 'proj-1');
  assert.equal(snap.meta.repositoryId, 'repo-1');
  assert.equal(snap.sprint.name, 'Sprint 14');
  assert.ok(snap.workItems.find((w) => w.id === 101).inSprint);
  assert.deepEqual(snap.pullRequests[0].workItemIds, [101]);
  assert.equal(snap.processStates['Product Backlog Item'].length, 4);
  assert.equal(snap.capacity, null);
  assert.ok(snap.meta.warnings.some((w) => /^capacity:/.test(w)));
  assert.ok(snap.meta.warnings.some((w) => /^wiki page list:/.test(w)));
  assert.ok(snap.meta.warnings.some((w) => /^git:/.test(w)));
  assert.equal(snap.history.sprints.length, 1);
  assert.equal(snap.history.sprints[0].completedCount, 1);
  const wiql = fetch.calls.find((c) => c.url.includes('/wiql'));
  assert.match(wiql.json.query, /NOT IN \('Done', 'Removed'\)/);
  assert.ok(fetch.calls.every((c) => c.method !== 'PATCH' && c.method !== 'PUT'), 'collection is read-only');
});

test('collectSnapshot: no adapter -> git-only with warning', async () => {
  const snap = await collectSnapshot({ config: cfg(), adapter: null, now: H.NOW });
  assert.equal(snap.meta.source, 'git-only');
  assert.deepEqual(snap.workItems, []);
  assert.ok(snap.meta.warnings.some((w) => /git-only/.test(w)));
});
