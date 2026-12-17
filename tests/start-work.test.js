'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const H = require('./mocks/helpers');
const C = require('../scripts/lib/conventional');
const { inspectBranch, createWorkBranch } = require('../scripts/lib/git-branch');
const SW = require('../scripts/lib/start-work');
const { MockAdapter } = require('../scripts/lib/adapters/mock');
const { deepMerge } = require('../scripts/lib/util');

const SAGE = path.join(H.ROOT, 'scripts', 'sage.js');
function sage(args, cwd) {
  return spawnSync(process.execPath, [SAGE, ...args], { cwd: cwd || H.tmpDir('sage-start-cli-'), encoding: 'utf8', env: { ...process.env, SAGE_CONFIG: '' } });
}

let hasGit = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  hasGit = false;
}

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 'Dev A', GIT_AUTHOR_EMAIL: 'dev-a@example.invalid', GIT_COMMITTER_NAME: 'Dev A', GIT_COMMITTER_EMAIL: 'dev-a@example.invalid' };
function tempRepo() {
  const dir = H.tmpDir('sage-branch-');
  const git = (...args) => execFileSync('git', args, { cwd: dir, env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q', '-b', 'main');
  git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Demo\n');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'chore: initial commit');
  return { dir, git };
}

/** Fresh fixture + mock adapter + config/policies for one start-work run. */
function setup({ policies: extraPolicies = {}, config: extraConfig = {} } = {}) {
  const snapshot = H.snapshot();
  const adapter = new MockAdapter(snapshot);
  const base = H.ctx();
  return {
    snapshot,
    adapter,
    config: deepMerge(base.config, extraConfig),
    policies: deepMerge(base.policies, extraPolicies),
  };
}
const run = (s, args) => SW.startWork({ adapter: s.adapter, config: s.config, policies: s.policies, snapshot: s.snapshot, ...args, opts: { now: H.NOW, logDir: null, noBranch: true, ...(args.opts || {}) } });
const types = (plan) => plan.actions.map((a) => a.type);

// ---------------------------------------------------------------- conventional

test('conventional: types, slug, dev segment, branch names', () => {
  const { config } = H.ctx();
  assert.equal(C.inferType('Bug', config), 'fix');
  assert.equal(C.inferType('Task', config), 'feat');
  assert.equal(C.inferType('Product Backlog Item', config), 'feat');
  assert.equal(C.inferType('Bug', config, 'Docs'), 'docs');
  assert.throws(() => C.inferType('Task', config, 'feature'), /not a Conventional Commits type/);

  assert.equal(C.slugify('Login fails when e-mail contains "+" sign!'), 'login-fails-when-e-mail-contains-sign');
  assert.equal(C.slugify('Café résumé'), 'cafe-resume');
  assert.equal(C.slugify('   '), 'work');
  const long = C.slugify('Configure the CSV export endpoint for the account activity screen', 40);
  assert.ok(long.length <= 40 && !long.endsWith('-'), long);
  assert.equal(long, 'configure-the-csv-export-endpoint-for');

  assert.equal(C.devSegment('Alex Doe', config), 'alex');
  assert.equal(C.devSegment('', config), null);
  assert.equal(C.devSegment('Alex Doe', deepMerge(config, { startWork: { devName: 'A.Doe' } })), 'a-doe');

  assert.equal(C.branchName({ type: 'fix', id: 106, title: 'Login fails when email contains plus sign', dev: 'alex' }, config), 'alex/fix/106-login-fails-when-email-contains-plus');
  assert.throws(() => C.branchName({ type: 'feat', id: 1, title: 'x' }, config), /needs a developer name/);
  const custom = deepMerge(config, { startWork: { branchTemplate: '{type}/{id}-{slug}' } });
  assert.equal(C.branchName({ type: 'feat', id: 7, title: 'Add search' }, custom), 'feat/7-add-search');
  assert.throws(() => C.branchName({ type: 'feat', id: 7, title: 'x' }, deepMerge(config, { startWork: { branchTemplate: '{type}..{id}' } })), /not a valid git ref/);

  for (const ok of ['alex/feat/1-x', 'feat/1234-thing']) assert.ok(C.isValidBranchName(ok), ok);
  for (const bad of ['', '/x', 'x/', 'a..b', 'a b', 'a:b', 'x.lock', 'a//b', 'a@{b']) assert.ok(!C.isValidBranchName(bad), bad);
});

test('conventional: commit message suggestion and validation', () => {
  const msg = C.commitMessage({ type: 'fix', scope: 'auth', description: 'Login fails when email contains plus sign.', id: 106 });
  assert.equal(msg, 'fix(auth): login fails when email contains plus sign\n\nRefs: AB#106');
  assert.equal(C.commitMessage({ type: 'feat', description: '', id: 1, breaking: true }).split('\n')[0], 'feat!: <description>');
  assert.equal(C.commitMessage({ type: 'feat', description: 'HOTO runs without Pulse', id: 8296 }).split('\n')[0], 'feat: HOTO runs without Pulse');
  assert.equal(C.commitMessage({ type: 'feat', description: 'A user can sign in', id: 2 }).split('\n')[0], 'feat: a user can sign in');
  const v = C.validateCommitMessage(msg);
  assert.deepEqual([v.valid, v.type, v.scope, v.breaking], [true, 'fix', 'auth', false]);
  assert.equal(C.validateCommitMessage('feat(api)!: drop v1').breaking, true);
  assert.equal(C.validateCommitMessage('feat: x\n\nBREAKING CHANGE: gone').breaking, true);
  assert.equal(C.validateCommitMessage('feature: x').valid, false);
  assert.equal(C.validateCommitMessage('fixed the thing').valid, false);
});

// ---------------------------------------------------------------- git-branch

test('git-branch: inspect, create, already-on, switch, dirty tree', { skip: !hasGit && 'git not installed' }, () => {
  const { dir, git } = tempRepo();
  const b = 'alex/feat/111-configure-csv-export-endpoint';
  const pre = inspectBranch(dir, b, { defaultBranch: 'main' });
  assert.deepEqual([pre.ok, pre.exists, pre.baseRef, pre.current, pre.dirty], [true, false, 'main', 'main', false]);
  assert.equal(git('branch', '--list', b), '', 'inspect must not create the branch');

  const created = createWorkBranch(dir, b, { defaultBranch: 'main' });
  assert.equal(created.status, 'created', created.detail);
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), b);
  assert.equal(git('remote'), '', 'never adds remotes or pushes');

  assert.equal(createWorkBranch(dir, b, { defaultBranch: 'main' }).status, 'already-on');
  git('switch', '-q', 'main');
  assert.equal(createWorkBranch(dir, b, { defaultBranch: 'main' }).status, 'switched');

  git('switch', '-q', 'main');
  fs.appendFileSync(path.join(dir, 'README.md'), 'more\n');
  const dirty = inspectBranch(dir, 'alex/fix/2-other', { defaultBranch: 'main' });
  assert.equal(dirty.dirty, true);
  assert.match(dirty.warnings.join(' '), /uncommitted changes/);
  const carried = createWorkBranch(dir, 'alex/fix/2-other', { defaultBranch: 'main' });
  assert.equal(carried.status, 'created');
  assert.match(git('status', '--porcelain'), /README\.md/, 'uncommitted work is carried, never discarded');

  const notRepo = createWorkBranch(H.tmpDir('sage-norepo-'), b, {});
  assert.equal(notRepo.status, 'failed');
  assert.match(notRepo.detail, /not a git work tree/);
});

// ---------------------------------------------------------------- start plan

test('start: list mode shows only my open items in the current sprint', async () => {
  const r = await run(setup(), { opts: { as: 'Dev C' } });
  assert.equal(r.mode, 'list');
  assert.equal(r.sprint.path, 'Example\\Sprint 14');
  assert.deepEqual(r.items.map((i) => i.id).sort(), [103, 111], 'Done #112 is excluded');
  assert.match(SW.renderStart(r), /#111 Task — Configure CSV export endpoint \(To Do\)/);
  const none = await run(setup(), { opts: { as: 'Nobody Here' } });
  assert.equal(none.items.length, 0);
  assert.match(SW.renderStart(none), /Nothing open is assigned to you/);
});

test('start: list mode shows free child Tasks under my stories, not owned or closed ones', async () => {
  const s = setup();
  const wis = s.adapter.snapshot.workItems;
  wis.push({ ...wis.find((w) => w.id === 111), id: 120, title: 'Next slice nobody took', assignedTo: null, relations: [{ kind: 'parent', targetId: 103 }] });
  wis.push({ ...wis.find((w) => w.id === 111), id: 121, title: 'Closed slice', state: 'Done', assignedTo: null, relations: [{ kind: 'parent', targetId: 103 }] });
  wis.find((w) => w.id === 103).relations.push({ kind: 'child', targetId: 120 }, { kind: 'child', targetId: 121 }, { kind: 'child', targetId: 110 });
  const r = await run(s, { opts: { as: 'Dev C' } });
  assert.deepEqual(r.freeTasks, [{ id: 120, title: 'Next slice nobody took', state: 'To Do', parentId: 103 }], 'Done #121 and Dev B #110 are left out');
  assert.match(SW.renderStart(r), /## Free Tasks under your stories[\s\S]*#120 Task — Next slice nobody took \(To Do, story #103\)/);
  assert.doesNotMatch(SW.renderStart(await run(setup(), { opts: { as: 'Dev C' } })), /Free Tasks/);
});

test('start: in-progress task already mine -> no board change, no comment by default', async () => {
  const s = setup();
  const r = await run(s, { id: 110, opts: { as: 'Dev B' } });
  assert.equal(r.refused, undefined);
  assert.deepEqual(types(r.plan), []);
  assert.equal(r.branch, 'dev/feat/110-write-migration-for-avatar-storage');
  assert.equal(s.adapter.writes.length, 0);
});

test('start: startWork.comment: true opts in to the "work started" comment', async () => {
  const s = setup({ config: { startWork: { comment: true } } });
  const r = await run(s, { id: 110, opts: { as: 'Dev B' } });
  assert.deepEqual(types(r.plan), ['add_comment']);
  assert.match(r.plan.actions[0].payload.html, /Work started on branch <code>dev\/feat\/110-/);
  assert.ok(r.execution.results.every((x) => x.status === 'dry-run'));
  assert.equal(s.adapter.writes.length, 0);
  const off = await run(setup({ config: { startWork: { comment: true } } }), { id: 110, opts: { as: 'Dev B', noComment: true } });
  assert.deepEqual(types(off.plan), [], '--no-comment still wins');
});

test('start: To Do task -> In Progress (from the process, auto-approved) and executes', async () => {
  const s = setup({ config: { startWork: { devName: 'alex' } } });
  const dry = await run(s, { id: 111, opts: { as: 'Dev C' } });
  assert.deepEqual(types(dry.plan), ['update_state']);
  const st = dry.plan.actions[0];
  assert.deepEqual([st.payload.from, st.payload.to], ['To Do', 'In Progress']);
  assert.ok(dry.plan.actions.every((a) => a.approval === 'auto'), 'start-work board changes are auto-approved');
  assert.equal(dry.branch, 'alex/feat/111-configure-csv-export-endpoint');
  assert.equal(dry.commit, 'feat: configure CSV export endpoint\n\nRefs: AB#111');
  assert.match(SW.renderStart(dry), /This was a preview — nothing changed/);
  assert.equal(s.adapter.writes.length, 0);

  const done = await run(s, { id: 111, opts: { as: 'Dev C', execute: true } });
  assert.ok(done.execution.results.every((x) => x.status === 'applied'), JSON.stringify(done.execution.results));
  assert.deepEqual(s.adapter.writes.map((w) => w.op), ['updateWorkItem']);
  assert.equal((await s.adapter.getWorkItem(111)).state, 'In Progress');
});

test('start: unassigned item outside the sprint gets assigned and moved in', async () => {
  const s = setup();
  const r = await run(s, { id: 108, opts: { as: 'Dev C', execute: true } });
  assert.deepEqual(types(r.plan), ['update_state', 'update_fields']);
  const fields = r.plan.actions[1].payload.fields;
  assert.deepEqual(fields, { 'System.AssignedTo': 'Dev C', 'System.IterationPath': 'Example\\Sprint 14' });
  assert.match(r.warnings.join('\n'), /no acceptance criteria/);
  assert.match(r.warnings.join('\n'), /no estimate/);
  assert.ok(r.execution.results.every((x) => x.status === 'applied'), JSON.stringify(r.execution.results));
  const wi = await s.adapter.getWorkItem(108);
  assert.equal(wi.iterationPath, 'Example\\Sprint 14');
  assert.equal(SW.displayOf(wi.assignedTo), 'Dev C');

  const noSprint = await run(setup(), { id: 108, opts: { as: 'Dev C', noSprint: true, noComment: true } });
  assert.deepEqual(noSprint.plan.actions.find((a) => a.type === 'update_fields').payload.fields, { 'System.AssignedTo': 'Dev C' });
  assert.ok(!types(noSprint.plan).includes('add_comment'));
});

/** Make Task 111 a child of PBI 108 (in the adapter's own copy of the fixture). */
function linkChild(s) {
  const pbi = s.adapter.snapshot.workItems.find((w) => w.id === 108);
  pbi.relations = [...(pbi.relations || []), { kind: 'child', targetId: 111 }];
  return s;
}

test('start: a requirement also starts its open child Task that is mine', async () => {
  const s = linkChild(setup());
  const r = await run(s, { id: 108, opts: { as: 'Dev C', execute: true } });
  assert.equal(r.children.length, 1);
  assert.equal(r.children[0].id, 111);
  assert.deepEqual(types(r.children[0].plan), ['update_state']);
  assert.ok(r.children[0].execution.results.every((x) => x.status === 'applied'), JSON.stringify(r.children[0].execution.results));
  assert.equal((await s.adapter.getWorkItem(111)).state, 'In Progress');
  assert.doesNotMatch(r.warnings.join('\n'), /no open child Task/);
  assert.match(SW.renderStart(r), /## Child Tasks[\s\S]*#111/);
});

test('start: parents still in a Proposed state start too; config can turn it off', async () => {
  const s = setup();
  s.adapter.snapshot.workItems.find((w) => w.id === 111).parentId = 108;
  const r = await run(s, { id: 111, opts: { as: 'Dev C', execute: true } });
  assert.deepEqual(types(r.plan), ['update_state', 'update_state']);
  const parent = r.plan.actions.find((a) => a.workItemId === 108);
  assert.equal(parent.payload.from, 'New');
  assert.ok(r.execution.results.every((x) => x.status === 'applied'), JSON.stringify(r.execution.results));
  assert.notEqual((await s.adapter.getWorkItem(108)).state, 'New');
  assert.match(SW.renderStart(r), /parent #108 starts/);

  const off = setup({ config: { startWork: { startParents: false } } });
  off.adapter.snapshot.workItems.find((w) => w.id === 111).parentId = 108;
  assert.deepEqual(types((await run(off, { id: 111, opts: { as: 'Dev C' } })).plan), ['update_state']);
});

test('start: a parent assigned to someone else is left as is, with a warning; my own parent starts', async () => {
  const s = setup();
  s.adapter.snapshot.workItems.find((w) => w.id === 111).parentId = 108;
  s.adapter.snapshot.workItems.find((w) => w.id === 108).assignedTo = 'Dev B <dev-b@example.invalid>';
  const r = await run(s, { id: 111, opts: { as: 'Dev C' } });
  assert.ok(r.plan.actions.every((a) => a.workItemId === 111), JSON.stringify(r.plan.actions));
  assert.match(r.warnings.join('\n'), /parent #108 belongs to Dev B; state left as "New"/);

  const mine = setup();
  mine.adapter.snapshot.workItems.find((w) => w.id === 111).parentId = 108;
  mine.adapter.snapshot.workItems.find((w) => w.id === 108).assignedTo = 'Dev C';
  const r2 = await run(mine, { id: 111, opts: { as: 'Dev C' } });
  assert.ok(r2.plan.actions.some((a) => a.workItemId === 108 && a.type === 'update_state'));
});

test('start: a started parent stops the walk (Task 111 under Feature 20 "In Progress")', async () => {
  const r = await run(setup(), { id: 111, opts: { as: 'Dev C' } });
  assert.ok(r.plan.actions.every((a) => a.workItemId === 111));
});

test('start: a child Task owned by someone else is left as is', async () => {
  const s = linkChild(setup());
  const r = await run(s, { id: 108, opts: { as: 'Dev B', execute: true } });
  assert.deepEqual(r.children, []);
  assert.match(r.warnings.join('\n'), /child Task #111 belongs to Dev C; left as is/);
  assert.equal((await s.adapter.getWorkItem(111)).state, 'To Do');
});

test('start: a requirement with no child Task warns with the create command; config can turn it off', async () => {
  const r = await run(setup(), { id: 108, opts: { as: 'Dev C' } });
  assert.deepEqual(r.children, []);
  assert.match(r.warnings.join('\n'), /#108 has no open child Task — create one: sage start --new --wi-type Task --parent 108/);

  const off = await run(linkChild(setup({ config: { startWork: { startChildTasks: false } } })), { id: 108, opts: { as: 'Dev C' } });
  assert.deepEqual(off.children, []);
  assert.doesNotMatch(off.warnings.join('\n'), /child Task/);
});

test('start: refuses finished, removed and other people\'s tickets; --take overrides ownership', async () => {
  const done = await run(setup(), { id: 112, opts: { as: 'Dev C' } });
  assert.match(done.refused, /already finished/);
  assert.equal(done.plan, undefined, 'no plan when refused');
  assert.match((await run(setup(), { id: 115, opts: { as: 'Dev C' } })).refused, /was removed/);

  const theirs = await run(setup(), { id: 110, opts: { as: 'Dev C' } });
  assert.match(theirs.refused, /belongs to Dev B.*--take/);
  const taken = await run(setup(), { id: 110, opts: { as: 'Dev C', take: true } });
  assert.equal(taken.refused, undefined);
  assert.match(taken.warnings.join('\n'), /taking #110 over from Dev B/);
  assert.deepEqual(taken.plan.actions.find((a) => a.type === 'update_fields').payload.fields, { 'System.AssignedTo': 'Dev C' });

  const blocked = await run(setup(), { id: 106, opts: { as: 'Dev B' } });
  assert.match(blocked.warnings.join('\n'), /blocked/);
  assert.match(blocked.branch, /^dev\/fix\/106-/, 'bugs use the fix type');
});

test('start: read-only mode and required approval still block writes', async () => {
  const ro = setup({ policies: { mode: 'read-only' } });
  const r = await run(ro, { id: 111, opts: { as: 'Dev C', execute: true } });
  assert.ok(r.execution.results.every((x) => x.status !== 'applied'));
  assert.equal(ro.adapter.writes.length, 0);

  const strict = setup({ policies: { startWork: { approval: { update_state: 'required', add_comment: 'required' } } } });
  const r2 = await run(strict, { id: 111, opts: { as: 'Dev C', execute: true } });
  assert.ok(r2.execution.results.every((x) => x.status === 'not-approved'));
  assert.equal(strict.adapter.writes.length, 0);
});

// ---------------------------------------------------------------- create flow

const DRAFT = { type: 'Task', title: 'Write unit tests for the CSV export', description: 'Cover the happy path and an empty export.', acceptanceCriteria: 'Tests run in CI and pass.', parentId: 103 };

test('create: draft needs approval, then creates, assigns and starts it', async () => {
  const s = setup();
  const dry = await run(s, { draft: DRAFT, opts: { as: 'Dev C', execute: true } });
  assert.equal(dry.mode, 'create');
  assert.ok(!dry.created, 'nothing created before approval');
  assert.equal(dry.execution.results[0].status, 'not-approved', 'creating a ticket always needs approval');
  assert.match(dry.next, /--approve A-001 --execute/);
  assert.equal(s.adapter.writes.length, 0);
  const f = dry.plan.actions[0].payload.fields;
  assert.equal(f['System.Title'], DRAFT.title);
  assert.match(f['System.Description'], /<p><b>Done when:<\/b><\/p><p>Tests run in CI and pass\.<\/p>/, 'task ACs go into the description');
  assert.equal(f['System.AssignedTo'], 'Dev C');
  assert.equal(f['System.IterationPath'], 'Example\\Sprint 14');

  const r = await run(s, { draft: DRAFT, opts: { as: 'Dev C', execute: true, approve: ['A-001'] } });
  assert.ok(r.created && r.created.id, JSON.stringify(r.execution || r));
  assert.equal(r.mode, 'start');
  assert.equal(r.item.id, r.created.id);
  const ops = s.adapter.writes.map((w) => w.op);
  assert.equal(ops[0], 'createWorkItem');
  assert.equal(s.adapter.writes[0].parentId, 103);
  assert.ok(!ops.includes('addComment'), 'no "work started" comment by default');
  assert.equal((await s.adapter.getWorkItem(r.created.id)).state, 'In Progress');
  assert.match(SW.renderStart(r), new RegExp(`Created #${r.created.id}`));
});

test('create: requirement ACs use their own field; missing parts produce warnings', async () => {
  const { config, policies } = setup();
  const ctx = { me: null, iteration: null, snap: { processStates: {} } };
  const { plan, warnings } = SW.buildCreatePlan({ type: 'Product Backlog Item', title: 'Let users pick a theme', description: 'Users can switch between a light and a dark theme.', acceptanceCriteria: 'A theme switch exists.' }, ctx, { config, policies, now: H.NOW });
  const f = plan.actions[0].payload.fields;
  assert.match(f[config.workItems.fields.acceptanceCriteria], /A theme switch exists/);
  assert.equal(f['System.AssignedTo'], undefined);
  assert.match(warnings.join('\n'), /could not tell who you are/);
  assert.throws(() => SW.buildCreatePlan({ type: 'Task', title: ' ' }, ctx, { config, policies }), /title is required/);
  assert.throws(() => SW.buildCreatePlan({ title: 'x' }, ctx, { config, policies }), /type is required/);
});

test('create: a body template (capture.bodyTemplates) writes the sections; a Task keeps "Done when"', () => {
  const { config: base, policies } = setup();
  const config = { ...base, capture: { ...base.capture, bodyTemplates: { Task: { sections: ['Goal'] }, Bug: { field: 'Microsoft.VSTS.TCM.ReproSteps', sections: ['Steps', 'Actual'] } } } };
  const ctx = { me: null, iteration: null, snap: { processStates: {} } };
  const task = SW.buildCreatePlan({ type: 'Task', title: 'Rotate keys', sections: { goal: 'Rotate the signing keys before they expire.' }, acceptanceCriteria: 'New keys are live.' },
    ctx, { config, policies, now: H.NOW });
  assert.equal(task.plan.actions[0].payload.fields['System.Description'],
    '<p><b>Goal</b></p><p>Rotate the signing keys before they expire.</p><p><b>Done when:</b></p><p>New keys are live.</p>');
  const bug = SW.buildCreatePlan({ type: 'Bug', title: 'Blank page', sections: { steps: 'Open Settings, change the name, then click Save.' } }, ctx, { config, policies, now: H.NOW });
  const f = bug.plan.actions[0].payload.fields;
  assert.equal(f['Microsoft.VSTS.TCM.ReproSteps'], f['System.Description']);
  assert.match(bug.warnings.join('\n'), /left out: --section-actual/);
  assert.throws(() => SW.buildCreatePlan({ type: 'Task', title: 'x', sections: { goal: 'short' } }, ctx, { config, policies }), /description of at least/);
});

test('create: parentRule warn warns, refuse stops a missing or wrong-type parent', async () => {
  const { config, policies } = setup();
  const ctx = { me: null, iteration: null, snap: { processStates: {} } };
  const d = { title: 'Team tools and ways of working', description: 'Home for the tools the team uses to build and ship.' };
  const strict = { ...config, workItems: { ...config.workItems, requireParent: ['Feature', 'User Story', 'Task', 'Bug'], parentRule: 'refuse' } };
  // warn (default): a User Story without a parent is created with a warning.
  const warned = SW.buildCreatePlan({ ...d, type: 'User Story' }, ctx, { config, policies, now: H.NOW });
  assert.match(warned.warnings.join('\n'), /User Story needs a parent of type Feature \(pass --parent <id>\)/);
  // refuse: a Feature without an Epic, and a Task under a Feature, are stopped.
  assert.throws(() => SW.buildCreatePlan({ ...d, type: 'Feature' }, ctx, { config: strict, policies }), /Feature needs a parent of type Epic/);
  assert.throws(() => SW.buildCreatePlan({ ...d, type: 'Task', parentId: 9, parentItem: { id: 9, type: 'Feature' } }, ctx, { config: strict, policies }),
    /parent #9 has type Feature; Task needs a parent of type Product Backlog Item or User Story/);
  // A full chain passes: Feature under an Epic, Task under a User Story.
  for (const [type, parentType] of [['Feature', 'Epic'], ['User Story', 'Feature'], ['Task', 'User Story']]) {
    const r = SW.buildCreatePlan({ ...d, type, parentId: 9, parentItem: { id: 9, type: parentType } }, ctx, { config: strict, policies, now: H.NOW });
    assert.equal(r.plan.actions[0].payload.parentId, 9);
    assert.doesNotMatch(r.warnings.join('\n'), /parent/);
  }
});

test('create: a Removed parent is refused, a finished one warns; a sign-in error is not a parent problem', async () => {
  const s = setup();
  const removed = await run(s, { draft: { ...DRAFT, parentId: 115 }, opts: { execute: true, approve: 'all' } });
  assert.match(removed.refused, /#115 was removed/);
  assert.deepEqual(s.adapter.writes, []);
  const finished = await run(s, { draft: { ...DRAFT, parentId: 104 } });
  assert.ok(finished.plan);
  assert.match(finished.warnings.join('\n'), /#104 is already finished/);
  // Not found: a short message, no request URL.
  const missing = await run(setup({ config: { workItems: { requireParent: ['Task'], parentRule: 'refuse' } } }), { draft: { ...DRAFT, parentId: 99999 } });
  assert.match(missing.refused, /parent #99999 could not be read \(work item 99999 does not exist\)/);
  // Any other read error (expired PAT, timeout) propagates, so the real cause shows.
  const s401 = setup();
  s401.adapter.getWorkItem = async () => { throw Object.assign(new Error('GET .../workitems/103 failed with HTTP 401'), { status: 401 }); };
  await assert.rejects(run(s401, { draft: { ...DRAFT } }), /HTTP 401/);
});

test('create: refuse fails closed on an unreadable or untyped parent; the refusal is a report, also in JSON', async () => {
  const refuse = { workItems: { requireParent: ['Feature', 'User Story', 'Task', 'Bug'], parentRule: 'refuse' } };
  // A parent that cannot be read (here: does not exist) stops the create in refuse mode. Nothing is written.
  const s = setup({ config: refuse });
  const r = await run(s, { draft: { ...DRAFT, parentId: 99999 }, opts: { execute: true, approve: 'all' } });
  assert.equal(DRAFT.parentItem, undefined, 'startWork does not change the caller\'s draft');
  assert.equal(r.mode, 'create');
  assert.equal(r.plan, null);
  assert.match(r.refused, /parent #99999 could not be read \(.+\); Task needs a parent of type/);
  assert.match(SW.renderStart(r), /\*\*Stopped:\*\* parent #99999 could not be read/);
  assert.deepEqual(s.adapter.writes, []);
  // A parent whose type is not known: refuse stops it, warn (the default) warns. Never a silent pass.
  const { config, policies } = setup();
  const ctx = { me: null, iteration: null, snap: { processStates: {} } };
  const strict = deepMerge(config, refuse);
  assert.throws(() => SW.buildCreatePlan({ ...DRAFT, parentId: 9, parentItem: undefined }, ctx, { config: strict, policies }), /the type of parent #9 is not known; Task needs/);
  const warned = SW.buildCreatePlan({ ...DRAFT, parentId: 9, parentItem: undefined }, ctx, { config, policies, now: H.NOW });
  assert.match(warned.warnings.join('\n'), /the type of parent #9 is not known/);
  // CLI: exit 1 and a JSON report with the refusal.
  const dir = H.tmpDir('sage-start-refuse-');
  fs.writeFileSync(path.join(dir, 'cfg.yaml'), fs.readFileSync(H.CONFIG, 'utf8').replace(/workItems:\r?\n/, 'workItems:\n  parentRule: refuse\n  requireParent: [Feature, Task]\n'));
  const cli = sage(['start', '--snapshot', H.SNAPSHOT, '--config', path.join(dir, 'cfg.yaml'), '--now', '2026-11-20T12:00:00Z', '--as', 'Dev C',
    '--new', '--wi-type', 'Feature', '--title', 'Team tools and ways of working', '--description', 'Home for the tools the team uses to build and ship.', '--format', 'json'], dir);
  assert.equal(cli.status, 1, cli.stderr);
  assert.match(JSON.parse(cli.stdout).refused, /Feature needs a parent of type Epic/);
});

test('create: --area sets the area path and the preview shows it', async () => {
  const s = setup();
  const dry = await run(s, { draft: { ...DRAFT, areaPath: 'Example\\Platform' }, opts: { as: 'Dev C', execute: true } });
  assert.equal(dry.plan.actions[0].payload.fields['System.AreaPath'], 'Example\\Platform');
  assert.match(SW.renderStart(dry), /- Area: Example\\Platform/);
  const none = await run(setup(), { draft: DRAFT, opts: { as: 'Dev C' } });
  assert.equal(none.plan.actions[0].payload.fields['System.AreaPath'], undefined, 'no area unless asked');
});

test('create: no ticket without a real description — the draft and the executor both refuse', async () => {
  const s = setup();
  for (const description of [undefined, '', 'tbd']) {
    await assert.rejects(run(s, { draft: { ...DRAFT, description }, opts: { as: 'Dev C', execute: true, approve: 'all' } }), /description of at least 30 characters/);
  }
  assert.equal(s.adapter.writes.length, 0);
  // A hand-written plan (e.g. from code-to-board) is stopped by the executor too.
  const { executePlan } = require('../scripts/lib/execute');
  const plan = { planId: 'p', context: {}, actions: [{ id: 'A-001', type: 'create_work_item', approval: 'required', confidence: 1,
    payload: { type: 'Task', fields: { 'System.Title': 'Something to do later', 'System.Description': '<p>tbd</p>' } } }] };
  const res = await executePlan(plan, { adapter: s.adapter, policies: H.ctx().policies, approve: 'all', execute: true, snapshot: H.snapshot(), logDir: null });
  assert.equal(res.results[0].status, 'skipped');
  assert.match(res.results[0].detail, /refused: .*description.*Ask the user/);
  assert.equal(s.adapter.writes.length, 0);
});

test('create: refuses a likely duplicate unless --force', async () => {
  const s = setup();
  const dup = { type: 'Product Backlog Item', title: 'Add password reset via email link', description: 'Users who forget their password can reset it from an e-mail link.', acceptanceCriteria: 'x' };
  const r = await run(s, { draft: dup, opts: { as: 'Dev C', execute: true, approve: 'all' } });
  assert.ok(r.duplicates.some((d) => d.id === 101));
  assert.match(r.refused, /looks like an existing ticket \(#101/);
  assert.equal(s.adapter.writes.length, 0);
  const forced = await run(s, { draft: dup, opts: { as: 'Dev C', execute: true, approve: 'all', force: true } });
  assert.ok(forced.created && forced.created.id);
  const off = setup({ policies: { startWork: { duplicateCheck: false } } });
  assert.equal((await run(off, { draft: dup, opts: { as: 'Dev C' } })).duplicates.length, 0);
});

// ---------------------------------------------------------------- end to end

test('start --execute creates the local branch in the repo', { skip: !hasGit && 'git not installed' }, async () => {
  const { dir, git } = tempRepo();
  const s = setup({ config: { startWork: { devName: 'alex', fetchBase: false } } });
  const r = await run(s, { id: 111, opts: { as: 'Dev C', execute: true, noBranch: false, repoPath: dir } });
  assert.equal(r.git.status, 'created', r.git.detail);
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'alex/feat/111-configure-csv-export-endpoint');
  const dry = await run(setup({ config: { startWork: { devName: 'alex' } } }), { id: 103, opts: { as: 'Dev C', noBranch: false, repoPath: dir } });
  assert.equal(dry.git.status, 'dry-run');
  assert.equal(git('branch', '--list', dry.branch), '', 'dry run creates no branch');
});

test('CLI: sage start list, preview, refusal, usage errors', () => {
  const common = ['--snapshot', H.SNAPSHOT, '--config', H.CONFIG, '--now', '2026-11-20T12:00:00Z', '--as', 'Dev C'];
  const list = sage(['start', ...common]);
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /## Your open tickets/);
  assert.match(list.stdout, /#111/);

  const preview = sage(['start', ...common, '--id', '111', '--no-branch']);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /\[would do\] A-001/);
  assert.match(preview.stdout, /dev\/feat\/111-configure-csv-export-endpoint/);
  assert.match(preview.stdout, /Refs: AB#111/);
  assert.match(preview.stdout, /This was a preview/);

  const json = JSON.parse(sage(['start', ...common, '--id', '106', '--no-branch', '--format', 'json', '--as', 'Dev B']).stdout);
  assert.equal(json.mode, 'start');
  assert.match(json.branch, /^dev\/fix\/106-/);

  const refused = sage(['start', ...common, '--id', '112']);
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /\*\*Stopped:\*\* #112 is already finished/);

  const create = sage(['start', ...common, '--new', '--wi-type', 'Task', '--title', 'Write unit tests for the CSV export', '--description', 'Cover the CSV export with unit tests for empty and full data.', '--parent', '103']);
  assert.equal(create.status, 0, create.stderr);
  assert.match(create.stdout, /## New ticket/);
  assert.match(create.stdout, /--approve A-001 --execute/);

  assert.equal(sage(['start', ...common, '--id', 'abc']).status, 1);
  assert.equal(sage(['start', ...common, '--id', '111', '--new']).status, 1);
  assert.equal(sage(['start', ...common, '--new', '--title', 'x']).status, 1);
});

test('create: a Task under a User Story with empty AC warns; an unread AC, or a filled one, does not', () => {
  const { config, policies } = setup();
  const ctx = { me: null, iteration: null, snap: { processStates: {} } };
  const mk = (parentItem) => SW.buildCreatePlan({ ...DRAFT, parentId: 9, parentItem }, ctx, { config, policies, now: H.NOW }).warnings.join('\n');
  assert.match(mk({ id: 9, type: 'User Story', acceptanceCriteria: '' }), /parent #9 \(User Story\) has no acceptance criteria, so this Task has no "done" to work to; add them to #9 first/);
  assert.match(mk({ id: 9, type: 'User Story', acceptanceCriteria: '<div>&nbsp;</div>' }), /parent #9 \(User Story\) has no acceptance criteria/);
  assert.doesNotMatch(mk({ id: 9, type: 'User Story', acceptanceCriteria: '<p>Export works</p>' }), /has no acceptance criteria/);
  assert.doesNotMatch(mk({ id: 9, type: 'User Story' }), /has no acceptance criteria/);
  assert.doesNotMatch(mk({ id: 9, type: 'Feature', acceptanceCriteria: '' }), /has no acceptance criteria/);
});
