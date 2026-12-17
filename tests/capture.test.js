'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const H = require('./mocks/helpers');
const CAP = require('../scripts/lib/capture');
const MIG = require('../scripts/lib/local-backlog-migrate');
const LB = require('../scripts/lib/local-backlog');
const { buildPlan, isProtectedTarget } = require('../scripts/lib/plan');
const { executePlan } = require('../scripts/lib/execute');
const { makeAction } = require('../scripts/lib/analyze/findings');
const { MockAdapter } = require('../scripts/lib/adapters/mock');
const { deepMerge } = require('../scripts/lib/util');

const SAGE = path.join(H.ROOT, 'scripts', 'sage.js');
const sage = (args, cwd) => spawnSync(process.execPath, [SAGE, ...args], { cwd, encoding: 'utf8', env: { ...process.env, SAGE_CONFIG: '' } });

const CAPTURE = { typeByTag: { feature: 'Product Backlog Item', bug: 'Bug', chore: 'Task' }, tags: ['{tag}', 'captured'], findMinSimilarity: 0.2 };
function setup(extraConfig = {}) {
  const snapshot = H.snapshot();
  const base = H.ctx();
  const config = deepMerge(deepMerge(base.config, { capture: CAPTURE }), extraConfig);
  return { snapshot, adapter: new MockAdapter(snapshot), config, policies: base.policies, opts: { config, policies: base.policies, snap: snapshot, now: H.NOW } };
}
const wi = (s, id) => s.snapshot.workItems.find((w) => w.id === id);
const live = (s, id) => s.adapter.snapshot.workItems.find((w) => w.id === id);
const run = (s, plan, execute = true) => executePlan(plan, { adapter: s.adapter, policies: s.policies, approve: 'all', execute, snapshot: s.snapshot, config: s.config, logDir: null, now: H.NOW });

// ---------------------------------------------------------------- policy exception

test('policy: Removed stays protected except for backlog-drop and backlog-merge', () => {
  const { policies } = H.ctx();
  assert.equal(isProtectedTarget('Removed', 'local-backlog', policies), true);
  assert.equal(isProtectedTarget('removed', 'backlog-drop', policies), false);
  assert.equal(isProtectedTarget('Removed', 'backlog-merge', policies), false);
  assert.equal(isProtectedTarget('Removed', 'local-backlog-migrate', policies), true);
  assert.equal(isProtectedTarget('Done', 'local-backlog', policies), false);
  const temp = deepMerge(policies, { protected: { allowTransitionTo: { 'local-backlog-migrate': ['Removed'] } } });
  assert.equal(isProtectedTarget('Removed', 'local-backlog-migrate', temp), false);
});

test('plan + execute: a move to Removed outside the exception is skipped at both layers', async () => {
  const s = setup();
  const move = makeAction({ type: 'update_state', workItemId: 107, payload: { from: 'New', to: 'Removed' }, evidence: ['x'], confidence: 1, reason: 'r' });
  const create = makeAction({ type: 'create_work_item', payload: { type: 'Task', state: 'Removed', fields: { 'System.Title': 'T', 'System.Description': 'a description that is long enough to pass' } }, evidence: ['x'], confidence: 1, reason: 'r' });
  const f = { id: 'F', severity: 'info', confidence: 1, evidence: ['x'], proposedActions: [move, create] };
  const plan = buildPlan([f], { module: 'local-backlog', policies: s.policies, snapshot: s.snapshot, now: H.NOW });
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.skipped.length, 2);
  // A hand-made plan that bypasses the planner is still refused by the executor.
  const forged = { module: 'item-sync', actions: [{ ...move, id: 'A-001' }], skipped: [] };
  const r = await run(s, forged);
  assert.equal(r.results[0].status, 'skipped');
  assert.match(r.results[0].detail, /neverTransitionTo/);
  assert.equal(wi(s, 107).state, 'New');
});

test('execute: create_work_item with a final state and related links', async () => {
  const s = setup();
  const a = makeAction({ type: 'create_work_item', evidence: ['x'], confidence: 1, reason: 'r',
    payload: { type: 'Product Backlog Item', state: 'Done', relations: [{ kind: 'related', targetId: 103 }],
      fields: { 'System.Title': 'Imported thing', 'System.Description': '<p>a description that is long enough to pass</p>' } } });
  const plan = buildPlan([{ id: 'F', severity: 'info', confidence: 1, evidence: ['x'], proposedActions: [a] }], { module: 'local-backlog-migrate', policies: s.policies, snapshot: s.snapshot, now: H.NOW });
  const dry = await run(s, plan, false);
  assert.match(dry.results[0].detail, /then move it to Done, with 1 link/);
  const r = await run(s, plan);
  assert.equal(r.results[0].status, 'applied', r.results[0].detail);
  assert.equal(r.results[0].verified, true);
  const created = s.adapter.snapshot.workItems.find((w) => w.id === r.results[0].createdId);
  assert.equal(created.state, 'Done');
  assert.deepEqual(created.relations, [{ kind: 'related', targetId: 103 }]);
  const bad = { ...a, id: 'A-001', payload: { ...a.payload, state: 'Shipped' } };
  const r2 = await run(s, { module: 'local-backlog-migrate', actions: [bad], skipped: [] });
  assert.equal(r2.results[0].status, 'skipped');
  assert.match(r2.results[0].detail, /not a verified state/);
});

// ---------------------------------------------------------------- capture helpers

test('capture: renderTags, typeFor, toHtml, commentHtml', () => {
  assert.deepEqual(CAP.renderTags(['{id}', 'bnk:{slug}', 'tag:{tag}', 'imported', 'IMPORTED'], { id: 'b-1', slug: 'x' }), ['b-1', 'bnk:x', 'imported']);
  assert.equal(CAP.typeFor('Bug', null, CAPTURE), 'Bug');
  assert.equal(CAP.typeFor('bug', 'Task', CAPTURE), 'Task');
  assert.throws(() => CAP.typeFor('idea', null, CAPTURE), /capture\.typeByTag/);
  assert.equal(CAP.typeFor('idea', null, { ...CAPTURE, defaultType: 'Task' }), 'Task');
  assert.throws(() => CAP.typeFor(null, null, {}), /--tag/);
  assert.equal(CAP.toHtml('a <b>\nline 2\n\npara 2'), '<p>a &lt;b&gt;<br>line 2</p><p>para 2</p>');
  const c = CAP.commentHtml(1, 'drop', '<p>x</p>');
  assert.match(c, /SAGE ref \w+/);
  assert.equal(c, CAP.commentHtml(1, 'drop', '<p>x</p>'), 'same input → same ref (dedupe on re-run)');
  assert.ok(CAP.commentHtml(1, 'drop', `<p>${'y'.repeat(5000)}</p>`, 500).length <= 500);
});

test('capture: findCandidates ranks open tickets by word overlap', () => {
  const s = setup();
  const isOpen = (w) => !['Done', 'Removed'].includes(w.state);
  const c = CAP.findCandidates('password reset email link', s.snapshot.workItems, { isOpen, cfg: CAPTURE });
  assert.deepEqual(c.slice(0, 2).map((x) => x.id).sort(), [101, 109]);
  assert.ok(c.every((x) => x.similarity >= 0.2));
  assert.ok(!c.some((x) => x.id === 104), 'Done tickets are not candidates');
  assert.equal(CAP.findCandidates('password reset email link', s.snapshot.workItems, { isOpen, cfg: { findLimit: 1 }, exclude: [101] })[0].id, 109);
});

// ---------------------------------------------------------------- plan builders

test('item add: new ticket with mapped type, tags, root iteration and related links', () => {
  const s = setup();
  const { plan, type } = CAP.buildAddPlan({ tag: 'feature', title: 'Bulk export', description: 'Export many accounts at once so support saves time.', related: [103, 103] }, s.opts);
  assert.equal(type, 'Product Backlog Item');
  assert.equal(plan.module, 'backlog-add');
  const a = plan.actions[0];
  assert.equal(a.type, 'create_work_item');
  assert.equal(a.payload.fields['System.Tags'], 'feature; captured');
  assert.equal(a.payload.fields['System.IterationPath'], 'Example');
  assert.deepEqual(a.payload.relations, [{ kind: 'related', targetId: 103 }]);
  assert.throws(() => CAP.buildAddPlan({ tag: 'feature', title: 'x', description: 'short' }, s.opts), /description of at least/);
  assert.throws(() => CAP.buildAddPlan({ tag: 'feature', title: '' }, s.opts), /title is required/);
  assert.throws(() => CAP.buildAddPlan({ tag: 'idea', title: 'x', description: 'a description that is long enough to pass' }, s.opts), /typeByTag/);
});

test('item add: --area overrides capture.areaPath; the preview shows the draft', () => {
  const s = setup();
  const draft = { tag: 'feature', title: 'Bulk export', description: 'Export many accounts at once so support saves time.', related: [103], parentId: 101 };
  const withArea = CAP.buildAddPlan({ ...draft, areaPath: 'Example\\Platform' }, s.opts).plan;
  assert.equal(withArea.actions[0].payload.fields['System.AreaPath'], 'Example\\Platform');
  const cfgArea = { ...s.opts, config: { ...s.opts.config, capture: { ...s.opts.config.capture, areaPath: 'Example\\Ops' } } };
  assert.equal(CAP.buildAddPlan(draft, cfgArea).plan.actions[0].payload.fields['System.AreaPath'], 'Example\\Ops');
  assert.equal(CAP.buildAddPlan({ ...draft, areaPath: 'Example\\Platform' }, cfgArea).plan.actions[0].payload.fields['System.AreaPath'], 'Example\\Platform');
  const txt = CAP.renderItem({ command: 'add', plan: withArea, execution: { execute: false, results: [{ id: 'A-001', status: 'not-approved', detail: 'x' }] } });
  assert.match(txt, /### New ticket\n\n- Type: Product Backlog Item\n- Title: Bulk export\n- Parent: #101\n- Iteration: Example\n- Area: Example\\Platform\n- Tags: feature; captured\n- Related: #103/);
});

test('item add: parentRule warn warns, refuse stops a missing or wrong-type parent', () => {
  const s = setup();
  const d = { tag: 'feature', title: 'Bulk export', description: 'Export many accounts at once so support saves time.' };
  assert.match(CAP.buildAddPlan(d, s.opts).warnings.join('\n'), /Product Backlog Item needs a parent of type Feature/);
  const wi = { ...s.opts.config.workItems, requireParent: ['Feature', 'Product Backlog Item', 'Task', 'Bug'], parentRule: 'refuse' };
  const strict = { ...s.opts, config: { ...s.opts.config, workItems: wi } };
  // A refusal is a report ({refused}, exit 1), not a throw (a throw becomes a usage error, exit 2).
  const noParent = CAP.buildAddPlan(d, strict);
  assert.match(noParent.refused, /Product Backlog Item needs a parent of type Feature \(pass --parent <id>\)/);
  assert.equal(noParent.plan, null);
  assert.match(CAP.buildAddPlan({ ...d, parentId: 7, parentItem: { id: 7, type: 'Epic' } }, strict).refused, /parent #7 has type Epic/);
  assert.match(CAP.buildAddPlan({ ...d, wiType: 'Feature', tag: null }, strict).refused, /Feature needs a parent of type Epic/);
  const ok = CAP.buildAddPlan({ ...d, acceptanceCriteria: 'Export works', parentId: 7, parentItem: { id: 7, type: 'Feature' } }, strict);
  assert.equal(ok.plan.actions[0].payload.parentId, 7);
  assert.deepEqual(ok.warnings, []);
});

test('item add: a Removed parent is refused, a finished parent warns (same as item parent)', () => {
  const s = setup();
  const d = { tag: 'chore', title: 'Rotate the keys', description: 'Rotate the signing keys before they expire next month.' };
  assert.match(CAP.buildAddPlan({ ...d, parentId: 115, parentItem: wi(s, 115) }, s.opts).refused, /#115 was removed/);
  const done = CAP.buildAddPlan({ ...d, parentId: 104, parentItem: wi(s, 104) }, s.opts);
  assert.ok(done.plan);
  assert.match(done.warnings.join('\n'), /#104 is already finished/);
});

test('cli: item add parent refusal is a Stopped report with exit 1 and JSON; --parent with --extend stops', () => {
  const { dir, base } = cliDir();
  const cfgPath = path.join(dir, 'cfg.yaml');
  fs.writeFileSync(cfgPath, fs.readFileSync(cfgPath, 'utf8').replace(/workItems:\r?\n/, 'workItems:\n  parentRule: refuse\n  requireParent: [Task]\n'));
  const add = ['item', 'add', ...base, '--title', 'Rotate the keys', '--description', 'Rotate the signing keys before they expire next month.', '--wi-type', 'Task'];
  const text = sage(add, dir);
  assert.equal(text.status, 1, text.stderr);
  assert.match(text.stdout, /\*\*Stopped:\*\* Task needs a parent/);
  const json = sage([...add, '--format', 'json'], dir);
  assert.equal(json.status, 1, json.stderr);
  assert.match(JSON.parse(json.stdout).refused, /Task needs a parent/);
  const ext = sage(['item', 'add', ...base, '--title', 'More detail', '--extend', '103', '--parent', '101'], dir);
  assert.equal(ext.status, 1);
  assert.match(ext.stderr, /--parent does not work with --extend.*sage item parent --id 103 --parent 101/);
  assert.equal(ext.stdout, '', 'a usage error, no report');
  const extAc = sage(['item', 'add', ...base, '--title', 'More detail', '--extend', '103', '--ac', 'Given a key, when it expires, then it rotates'], dir);
  assert.equal(extAc.status, 1);
  assert.match(extAc.stderr, /--ac does not work with --extend/);
  assert.equal(extAc.stdout, '', 'a usage error, no report');
  const extSec = sage(['item', 'add', ...base, '--title', 'More detail', '--extend', '103', '--section-steps', 'Open the page'], dir);
  assert.equal(extSec.status, 1);
  assert.match(extSec.stderr, /--section-\* flags do not work with --extend/);
  assert.equal(extSec.stdout, '', 'a usage error, no report');
});

// ---------------------------------------------------------------- body templates (capture.bodyTemplates)

const BODY_TEMPLATES = {
  bodyTemplates: {
    Bug: { field: 'Microsoft.VSTS.TCM.ReproSteps', sections: ['Steps', 'Expected', 'Actual', 'Environment'] },
    'Product Backlog Item': { sections: ['Context', 'Scope', 'Out of scope'] },
  },
};

test('item add: a body template writes the headings; a Bug body also goes to Repro Steps', () => {
  const s = setup({ capture: BODY_TEMPLATES });
  const sections = { steps: 'Open Settings.\n\nClick Save.', expected: 'The change is saved.', actual: 'A blank page.', environment: 'Chrome 131, staging' };
  const { plan, warnings } = CAP.buildAddPlan({ tag: 'bug', title: 'Save shows a blank page', sections }, s.opts);
  const f = plan.actions[0].payload.fields;
  assert.equal(f['System.Description'],
    '<p><b>Steps</b></p><p>Open Settings.</p><p>Click Save.</p><p><b>Expected</b></p><p>The change is saved.</p>' +
    '<p><b>Actual</b></p><p>A blank page.</p><p><b>Environment</b></p><p>Chrome 131, staging</p>');
  assert.equal(f['Microsoft.VSTS.TCM.ReproSteps'], f['System.Description'], 'the Bug form shows Repro Steps; find and audit read the Description');
  assert.deepEqual(warnings, []);
});

test('item add: body template — description first, missing sections warn, unknown or short ones stop', () => {
  const s = setup({ capture: BODY_TEMPLATES });
  const draft = { tag: 'feature', title: 'Bulk export', description: 'Support asked for it.', sections: { context: 'Support exports accounts one at a time today.' } };
  const { plan, warnings } = CAP.buildAddPlan(draft, s.opts);
  const f = plan.actions[0].payload.fields;
  assert.match(f['System.Description'], /^<p>Support asked for it\.<\/p><p><b>Context<\/b><\/p>/);
  assert.equal(Object.keys(f).filter((k) => /ReproSteps/.test(k)).length, 0, 'no field: only the Description');
  assert.match(warnings.join('\n'), /not given, so they are left out: --section-scope, --section-out-of-scope/);
  assert.throws(() => CAP.buildAddPlan({ ...draft, sections: { ...draft.sections, steps: 'x' } }, s.opts),
    /--section-steps: not a section of the "Product Backlog Item" template\. Its sections are: --section-context, --section-scope, --section-out-of-scope/);
  assert.throws(() => CAP.buildAddPlan({ tag: 'feature', title: 'x', sections: { scope: 'tiny' } }, s.opts), /description of at least 30 characters is required \(the template sections/);
  // A type without a template refuses section flags instead of dropping the text.
  assert.throws(() => CAP.buildAddPlan({ tag: 'chore', title: 'x', description: 'a description that is long enough to pass', sections: { goal: 'y' } }, s.opts),
    /"Task" has no body template/);
  // A type without a template and no sections: the description as before.
  const plain = CAP.buildAddPlan({ tag: 'chore', title: 'Tidy logs', description: 'Remove the old debug lines from the logs.' }, s.opts);
  assert.equal(plain.plan.actions[0].payload.fields['System.Description'], '<p>Remove the old debug lines from the logs.</p>');
});

test('body template: --section-<slug> flags, case-insensitive type, config validation', () => {
  const BT = require('../scripts/lib/body-template');
  assert.deepEqual(BT.sectionFlags({ title: 't', 'section-out-of-scope': 'No PDF.', 'section-': 'x', section: 'y' }), { 'out-of-scope': 'No PDF.' });
  assert.equal(BT.slugOf('Out of scope'), 'out-of-scope');
  assert.equal(BT.templateFor('bug', { capture: BODY_TEMPLATES }).field, 'Microsoft.VSTS.TCM.ReproSteps');
  assert.equal(BT.templateFor('Task', { capture: BODY_TEMPLATES }), null);
  assert.deepEqual(BT.validateBodyTemplates(BODY_TEMPLATES.bodyTemplates), []);
  assert.deepEqual(BT.validateBodyTemplates(undefined), []);
  const errs = BT.validateBodyTemplates({ A: { sections: [] }, B: { sections: ['Scope', 'scope'] }, C: { sections: ['X'], field: 'Repro Steps' }, D: 'x' });
  assert.equal(errs.length, 4, errs.join('\n'));
  assert.match(errs.join('\n'), /A"\]\.sections must be a non-empty list/);
  assert.match(errs.join('\n'), /two sections give the same flag --section-scope/);
  assert.match(errs.join('\n'), /C"\]\.field must be a field reference name/);
  const { validate } = require('../scripts/lib/config');
  const s = setup({ capture: { bodyTemplates: { Bug: { sections: 'Steps' } } } });
  assert.match(validate(s.config, s.policies).errors.join('\n'), /capture\.bodyTemplates\["Bug"\]\.sections must be a non-empty list/);
});

test('item add --extend: comment + related links, no create', () => {
  const s = setup();
  const { plan } = CAP.buildAddPlan({ extendId: 103, title: 'Also export filters', description: 'Keep the filters', related: [111, 103] }, s.opts);
  assert.deepEqual(plan.actions.map((a) => [a.type, a.workItemId]), [['add_comment', 103], ['add_link', 103]]);
  assert.match(plan.actions[0].payload.html, /Extended \(2026-11-20\)/);
  assert.equal(plan.actions[1].payload.targetId, 111);
});

test('item done / drop: comment + state; refused on finished or removed tickets', async () => {
  const s = setup();
  const done = CAP.buildDonePlan(wi(s, 107), 'Retention set to 90 days.', s.opts);
  assert.equal(done.plan.module, 'backlog-done');
  assert.deepEqual(done.plan.actions.map((a) => [a.type, a.payload.to || null]), [['update_state', 'Done'], ['add_comment', null]]);
  assert.match(CAP.buildDonePlan(wi(s, 104), '', s.opts).refused, /already finished/);
  assert.match(CAP.buildDropPlan(wi(s, 115), 'x', s.opts).refused, /already removed/);
  assert.throws(() => CAP.buildDropPlan(wi(s, 107), '  ', s.opts), /--reason/);

  const drop = CAP.buildDropPlan(wi(s, 107), 'Covered by the platform policy.', s.opts);
  assert.equal(drop.plan.module, 'backlog-drop');
  assert.equal(drop.plan.skipped.length, 0, 'the exception lets the planner keep the Removed move');
  const r = await run(s, drop.plan);
  assert.deepEqual(r.results.map((x) => x.status), ['applied', 'applied']);
  assert.equal(s.adapter.snapshot.workItems.find((w) => w.id === 107).state, 'Removed');
});

test('item merge: keep gets the copied text + links; folded get a pointer + Removed', async () => {
  const s = setup();
  assert.throws(() => CAP.buildMergePlan(wi(s, 101), [], s.opts), /--ids/);
  assert.throws(() => CAP.buildMergePlan(wi(s, 101), [wi(s, 101)], s.opts), /into itself/);
  assert.match(CAP.buildMergePlan(wi(s, 101), [wi(s, 104)], s.opts).refused, /already finished/);
  const m = CAP.buildMergePlan(wi(s, 101), [wi(s, 109)], s.opts);
  assert.equal(m.plan.module, 'backlog-merge');
  assert.deepEqual(m.plan.actions.map((a) => [a.type, a.workItemId]), [['update_state', 109], ['add_comment', 109], ['add_comment', 101], ['add_link', 101]]);
  assert.match(m.plan.actions[2].payload.html, /#109 Password reset via email link/);
  assert.match(m.plan.actions[1].payload.html, /Merged into #101/);
  const r = await run(s, m.plan);
  assert.ok(r.results.every((x) => x.status === 'applied'), JSON.stringify(r.results));
  assert.equal(s.adapter.snapshot.workItems.find((w) => w.id === 109).state, 'Removed');
});

test('item parent: replaces the old parent in one update; type check, refusals and warnings', async () => {
  const s = setup();
  assert.throws(() => CAP.buildParentPlan(wi(s, 111), wi(s, 111), s.opts), /its own parent/);
  assert.match(CAP.buildParentPlan(wi(s, 110), wi(s, 102), s.opts).refused, /already the parent/);
  assert.match(CAP.buildParentPlan(wi(s, 111), wi(s, 115), s.opts).refused, /was removed/);
  assert.match(CAP.buildParentPlan(wi(s, 111), wi(s, 10), s.opts).warnings.join('\n'), /parent #10 has type Epic; Task needs a parent of type/);
  const strict = { ...s.opts, config: { ...s.opts.config, workItems: { ...s.opts.config.workItems, parentRule: 'refuse' } } };
  assert.match(CAP.buildParentPlan(wi(s, 111), wi(s, 10), strict).refused, /parent #10 has type Epic/);
  assert.match(CAP.buildParentPlan(wi(s, 111), wi(s, 104), s.opts).warnings.join('\n'), /already finished/);
  assert.match(CAP.buildParentPlan(wi(s, 110), wi(s, 107), s.opts).warnings.join('\n'), /#107 is still "New" while #110 is "In Progress"/);

  const p = CAP.buildParentPlan(wi(s, 111), wi(s, 102), s.opts);
  assert.equal(p.plan.module, 'backlog-parent');
  assert.deepEqual(p.warnings, []);
  assert.deepEqual(p.plan.actions.map((a) => [a.type, a.workItemId, a.payload]), [['add_link', 111, { kind: 'parent', targetId: 102, fromParentId: 20 }]]);
  const dry = await run(s, p.plan, false);
  assert.match(dry.results[0].detail, /would set the parent of #111 to 102 \(was 20\)/);
  const r = await run(s, p.plan);
  assert.equal(r.results[0].status, 'applied', JSON.stringify(r.results));
  assert.equal(r.results[0].verified, true);
  assert.equal(live(s, 111).parentId, 102);
  assert.deepEqual(live(s, 111).relations.filter((x) => x.kind === 'parent'), [{ kind: 'parent', targetId: 102 }], 'one parent link only');
  assert.equal((await run(s, p.plan)).results[0].status, 'skipped', 'a re-run is a no-op');

  const s2 = setup();
  const p2 = CAP.buildParentPlan(wi(s2, 111), wi(s2, 102), s2.opts);
  await s2.adapter.setParent(111, 101);
  const drift = await run(s2, p2.plan);
  assert.equal(drift.results[0].status, 'skipped');
  assert.match(drift.results[0].detail, /parent changed since the plan \(now #101, planned #20\)/);
  assert.equal(live(s2, 111).parentId, 101, 'the newer parent stays');
});

test('item parent: refuses a loop; setParent refuses a parent that changed after the executor read', async () => {
  const s = setup();
  // #102 sits under #20 (and #20 under #10): #102 or #10's child chain cannot become the parent of #20.
  assert.match(CAP.buildParentPlan(wi(s, 20), wi(s, 102), { ...s.opts, parentChain: [20, 10] }).refused, /#102 sits under #20; .* would make a loop/);
  assert.equal(CAP.buildParentPlan(wi(s, 111), wi(s, 102), { ...s.opts, parentChain: [20, 10] }).refused, undefined);
  // A walk that stopped early is not "no loop": warn, or refuse with parentRule refuse.
  const partial = { ...s.opts, parentChain: [20], chainIncomplete: true };
  assert.match(CAP.buildParentPlan(wi(s, 111), wi(s, 102), partial).warnings.join('\n'), /loop check could not read every ticket above #102/);
  const strict = { ...partial, config: { ...s.opts.config, workItems: { ...s.opts.config.workItems, parentRule: 'refuse' } } };
  assert.match(CAP.buildParentPlan(wi(s, 111), wi(s, 102), strict).refused, /a parent loop is not ruled out/);
  // The adapter checks the planned old parent against its own read.
  await assert.rejects(s.adapter.setParent(111, 102, 999), /parent of #111 changed since the plan \(now #20, planned #999\)/);
  assert.equal(live(s, 111).parentId, 20, 'nothing changed');
  await s.adapter.setParent(111, 102, 20);
  assert.equal(live(s, 111).parentId, 102);
});

test('cli: item parent refuses a loop', () => {
  const { dir, base } = cliDir();
  const loop = sage(['item', 'parent', ...base, '--id', '20', '--parent', '102'], dir);
  assert.equal(loop.status, 1, loop.stderr);
  assert.match(loop.stdout, /\*\*Stopped:\*\* #102 sits under #20/);
});

test('cli: item parent previews; bad ids stop', () => {
  const { dir, base } = cliDir();
  const ok = sage(['item', 'parent', ...base, '--id', '111', '--parent', '102'], dir);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /waiting for approval/);
  assert.match(ok.stdout, /#20 .*\(old parent\)/);
  const self = sage(['item', 'parent', ...base, '--id', '111', '--parent', '111'], dir);
  assert.equal(self.status, 1);
  assert.match(self.stderr, /its own parent/);
  const missing = sage(['item', 'parent', ...base, '--id', '111'], dir);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /--parent <work item id> is required/);
});

test('renderItem: find, refusal and next step', () => {
  assert.match(CAP.renderItem({ command: 'find', text: 'x', candidates: [] }), /Judge by meaning/);
  const txt = CAP.renderItem({ command: 'add', refused: 'looks like #1', warnings: ['w'], candidates: [{ id: 1, title: 't', state: 'New', similarity: 0.9 }] });
  assert.match(txt, /\*\*Stopped:\*\* looks like #1/);
  assert.match(txt, /--extend <id>/);
});

// ---------------------------------------------------------------- local backlog: tag, endLine, link by line

const LB_CFG = H.ctx().config.localBacklog;
test('local-backlog: parse reads the tag and the item end line; link picks a duplicate id by line', () => {
  const text = ['## one  <!-- id: b-1 -->', '- **status:** open', '- **tags:** `Feature`, ui', 'Body.', '',
    '## two  <!-- id: b-1 -->', '- **status:** done', '', '# Archive'].join('\n');
  const items = LB.parse(text, LB_CFG);
  assert.deepEqual(items.map((i) => [i.slug, i.tag, i.line, i.endLine]), [['one', 'feature', 1, 5], ['two', null, 6, 8]]);
  const r = LB.link(text, 'b-1', 42, LB_CFG, { line: 6 });
  assert.match(r.text.split('\n').slice(5).join('\n'), /- \*\*ado:\*\* #42/);
  assert.doesNotMatch(r.text.split('\n').slice(0, 5).join('\n'), /ado/);
  assert.throws(() => LB.link(text, 'b-1', 42, LB_CFG, { line: 2 }), /at line 2 not found/);
});

// ---------------------------------------------------------------- migrate

const MIG_FILE = [
  '# Backlog', '',
  '## linked  <!-- id: b-1 -->', '- **status:** open', '- **ado:** #101', '',
  '## by-tag  <!-- id: b-2 -->', '- **status:** open', '- **tag:** feature', '',
  '## group  <!-- id: b-3 -->', '- **status:** in-progress', '- **tag:** feature', '',
  '## dup-a  <!-- id: b-4 -->', '- **status:** open', '- **tag:** bug', '',
  '## dup-b  <!-- id: b-4 -->', '- **status:** open', '- **tag:** bug', '',
  '## twins  <!-- id: b-5 -->', '- **status:** open', '- **tag:** feature', '',
  '## new-work  <!-- id: b-6 -->', '- **status:** done', '- **tag:** chore', '', 'What was done and why it mattered.', '', '---', '',
  '## odd-tag  <!-- id: b-7 -->', '- **status:** open', '- **tag:** idea', '',
  '## board-ahead  <!-- id: b-8 -->', '- **status:** open', '- **tag:** feature', '',
  '## file-ahead  <!-- id: b-9 -->', '- **status:** done', '- **tag:** feature', '',
].join('\n');

function migSetup() {
  const s = setup({ localBacklog: { path: 'backlog.md', ticketTags: ['{id}', 'bnk:{slug}'], migrateTags: ['{id}', 'imported', 'bnk:{slug}', 'tag:{tag}'] } });
  const tag = (id, ...tags) => { wi(s, id).tags = tags; };
  tag(103, 'b-2');
  tag(102, 'b-3'); tag(110, 'b-3');                     // Story 102 with child Task 110 → root 102
  tag(105, 'b-4', 'bnk:dup-a'); tag(113, 'b-4');        // dup id: only dup-a narrows; dup-b does not
  tag(114, 'b-5'); tag(116, 'b-5');                     // two unrelated roots, PBI vs Bug → PBI ranks first
  tag(112, 'b-8');                                      // Done on the board, open in the file
  tag(107, 'b-9');                                      // New on the board, done in the file
  return s;
}

test('migrate: links by tag, group root, strict duplicate ids, creates, drift', () => {
  const s = migSetup();
  const m = MIG.planMigration(MIG_FILE, s.snapshot.workItems, s.opts);
  assert.equal(m.items, 10);
  assert.deepEqual(m.alreadyLinked.map((x) => [x.id, x.adoId]), [['b-1', 101]]);
  assert.deepEqual(m.matched.map((x) => [x.slug, x.adoId]), [['by-tag', 103], ['group', 102], ['dup-a', 105], ['twins', 114], ['board-ahead', 112], ['file-ahead', 107]]);
  assert.match(m.matched[1].via, /group root of 2/);
  assert.match(m.matched[2].via, /bnk:dup-a/);
  assert.deepEqual(m.ambiguous.map((x) => x.slug), ['dup-b']);
  assert.deepEqual(m.blocked.map((x) => x.slug), ['odd-tag']);
  assert.deepEqual(m.boardAhead.map((x) => [x.slug, x.adoId]), [['linked', 101], ['dup-a', 105], ['twins', 114], ['board-ahead', 112]]);

  const creates = m.plan.actions.filter((a) => a.type === 'create_work_item');
  assert.equal(creates.length, 1);
  const c = creates[0].payload;
  assert.equal(c.type, 'Task');
  assert.equal(c.state, 'Done');
  assert.equal(c.fields['System.Title'], 'New work');
  assert.equal(c.fields['System.Tags'], 'b-6; imported; bnk:new-work; tag:chore');
  assert.match(c.fields['System.Description'], /What was done and why it mattered\./);
  assert.doesNotMatch(c.fields['System.Description'], /---|status/);
  assert.match(c.fields['System.Description'], /Imported from backlog\.md item b-6 \(new-work\)/);
  assert.equal(m.createFor.get(creates[0].idempotencyKey).slug, 'new-work');

  const moves = m.plan.actions.filter((a) => a.type === 'update_state').map((a) => [a.workItemId, a.payload.to]);
  assert.deepEqual(moves, [[107, 'Done']], 'file ahead → move forward; board ahead → never moved back');
  assert.equal(m.plan.module, 'local-backlog-migrate');

  const txt = MIG.renderMigration(m, { path: 'backlog.md', links: { status: 'dry-run', count: 7 } });
  assert.match(txt, /10 item\(s\): 1 already linked, 6 matched/);
  assert.match(txt, /Ambiguous/);
  assert.match(txt, /Would write 7/);
});

test('migrate: requireParent applies (refuse holds the item back, warn adds evidence)', () => {
  const s = migSetup();
  const lone = '## lone  <!-- id: b-88 -->\n- **status:** open\n- **tag:** chore\n\nRotate the signing keys before they expire next month.\n';
  const strict = { ...s.opts, config: { ...s.opts.config, workItems: { ...s.opts.config.workItems, requireParent: ['Task'], parentRule: 'refuse' } } };
  const held = MIG.planMigration(lone, s.snapshot.workItems, strict);
  assert.equal(held.plan.actions.filter((a) => a.type === 'create_work_item').length, 0);
  assert.match(held.blocked.map((b) => b.reason).join('\n'), /Task needs a parent of type .*; create it with sage item add --parent <id>/);
  const warn = { ...strict, config: { ...strict.config, workItems: { ...strict.config.workItems, parentRule: 'warn' } } };
  const created = MIG.planMigration(lone, s.snapshot.workItems, warn).plan.actions.filter((a) => a.type === 'create_work_item');
  assert.equal(created.length, 1);
  assert.match(created[0].evidence.join('\n'), /warning: Task needs a parent of type .*; add the parent after the create/);
});

test('migrate: a ticket claimed by two items is ambiguous; dropped needs the temporary policy', () => {
  const s = migSetup();
  const text = ['## a  <!-- id: b-2 -->', '- **status:** open', '', '## b  <!-- id: b-2x -->', '- **status:** dropped', '- **tag:** feature', ''].join('\n');
  wi(s, 103).tags = ['b-2', 'b-2x'];
  const m = MIG.planMigration(text, s.snapshot.workItems, s.opts);
  assert.equal(m.matched.length, 0);
  assert.deepEqual(m.ambiguous.map((x) => x.slug).sort(), ['a', 'b']);

  const lone = '## gone  <!-- id: b-77 -->\n- **status:** dropped\n- **tag:** feature\n\nAn idea we had once and later dropped for good.\n';
  const held = MIG.planMigration(lone, s.snapshot.workItems, s.opts);
  assert.equal(held.plan.actions.length, 0);
  assert.match(held.plan.skipped[0].reason, /neverTransitionTo/);
  assert.match(MIG.renderMigration(held, { path: 'backlog.md' }), /0 to create \(\+1 held back/);
  const temp = deepMerge(s.policies, { protected: { allowTransitionTo: { 'local-backlog-migrate': ['Removed'] } } });
  const ok = MIG.planMigration(lone, s.snapshot.workItems, { ...s.opts, policies: temp });
  assert.equal(ok.plan.actions[0].payload.state, 'Removed');
});

test('doctor: warns about duplicate local ids only when ticketTags cannot tell them apart', () => {
  const { duplicateIdWarning } = require('../scripts/lib/doctor');
  const lb = (ticketTags) => ({ ...LB_CFG, path: 'backlog.md', ticketTags });
  assert.match(duplicateIdWarning(MIG_FILE, lb(['{id}'])), /1 id\(s\) occur more than once in backlog\.md \(for example b-4\)/);
  assert.equal(duplicateIdWarning(MIG_FILE, lb(['{id}', 'bnk:{slug}'])), null);
  assert.equal(duplicateIdWarning(MIG_FILE.replace('## dup-b  <!-- id: b-4 -->', '## dup-b  <!-- id: b-40 -->'), lb(['{id}'])), null);
});

test('migrate: a create without a target state says it stays in the initial state', () => {
  const s = migSetup();
  const m = MIG.planMigration(MIG_FILE, s.snapshot.workItems, s.opts);
  const txt = MIG.renderMigration(m, { path: 'backlog.md' });
  const creates = m.plan.actions.filter((a) => a.type === 'create_work_item');
  assert.ok(creates.length > 0);
  for (const a of creates) {
    const line = txt.split('\n').find((l) => l.startsWith(`- ${a.id}: create `));
    assert.match(line, a.payload.state ? new RegExp(`, then ${a.payload.state} — `) : /, stays in the initial state — /);
  }
});

test('migrate: writeLinks bottom-up, then a re-run sees every item as linked', () => {
  const s = migSetup();
  const m = MIG.planMigration(MIG_FILE, s.snapshot.workItems, s.opts);
  const links = [...m.matched.map((x) => ({ id: x.id, line: x.line, adoId: x.adoId })), { id: 'b-6', line: m.plan.actions.length && [...m.createFor.values()][0].line, adoId: 500 }];
  const w = MIG.writeLinks(MIG_FILE, links, s.config.localBacklog);
  assert.equal(w.written.length, 7);
  assert.equal(w.failed.length, 0);
  const again = MIG.planMigration(w.text, s.snapshot.workItems, s.opts);
  assert.equal(again.alreadyLinked.length, 8);
  assert.equal(again.matched.length, 0);
  assert.equal(again.plan.actions.filter((a) => a.type === 'create_work_item').length, 0);
  assert.equal(MIG.writeLinks(w.text, links, s.config.localBacklog).written.length, 0, 'idempotent');
  assert.equal(MIG.planMigration(MIG_FILE, s.snapshot.workItems, { ...s.opts, onlyId: 'b-6' }).items, 1);
});

test('migrate: the title line wins over the slug title', () => {
  const s = setup();
  const text = [
    '## wmc-only-billing  <!-- id: b-90 -->', '- **title:** Bill only the work that was measured and approved', '- **tag:** feature',
    '- **status:** open', '', 'A body that is long enough for the description minimum.', '',
    '## e2e-own-database  <!-- id: b-91 -->', '- **tag:** feature', '- **status:** open', '',
    'Another body that is long enough for the description minimum.', '',
  ].join('\n');
  const items = LB.parse(text, s.config.localBacklog);
  assert.equal(items[0].title, 'Bill only the work that was measured and approved');
  assert.equal(items[1].title, null);
  const creates = MIG.planMigration(text, s.snapshot.workItems, s.opts).plan.actions.filter((a) => a.type === 'create_work_item');
  assert.deepEqual(creates.map((a) => a.payload.fields['System.Title']), ['Bill only the work that was measured and approved', 'E2e own database']);
  assert.doesNotMatch(creates[0].payload.fields['System.Description'], /title:/, 'the title line stays out of the description');
});

test('migrate: titleFromSlug and itemBody', () => {
  assert.equal(MIG.titleFromSlug('solution-spec_open--questions'), 'Solution spec open questions');
  assert.equal(MIG.titleFromSlug(''), '');
  const lines = ['## x  <!-- id: b-1 -->', '- **status:** open', '- **tag:** bug', '', 'Line one.', '<!-- note -->', 'Line two.', '', '***', ''];
  assert.equal(MIG.itemBody(lines, { line: 1, endLine: 10 }), 'Line one.\nLine two.');
});

// ---------------------------------------------------------------- CLI

function cliDir(snapshotEdit) {
  const dir = H.tmpDir('sage-capture-cli-');
  const cfg = fs.readFileSync(H.CONFIG, 'utf8') + [
    '', 'capture:', '  typeByTag:', '    feature: Product Backlog Item', '    chore: Task', '  tags:', '    - "{tag}"',
    'localBacklog:', '  path: backlog.md', '  ticketTags:', '    - "{id}"', '  migrateTags:', '    - "{id}"', '    - imported', '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'cfg.yaml'), cfg);
  const snap = H.snapshot();
  if (snapshotEdit) snapshotEdit(snap);
  fs.writeFileSync(path.join(dir, 'snap.json'), JSON.stringify(snap));
  const base = ['--config', path.join(dir, 'cfg.yaml'), '--repo', dir, '--snapshot', path.join(dir, 'snap.json'), '--now', H.NOW.toISOString()];
  return { dir, base };
}

test('cli: item add refuses a likely duplicate; item drop previews; item find lists candidates', () => {
  const { dir, base } = cliDir();
  const dup = sage(['item', 'add', ...base, '--tag', 'feature', '--title', 'Add password reset via email link', '--description', 'Users reset their password from an emailed link.'], dir);
  assert.equal(dup.status, 1, dup.stderr);
  assert.match(dup.stdout, /Stopped:.*#101/);
  const forced = sage(['item', 'add', ...base, '--tag', 'feature', '--title', 'Add password reset via email link', '--description', 'Users reset their password from an emailed link.', '--force', '--format', 'json'], dir);
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(JSON.parse(forced.stdout).plan.actions[0].type, 'create_work_item');
  const drop = sage(['item', 'drop', ...base, '--id', '107', '--reason', 'Not needed any more.'], dir);
  assert.equal(drop.status, 0, drop.stderr);
  assert.match(drop.stdout, /waiting for approval/);
  const noReason = sage(['item', 'drop', ...base, '--id', '107'], dir);
  assert.equal(noReason.status, 1);
  assert.match(noReason.stderr, /--reason/);
  const find = sage(['item', 'find', ...base, '--text', 'password reset email'], dir);
  assert.equal(find.status, 0, find.stderr);
  assert.match(find.stdout, /#10[19]/);
  assert.equal(sage(['item', 'nope', ...base], dir).status, 1);
});

test('cli: item find --parent lists the open children only; with --text it ranks them', () => {
  const { dir, base } = cliDir();
  const kids = sage(['item', 'find', ...base, '--parent', '20', '--format', 'json'], dir);
  assert.equal(kids.status, 0, kids.stderr);
  const ids = JSON.parse(kids.stdout).candidates.map((c) => c.id);
  assert.ok(ids.includes(101) && ids.includes(111), ids.join(','));
  for (const gone of [104, 112, 115, 110, 117]) assert.ok(!ids.includes(gone), `#${gone} must not be listed`);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
  const md = sage(['item', 'find', ...base, '--parent', '20'], dir);
  assert.match(md.stdout, /## Open children of #20/);
  assert.doesNotMatch(md.stdout, /word overlap/);
  const ranked = sage(['item', 'find', ...base, '--parent', '102', '--text', 'avatar storage migration', '--format', 'json'], dir);
  assert.equal(ranked.status, 0, ranked.stderr);
  assert.deepEqual(JSON.parse(ranked.stdout).candidates.map((c) => c.id), [110]);
  const none = sage(['item', 'find', ...base, '--parent', '110'], dir);
  assert.match(none.stdout, /#110 has no open children/);
  const neither = sage(['item', 'find', ...base], dir);
  assert.equal(neither.status, 1);
  assert.match(neither.stderr, /--text .* or --parent/);
  // A missing parent is an error, not "no children".
  const typo = sage(['item', 'find', ...base, '--parent', '99999'], dir);
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /not found: #99999/);
  // A finished parent warns.
  const done = sage(['item', 'find', ...base, '--parent', '104'], dir);
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /Heads up:.*#104 .* is Done/);
  // --wi-type keeps one type (case-insensitive).
  const bugs = sage(['item', 'find', ...base, '--parent', '20', '--wi-type', 'bug', '--format', 'json'], dir);
  assert.equal(bugs.status, 0, bugs.stderr);
  assert.deepEqual(JSON.parse(bugs.stdout).candidates.map((c) => c.id), [106, 116]);
  assert.match(sage(['item', 'find', ...base, '--parent', '20', '--wi-type', 'Epic'], dir).stdout, /#20 has no open Epic children/);
});

test('cli: --repo <path> reads <path>/.sage/config.yaml, not the one in the current directory', () => {
  const { dir, base } = cliDir();
  fs.mkdirSync(path.join(dir, '.sage'));
  fs.copyFileSync(path.join(dir, 'cfg.yaml'), path.join(dir, '.sage', 'config.yaml'));
  const elsewhere = H.tmpDir('sage-capture-cwd-');
  const noConfig = base.filter((a, i) => a !== '--config' && base[i - 1] !== '--config');
  const r = sage(['item', 'find', ...noConfig, '--parent', '20', '--format', 'json'], elsewhere);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(JSON.parse(r.stdout).candidates.some((c) => c.id === 101));
  // The --repo config also beats $SAGE_CONFIG (here: a config with no Azure DevOps settings).
  const bare = path.join(elsewhere, 'bare.yaml');
  fs.writeFileSync(bare, 'auth:\n  method: azure-cli\n');
  const env = { ...process.env, SAGE_CONFIG: bare };
  const withEnv = spawnSync(process.execPath, [SAGE, 'item', 'find', ...noConfig, '--parent', '20'], { cwd: elsewhere, encoding: 'utf8', env });
  assert.equal(withEnv.status, 0, withEnv.stderr);
});

test('cli: --repo without a config of its own falls back to the config in the current directory', () => {
  const { dir, base } = cliDir();
  fs.mkdirSync(path.join(dir, '.sage'));
  fs.copyFileSync(path.join(dir, 'cfg.yaml'), path.join(dir, '.sage', 'config.yaml'));
  const worktree = H.tmpDir('sage-capture-wt-');
  const noConfig = base.filter((a, i) => a !== '--config' && base[i - 1] !== '--config').map((a) => (a === dir ? worktree : a));
  const r = sage(['item', 'find', ...noConfig, '--snapshot', path.join(dir, 'snap.json'), '--parent', '20'], dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /#101/);
});

test('cli: local-backlog --migrate dry-runs, then links and creates with --execute', () => {
  const { dir, base } = cliDir((snap) => { snap.workItems.find((w) => w.id === 103).tags = ['b-2']; });
  const file = path.join(dir, 'backlog.md');
  const text = ['## by-tag  <!-- id: b-2 -->', '- **status:** open', '- **tag:** feature', '',
    '## new-work  <!-- id: b-6 -->', '- **status:** open', '- **tag:** chore', '', 'A body that explains the work in enough words.', ''].join('\n');
  fs.writeFileSync(file, text);
  const dry = sage(['local-backlog', '--migrate', ...base], dir);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /b-2 by-tag \(line 1\) → #103/);
  assert.match(dry.stdout, /Would write 2/);
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'a dry run writes nothing');
  const run = sage(['local-backlog', '--migrate', ...base, '--approve', 'all', '--execute', '--format', 'json'], dir);
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);
  assert.equal(out.execution.results[0].status, 'applied');
  assert.equal(out.links.written.length, 2);
  const after = fs.readFileSync(file, 'utf8');
  assert.match(after, /by-tag[\s\S]*- \*\*ado:\*\* #103/);
  assert.match(after, new RegExp(`new-work[\\s\\S]*- \\*\\*ado:\\*\\* #${out.execution.results[0].createdId}`));
  assert.equal(sage(['local-backlog', '--migrate', '--sync', ...base], dir).status, 1);
});

// ---------------------------------------------------------------- review fixes (1.5.0)

test('mock: a comment or a link adds a revision, so a move planned before it fails on rev drift', async () => {
  const s = setup();
  const ev = ['x'];
  const comment = makeAction({ type: 'add_comment', workItemId: 107, payload: { html: '<p>first</p>' }, evidence: ev, confidence: 1, reason: 'r' });
  const move = makeAction({ type: 'update_state', workItemId: 107, payload: { from: 'New', to: 'Done', expectedRev: 3 }, evidence: ev, confidence: 1, reason: 'r' });
  const wrongOrder = { module: 'backlog-done', actions: [{ ...comment, id: 'A-001' }, { ...move, id: 'A-002' }], skipped: [] };
  const r = await run(s, wrongOrder);
  assert.equal(r.results[0].status, 'applied');
  assert.notEqual(r.results[1].status, 'applied', 'the comment bumped rev 3 → 4');
  await s.adapter.addRelation(108, 'related', 109);
  assert.equal(live(s, 108).rev, 4);
  assert.equal(live(s, 109).rev, 4, 'the target gets the reverse link');
});

test('item done / drop / merge: every action applies on the mock with rev bumps', async () => {
  const s = setup();
  const done = CAP.buildDonePlan(wi(s, 107), 'Retention set to 90 days.', s.opts);
  assert.deepEqual((await run(s, done.plan)).results.map((x) => x.status), ['applied', 'applied']);
  const drop = CAP.buildDropPlan(wi(s, 108), 'Covered by the platform policy.', s.opts);
  assert.deepEqual((await run(s, drop.plan)).results.map((x) => x.status), ['applied', 'applied']);
  const m = CAP.buildMergePlan(wi(s, 101), [wi(s, 109), wi(s, 103)], s.opts);
  const r = await run(s, m.plan);
  assert.ok(r.results.every((x) => x.status === 'applied'), JSON.stringify(r.results));
  assert.deepEqual([107, 108, 109, 103].map((id) => live(s, id).state), ['Done', 'Removed', 'Removed', 'Removed']);
});

test('item add --extend: refused for a finished or removed ticket', () => {
  const s = setup();
  const r = CAP.buildAddPlan({ extendId: 104, extendItem: wi(s, 104), title: 'More', description: 'More detail' }, s.opts);
  assert.match(r.refused, /already finished.*--related 104/);
  assert.ok(CAP.buildAddPlan({ extendId: 103, extendItem: wi(s, 103), title: 'More', description: 'More detail' }, s.opts).plan);
});

test('fitHtml: never splits an entity; a merge of 25 tickets stays under maxCommentLength', () => {
  for (const room of [20, 33, 50, 101]) {
    const out = CAP.fitHtml(`<p>${'a &amp; b &lt; '.repeat(40)}</p>`, room);
    assert.ok(out.length <= room, `${out.length} > ${room}`);
    assert.doesNotMatch(out, /&(?!amp;|lt;|gt;|quot;|#39;)/, out);
  }
  assert.equal(CAP.fitHtml('<p>one</p><p>two</p>', 12), '<p>one</p>', 'whole paragraphs first');
  const s = setup();
  const folded = Array.from({ length: 25 }, (_, i) => ({ id: 500 + i, rev: 1, type: 'Product Backlog Item', state: 'New', title: `Ticket ${i}`, description: `<p>${'Long text & more. '.repeat(40)}</p>` }));
  const m = CAP.buildMergePlan(wi(s, 101), folded, s.opts);
  const keep = [...m.plan.actions, ...m.plan.skipped.map((x) => x.action)].find((a) => a.type === 'add_comment' && a.workItemId === 101);
  const max = s.policies.limits.maxCommentLength || 4000;
  assert.ok(keep.payload.html.length <= max, `${keep.payload.html.length} > ${max}`);
  for (let i = 0; i < 25; i++) assert.match(keep.payload.html, new RegExp(`#${500 + i} Ticket ${i}`));
  assert.ok(m.warnings.some((w) => /was cut/.test(w)));
});

test('listProjectItems: capped flag and warning', async () => {
  const s = setup();
  const some = await CAP.listProjectItems(s.adapter, { top: 3 });
  assert.equal(some.length, 3);
  assert.equal(some.capped, true);
  assert.equal((await CAP.listProjectItems(s.adapter)).capped, false);
  assert.match(CAP.capWarning(3), /only the newest 3/);
});

test('migrate: done honours qaSignOff; a short description blocks a create', () => {
  const s = migSetup();
  s.config.workItems.transitions = { ...(s.config.workItems.transitions || {}), qaSignOff: true };
  const m = MIG.planMigration(MIG_FILE, s.snapshot.workItems, s.opts);
  const blocked = Object.fromEntries(m.blocked.map((x) => [x.slug, x.reason]));
  assert.match(blocked['new-work'], /QA moves/, 'no hand-off state → blocked, never straight to Done');
  assert.match(blocked['file-ahead'], /QA moves/);
  assert.equal(m.plan.actions.length, 0);

  const short = MIG.planMigration('## tiny  <!-- id: b-50 -->\n- **status:** open\n- **tag:** feature\n\nToo short.\n', s.snapshot.workItems, s.opts);
  assert.match(short.blocked[0].reason, /only 10 characters of description \(minimum 30\)/);
  assert.equal(short.plan.actions.length, 0);
});

test('config: ticketTags defaults to {id}; a user allowTransitionTo replaces the default map', () => {
  const { loadConfig } = require('../scripts/lib/config');
  const dir = H.tmpDir('sage-capture-cfg-');
  fs.writeFileSync(path.join(dir, 'config.yaml'), 'policiesFile: pol.yaml\n');
  fs.writeFileSync(path.join(dir, 'pol.yaml'), ['protected:', '  allowTransitionTo:', '    local-backlog-migrate:', '      - Removed', ''].join('\n'));
  const loaded = loadConfig({ configPath: path.join(dir, 'config.yaml') });
  assert.deepEqual(loaded.config.localBacklog.ticketTags, ['{id}']);
  assert.deepEqual(loaded.policies.protected.allowTransitionTo, { 'local-backlog-migrate': ['Removed'] });
  assert.equal(isProtectedTarget('Removed', 'backlog-drop', loaded.policies), true);
  assert.deepEqual(loaded.policies.protected.neverTransitionTo, H.ctx().policies.protected.neverTransitionTo);
});

test('cli: apply never uses a policy exception from the plan file', () => {
  const { dir, base } = cliDir();
  const planFile = path.join(dir, 'drop.json');
  const drop = sage(['item', 'drop', ...base, '--id', '107', '--reason', 'Not needed any more.', '--plan-out', planFile], dir);
  assert.equal(drop.status, 0, drop.stderr);
  const r = sage(['apply', '--plan', planFile, '--approve', 'all', '--execute', '--config', path.join(dir, 'cfg.yaml'), '--snapshot', path.join(dir, 'snap.json'), '--now', H.NOW.toISOString()], dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /apply ignores the protected\.allowTransitionTo exception for backlog-drop/);
  assert.match(r.stdout, /neverTransitionTo/);
});

test('cli: migrate --execute without "links" writes only the links of created tickets', () => {
  const { dir, base } = cliDir((snap) => { snap.workItems.find((w) => w.id === 103).tags = ['b-2']; });
  const file = path.join(dir, 'backlog.md');
  fs.writeFileSync(file, ['## by-tag  <!-- id: b-2 -->', '- **status:** open', '- **tag:** feature', '',
    '## new-work  <!-- id: b-6 -->', '- **status:** open', '- **tag:** chore', '', 'A body that explains the work in enough words.', ''].join('\n'));
  const dry = JSON.parse(sage(['local-backlog', '--migrate', ...base, '--format', 'json'], dir).stdout);
  const createId = dry.plan.actions.find((a) => a.type === 'create_work_item').id;
  const first = sage(['local-backlog', '--migrate', ...base, '--approve', createId, '--execute', '--format', 'json'], dir);
  assert.equal(first.status, 0, first.stderr);
  const out = JSON.parse(first.stdout);
  assert.deepEqual(out.links.written.map((l) => l.id), ['b-6']);
  assert.equal(out.links.held, 1);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /#103/);
  const second = JSON.parse(sage(['local-backlog', '--migrate', ...base, '--approve', 'links', '--execute', '--format', 'json'], dir).stdout);
  assert.deepEqual(second.links.written.map((l) => [l.id, l.adoId]), [['b-2', 103]]);
  assert.match(fs.readFileSync(file, 'utf8'), /by-tag[\s\S]*- \*\*ado:\*\* #103/);
});

test('item add: --ac goes in the AC field of a requirement type, with no warning', () => {
  const s = setup();
  const { plan, warnings } = CAP.buildAddPlan({ tag: 'feature', title: 'Bulk export', description: 'Export many accounts at once so support saves time.', acceptanceCriteria: 'Export works' }, s.opts);
  assert.match(plan.actions[0].payload.fields['Microsoft.VSTS.Common.AcceptanceCriteria'], /Export works/);
  assert.ok(!warnings.some((w) => /no acceptance criteria/.test(w)));
});

test('item add: --ac not in Given/When/Then gets a warning when the team uses that form (as start --new)', () => {
  const s = setup({ quality: { acceptanceCriteriaFormat: 'gherkin' } });
  const d = { tag: 'feature', title: 'Bulk export', description: 'Export many accounts at once so support saves time.' };
  const free = CAP.buildAddPlan({ ...d, acceptanceCriteria: 'Export works' }, s.opts);
  assert.ok(free.warnings.some((w) => /Given <context>, when <action>, then <outcome>/.test(w)), JSON.stringify(free.warnings));
  const gherkin = CAP.buildAddPlan({ ...d, acceptanceCriteria: 'Given 2 accounts, when I export, then the file has 2 rows' }, s.opts);
  assert.ok(!gherkin.warnings.some((w) => /Given <context>/.test(w)));
  const task = CAP.buildAddPlan({ ...d, tag: null, wiType: 'Task', acceptanceCriteria: 'Export works' }, s.opts);
  assert.ok(task.warnings.some((w) => /Given <context>/.test(w)));
});

test('item add: a requirement type with no --ac gets a warning', () => {
  const s = setup();
  const { warnings } = CAP.buildAddPlan({ tag: 'feature', title: 'Bulk export', description: 'Export many accounts at once so support saves time.' }, s.opts);
  assert.ok(warnings.some((w) => /no acceptance criteria/.test(w)));
});

test('item add: --ac on a non-requirement type goes under "Done when:" in the description', () => {
  const s = setup();
  const { plan } = CAP.buildAddPlan({ wiType: 'Task', title: 'Bulk export', description: 'Export many accounts at once so support saves time.', acceptanceCriteria: 'Export works' }, s.opts);
  const f = plan.actions[0].payload.fields;
  assert.match(f['System.Description'], /Done when:.*Export works/);
  assert.equal(f['Microsoft.VSTS.Common.AcceptanceCriteria'], undefined);
});

test('item add: a Task under a User Story with empty AC gets a warning; a story with AC, or a story under a Feature, does not', () => {
  const s = setup();
  const d = { wiType: 'Task', title: 'Write the export tests', description: 'Cover the happy path and an empty export in unit tests.' };
  const empty = CAP.buildAddPlan({ ...d, parentId: 7, parentItem: { id: 7, type: 'User Story', state: 'Active', acceptanceCriteria: '<div> </div>' } }, s.opts);
  assert.ok(empty.plan, 'a warning, not a refusal');
  assert.match(empty.warnings.join('\n'), /parent #7 \(User Story\) has no acceptance criteria, so this Task has no "done" to work to/);
  const filled = CAP.buildAddPlan({ ...d, parentId: 7, parentItem: { id: 7, type: 'User Story', state: 'Active', acceptanceCriteria: '<p>Export works</p>' } }, s.opts);
  assert.doesNotMatch(filled.warnings.join('\n'), /has no acceptance criteria/);
  const story = CAP.buildAddPlan({ tag: 'feature', title: 'Bulk export', description: d.description, acceptanceCriteria: 'Export works',
    parentId: 8, parentItem: { id: 8, type: 'Feature', state: 'Active', acceptanceCriteria: '' } }, s.opts);
  assert.doesNotMatch(story.warnings.join('\n'), /has no acceptance criteria/);
});
