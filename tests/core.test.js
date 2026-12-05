'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const yaml = require('../scripts/lib/yaml');
const ids = require('../scripts/lib/ids');
const states = require('../scripts/lib/states');
const { loadConfig, validate, DEFAULT_CONFIG, DEFAULT_POLICIES } = require('../scripts/lib/config');
const { deepMerge } = require('../scripts/lib/util');
const H = require('./mocks/helpers');

test('yaml: nested maps, lists of maps, flow lists, block scalars, comments', () => {
  const doc = yaml.parse([
    '# top comment',
    'a:',
    '  b: 1          # trailing comment',
    '  c: "x # not a comment"',
    '  d: [one, "two", 3]',
    'list:',
    '  - name: first',
    '    value: true',
    '  - name: second',
    '    value: null',
    'scalars:',
    '  - plain',
    '  - ~',
    'literal: |',
    '  line 1',
    '  line 2',
    'folded: >',
    '  a',
    '  b',
    'empty: {}',
  ].join('\n'));
  assert.equal(doc.a.b, 1);
  assert.equal(doc.a.c, 'x # not a comment');
  assert.deepEqual(doc.a.d, ['one', 'two', 3]);
  assert.deepEqual(doc.list, [{ name: 'first', value: true }, { name: 'second', value: null }]);
  assert.deepEqual(doc.scalars, ['plain', null]);
  assert.equal(doc.literal, 'line 1\nline 2\n');
  assert.match(doc.folded, /^a b\n?$/);
  assert.deepEqual(doc.empty, {});
});

test('yaml: errors carry line numbers', () => {
  assert.throws(() => yaml.parse('a: [1, 2'), /line 1: unterminated flow sequence/);
  assert.throws(() => yaml.parse('a: 1\na: 2'), /duplicate key/);
  assert.throws(() => yaml.parse('a:\n\tb: 1'), /tabs/);
  assert.throws(() => yaml.parse('a: "open'), yaml.YamlError);
});

test('ids: commit, branch and text extraction', () => {
  assert.deepEqual(ids.idsFromCommit({ subject: 'AB#101 add reset', body: 'Fixes #102, refs 103' }, {}).sort(), [101, 102, 103]);
  assert.deepEqual(ids.idsFromCommit({ subject: 'bump lib to 2.3.4', body: '' }, {}), []);
  assert.deepEqual(ids.idsFromBranch('feature/1234-login', {}), [1234]);
  assert.deepEqual(ids.idsFromBranch('users/dev/bug-77_crash', {}), [77]);
  assert.deepEqual(ids.idsFromBranch('refs/heads/wi-55-x', {}), [55]);
  assert.deepEqual(ids.idsFromBranch('release/1.4', {}), []);
  assert.deepEqual(ids.idsFromBranch('v2.10.1', {}), []);
  assert.deepEqual(ids.idsFromBranch('hotfix/v1.2.3', {}), []);
  assert.deepEqual(ids.idsFromText('Avatar upload AB#102', {}), [102]);
  const cfg = { git: { workItemPatterns: { commit: ['TICKET-(\\d+)'], branch: [] } } };
  assert.deepEqual(ids.idsFromCommit({ subject: 'TICKET-9 #10' }, cfg), [9]);
});

test('states: categories resolve config > process > defaults; targetState never invents', () => {
  const snap = H.snapshot();
  const cfg = H.ctx().config;
  assert.equal(states.categoryOf('Committed', 'Product Backlog Item', snap, cfg), 'InProgress');
  assert.equal(states.categoryInfo('Active', 'Unknown Type', snap, cfg).source, 'default');
  assert.deepEqual(states.targetState('workCompleted', 'Product Backlog Item', snap, cfg), { state: 'Done', source: 'process' });
  assert.deepEqual(states.targetState('workStarted', 'Task', snap, cfg), { state: 'In Progress', source: 'process' });
  const none = states.targetState('workCompleted', 'User Story', snap, cfg);
  assert.equal(none.state, null);
  assert.match(none.reason, /not discovered/);
  const badCfg = deepMerge(cfg, { workItems: { transitions: { workCompleted: 'Closed' } } });
  assert.equal(states.targetState('workCompleted', 'Product Backlog Item', snap, badCfg).state, null);
  const goodCfg = deepMerge(cfg, { workItems: { transitions: { byType: { Bug: { workCompleted: 'Done' } } } } });
  assert.deepEqual(states.targetState('workCompleted', 'Bug', snap, goodCfg), { state: 'Done', source: 'config' });
  // Agile-like process with Resolved: preferResolved picks Resolved.
  const agile = { processStates: { 'User Story': [{ name: 'New', category: 'Proposed' }, { name: 'Active', category: 'InProgress' }, { name: 'Resolved', category: 'Resolved' }, { name: 'Closed', category: 'Completed' }] } };
  assert.equal(states.targetState('workCompleted', 'User Story', agile, DEFAULT_CONFIG).state, 'Resolved');
  assert.equal(states.verifiedStates('Product Backlog Item', 'Completed', snap, cfg)[0], 'Done');
});

test('states: completionTarget honours qaSignOff (QA signs off / no QA / not set)', () => {
  const snap = H.snapshot();
  const cfg = H.ctx().config;
  const withTr = (tr) => deepMerge(cfg, { workItems: { transitions: tr } });
  // Not set: unchanged behaviour (workCompleted).
  assert.deepEqual(states.completionTarget('Product Backlog Item', snap, cfg), { state: 'Done', source: 'process' });
  // QA signs off and no hand-off state configured: never propose Done.
  const qa = states.completionTarget('Product Backlog Item', snap, withTr({ qaSignOff: true }));
  assert.equal(qa.state, null);
  assert.equal(qa.waitingForQa, true);
  assert.match(qa.reason, /QA moves/);
  // QA signs off with a hand-off state: stop there.
  const handOff = withTr({ qaSignOff: true, byType: { 'Product Backlog Item': { workCompleted: 'Committed' } } });
  assert.deepEqual(states.completionTarget('Product Backlog Item', snap, handOff), { state: 'Committed', source: 'config' });
  // No QA: the dev goes to the final state, even on a process with Resolved.
  const agile = { processStates: { 'User Story': [{ name: 'New', category: 'Proposed' }, { name: 'Active', category: 'InProgress' }, { name: 'Resolved', category: 'Resolved' }, { name: 'Closed', category: 'Completed' }] } };
  const noQa = deepMerge(DEFAULT_CONFIG, { workItems: { transitions: { qaSignOff: false } } });
  assert.deepEqual(states.completionTarget('User Story', agile, noQa), { state: 'Closed', source: 'process' });
  assert.equal(states.targetState('workDone', 'User Story', agile, deepMerge(noQa, { workItems: { transitions: { workDone: 'Finished' } } })).state, null, 'workDone must exist in the process');
});

test('config: fixture loads, placeholders and invalid values are reported', () => {
  const loaded = loadConfig({ configPath: H.CONFIG });
  assert.equal(loaded.config.azureDevOps.project, 'Example');
  assert.equal(loaded.validation.errors.length, 0);
  assert.equal(loaded.validation.liveReady, true);
  assert.equal(path.basename(loaded.policiesPath), 'policies.yaml');
  const cfg = deepMerge(DEFAULT_CONFIG, { azureDevOps: { organization: 'https://dev.azure.com/<org>', project: 'P' } });
  const v = validate(cfg, DEFAULT_POLICIES);
  assert.ok(v.warnings.some((w) => /placeholder/.test(w)));
  assert.equal(v.liveReady, false);
  const bad = validate(deepMerge(DEFAULT_CONFIG, { auth: { method: 'magic' }, git: { workItemPatterns: { commit: ['NOCAPTURE'] } } }), deepMerge(DEFAULT_POLICIES, { mode: 'yolo' }));
  assert.ok(bad.errors.some((e) => /auth.method/.test(e)));
  assert.ok(bad.errors.some((e) => /policies.mode/.test(e)));
  assert.ok(bad.errors.some((e) => /capture group/.test(e)));
  const badQa = validate(deepMerge(DEFAULT_CONFIG, { workItems: { transitions: { qaSignOff: 'yes' } } }), DEFAULT_POLICIES);
  assert.ok(badQa.errors.some((e) => /qaSignOff/.test(e)));
  const badRule = validate(deepMerge(DEFAULT_CONFIG, { workItems: { parentRule: 'block' } }), DEFAULT_POLICIES);
  assert.ok(badRule.errors.some((e) => /workItems.parentRule must be one of warn, refuse/.test(e)));
  assert.equal(validate(deepMerge(DEFAULT_CONFIG, { workItems: { parentRule: 'refuse' } }), DEFAULT_POLICIES).errors.some((e) => /parentRule/.test(e)), false);
  // An empty key (`parentRule:` in YAML is null) means the default, not an error.
  assert.equal(validate(deepMerge(DEFAULT_CONFIG, { workItems: { parentRule: null } }), DEFAULT_POLICIES).errors.some((e) => /parentRule/.test(e)), false);
  assert.throws(() => loadConfig({ configPath: path.join(H.FIXTURES, 'missing.yaml') }), /not found/);
});

test('fixture contains no e-mail addresses', () => {
  const text = fs.readFileSync(H.SNAPSHOT, 'utf8');
  assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.[\w.]+/);
});
