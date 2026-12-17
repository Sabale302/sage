'use strict';
/**
 * "Start work": pick up a ticket (or create one), then get the board and the local repo ready:
 *   - assign it to me if nobody has it (or --take), put it in the current sprint
 *   - move it to the process's "started" state (never a guessed state name)
 *   - leave a short "work started" comment, only if startWork.comment is true (off by default)
 *   - create/switch the local branch  <dev>/<type>/<id>-<slug>  (never pushes)
 * Board changes go through lib/plan + lib/execute like every other SAGE write, so dry-run,
 * read-only mode, approval, drift checks and the action log all still apply.
 */
const { makeAction } = require('./analyze/findings');
const { buildPlan } = require('./plan');
const { executePlan } = require('./execute');
const states = require('./states');
const conventional = require('./conventional');
const gitBranch = require('./git-branch');
const { escapeHtml, isBlank, textSimilarity } = require('./util');
const { acFormatProblem } = require('./quality');
const { renderBody, DESCRIPTION_FIELD } = require('./body-template');
const { parentProblem, parentStateProblem, parentRefuses, parentAcProblem } = require('./hierarchy');
const localBacklog = require('./local-backlog');
const fs = require('fs');
const path = require('path');

/**
 * Link the ticket to an item in the local backlog file (config.localBacklog.path). Local file only.
 * @returns {{status: 'dry-run'|'linked'|'unchanged'|'failed', file, localId, adoId, previous?, detail}}
 */
function linkLocalBacklog(config, repoPath, localId, adoId, execute) {
  const lb = config.localBacklog || {};
  const base = { file: lb.path || null, localId, adoId };
  if (!lb.path) return { ...base, status: 'failed', detail: 'localBacklog.path is not set in the config' };
  const file = path.resolve(repoPath, lb.path);
  try {
    const text = fs.readFileSync(file, 'utf8');
    const r = localBacklog.link(text, localId, adoId, lb);
    if (!r.changed) return { ...base, status: 'unchanged', detail: `${localId} is already linked to #${adoId}` };
    if (!execute) return { ...base, status: 'dry-run', previous: r.previous, detail: `would link ${localId} to #${adoId} in ${lb.path}` };
    fs.writeFileSync(file, r.text);
    return { ...base, status: 'linked', previous: r.previous, detail: `linked ${localId} to #${adoId} in ${lb.path}${r.previous ? ` (was #${r.previous})` : ''}` };
  } catch (e) {
    return { ...base, status: 'failed', detail: e.message };
  }
}

/** Policies with policies.startWork.approval layered over policies.approval.actions. */
function startWorkPolicies(policies) {
  const sw = (policies.startWork && policies.startWork.approval) || {};
  const ap = policies.approval || {};
  return { ...policies, approval: { ...ap, actions: { ...(ap.actions || {}), ...sw } } };
}

const sameName = (a, b) => Boolean(a && b) && displayOf(a).toLowerCase() === displayOf(b).toLowerCase();
/** "Name <account>" -> "Name". */
function displayOf(s) {
  return String(s || '').replace(/\s*<[^>]*>\s*$/, '').trim();
}

/** Who I am, the current sprint, and a snapshot-like object for state lookups. */
async function gatherContext({ adapter, snapshot = {}, as = null }) {
  let me = null;
  if (as) me = { displayName: as, uniqueName: null };
  else if (typeof adapter.getMe === 'function') me = await adapter.getMe().catch(() => null);
  let iteration = null;
  if (typeof adapter.getCurrentIteration === 'function') iteration = await adapter.getCurrentIteration().catch(() => null);
  if (!iteration && snapshot.sprint) iteration = snapshot.sprint;
  const snap = { meta: snapshot.meta || {}, processStates: { ...(snapshot.processStates || {}) } };
  return { adapter, me, iteration, snap };
}

/** Make sure the process states for a work-item type are known (so state changes are never guesses). */
async function ensureStates(ctx, type) {
  if (ctx.snap.processStates[type] && ctx.snap.processStates[type].length) return;
  if (typeof ctx.adapter.getWorkItemTypeStates !== 'function') return;
  try {
    ctx.snap.processStates[type] = await ctx.adapter.getWorkItemTypeStates(type);
  } catch {
    /* unknown: targetState() will refuse to pick a state */
  }
}

/** My open tickets (Proposed / In progress), in the current sprint when there is one. */
async function listMyOpenItems(ctx, config, { allSprints = false } = {}) {
  if (typeof ctx.adapter.listMyItemIds !== 'function') return [];
  const path = !allSprints && ctx.iteration ? ctx.iteration.path : null;
  const ids = await ctx.adapter.listMyItemIds(path, { asName: ctx.me && ctx.me.displayName });
  return openOnly(ids.length ? await ctx.adapter.getWorkItems(ids) : [], ctx, config);
}

async function openOnly(items, ctx, config) {
  for (const t of new Set(items.map((w) => w.type))) await ensureStates(ctx, t);
  return items.filter((w) => states.isOpen(w, ctx.snap, config));
}

/** Open tickets to compare a new title against: mine (any sprint) plus everything in the current sprint. */
async function duplicateCandidates(ctx, config, snapshot) {
  const byId = new Map();
  for (const w of await listMyOpenItems(ctx, config, { allSprints: true }).catch(() => [])) byId.set(w.id, w);
  let sprintItems = [];
  if (ctx.iteration && ctx.iteration.id && typeof ctx.adapter.getIterationWorkItemIds === 'function') {
    const ids = await ctx.adapter.getIterationWorkItemIds(ctx.iteration.id).catch(() => []);
    sprintItems = ids.length ? await ctx.adapter.getWorkItems(ids).catch(() => []) : [];
  } else if (snapshot && snapshot.workItems) sprintItems = snapshot.workItems;
  for (const w of await openOnly(sprintItems, ctx, config)) byId.set(w.id, w);
  return [...byId.values()];
}

function inSprint(wi, iteration) {
  if (!iteration || !iteration.path) return true;
  const p = String(wi.iterationPath || '');
  return p === iteration.path || p.startsWith(`${iteration.path}\\`);
}

function isBlocked(wi, config) {
  const tags = (config.workItems && config.workItems.blockedTags) || [];
  return wi.blocked === true || (wi.tags || []).some((t) => tags.includes(t));
}

/**
 * Is this ticket OK to start? Returns {refuse: string|null, warnings: string[]} in plain language.
 */
function assess(wi, ctx, config, { take = false } = {}) {
  const warnings = [];
  const cat = states.categoryOf(wi.state, wi.type, ctx.snap, config);
  if (cat === 'Completed' || cat === 'Resolved') {
    return { refuse: `#${wi.id} is already finished ("${wi.state}"). Create a follow-up ticket instead of reopening it.`, warnings };
  }
  if (cat === 'Removed') return { refuse: `#${wi.id} was removed ("${wi.state}"). Pick another ticket or create a new one.`, warnings };
  if (wi.assignedTo && ctx.me && !sameName(wi.assignedTo, ctx.me.displayName) && !take) {
    return { refuse: `#${wi.id} belongs to ${displayOf(wi.assignedTo)}. Check with them first, or pass --take to take it over.`, warnings };
  }
  if (wi.assignedTo && ctx.me && !sameName(wi.assignedTo, ctx.me.displayName) && take) {
    warnings.push(`taking #${wi.id} over from ${displayOf(wi.assignedTo)} — let them know`);
  }
  if (isBlocked(wi, config)) warnings.push(`#${wi.id} is marked as blocked — make sure the blocker is cleared before you start`);
  const types = (config.workItems && config.workItems.types) || {};
  const isRequirement = (types.requirement || []).includes(wi.type);
  if (isRequirement && isBlank(wi.acceptanceCriteria)) warnings.push(`#${wi.id} has no acceptance criteria — agree on "what done looks like" before starting`);
  const isTask = (types.task || []).includes(wi.type);
  const noEstimate = isTask ? wi.remainingWork == null && wi.originalEstimate == null : isRequirement && wi.storyPoints == null;
  if (noEstimate) warnings.push(`#${wi.id} has no estimate yet`);
  return { refuse: null, warnings };
}

/** The value written to System.AssignedTo for me. */
function assignValue(me) {
  return me.uniqueName ? `${me.displayName || me.uniqueName} <${me.uniqueName}>` : me.displayName;
}

/** Board actions (as a plan) for starting work on an existing ticket. */
function buildStartPlan(wi, ctx, { config, policies, branch, parents = [], take = false, noSprint = false, noComment = false, now = new Date() }) {
  const sw = config.startWork || {};
  const warnings = [];
  const actions = [];
  const ev = [`work item #${wi.id} (${wi.type}, "${wi.state}")`];

  const cat = states.categoryOf(wi.state, wi.type, ctx.snap, config);
  if (cat === 'Proposed') {
    const t = states.targetState('workStarted', wi.type, ctx.snap, config);
    if (t.state) {
      actions.push(makeAction({ type: 'update_state', workItemId: wi.id, payload: { from: wi.state, to: t.state, expectedRev: wi.rev }, evidence: ev, confidence: 1, reason: 'work is starting' }));
    } else warnings.push(`could not tell which state means "started" for ${wi.type} (${t.reason}); state left as "${wi.state}"`);
  }
  for (const p of parents) {
    // Start only a parent that is unassigned or mine: a parent of another person is theirs to move.
    if (p.assignedTo && !(ctx.me && sameName(p.assignedTo, ctx.me.displayName))) {
      warnings.push(`parent #${p.id} belongs to ${displayOf(p.assignedTo)}; state left as "${p.state}" (ask them to move it)`);
      continue;
    }
    const t = states.targetState('workStarted', p.type, ctx.snap, config);
    const pev = [`parent #${p.id} (${p.type}, "${p.state}") of #${wi.id}`];
    if (t.state) {
      actions.push(makeAction({ type: 'update_state', workItemId: p.id, payload: { from: p.state, to: t.state, expectedRev: p.rev }, evidence: pev, confidence: 1, reason: `parent #${p.id} starts: work started under it` }));
    } else warnings.push(`could not tell which state means "started" for ${p.type} (${t.reason}); parent #${p.id} left as "${p.state}"`);
  }

  const fields = {};
  const needsAssign = !wi.assignedTo || (take && !(ctx.me && sameName(wi.assignedTo, ctx.me.displayName)));
  if (needsAssign) {
    if (ctx.me && (ctx.me.displayName || ctx.me.uniqueName)) fields['System.AssignedTo'] = assignValue(ctx.me);
    else warnings.push('could not tell who you are, so the ticket was not assigned (pass --as "<your name>")');
  }
  if (sw.moveToCurrentSprint !== false && !noSprint && ctx.iteration && ctx.iteration.path && !inSprint(wi, ctx.iteration)) {
    fields['System.IterationPath'] = ctx.iteration.path;
  }
  if (Object.keys(fields).length) {
    // No expectedRev: the state change above bumps the revision; the executor re-reads before writing.
    actions.push(makeAction({ type: 'update_fields', workItemId: wi.id, payload: { fields }, evidence: ev, confidence: 1, reason: 'assign and/or move into the current sprint' }));
  }

  if (sw.comment === true && !noComment) {
    const html = branch ? `<p>Work started on branch <code>${escapeHtml(branch)}</code>.</p>` : '<p>Work started.</p>';
    actions.push(makeAction({ type: 'add_comment', workItemId: wi.id, payload: { html }, evidence: ev, confidence: 1, reason: 'let the team know work has started' }));
  }

  const finding = { id: 'SW-001', severity: 'info', confidence: 1, evidence: ev, proposedActions: actions };
  const plan = buildPlan([finding], { module: 'start-work', policies: startWorkPolicies(policies), snapshot: ctx.snap, now });
  return { plan, warnings };
}

/**
 * The parents of wi that are still in a Proposed state, nearest first. The walk stops at the first parent
 * that has started (its own parents were started with it). Off with config.startWork.startParents === false.
 */
async function proposedParents(wi, ctx, config, warnings) {
  if ((config.startWork || {}).startParents === false) return [];
  const out = [];
  const seen = new Set([wi.id]);
  let pid = wi.parentId;
  while (pid && !seen.has(pid) && out.length < 5) {
    seen.add(pid);
    let p;
    try {
      p = await ctx.adapter.getWorkItem(Number(pid));
    } catch (e) {
      warnings.push(`could not read parent #${pid} (${e.message}); its state was left as is`);
      break;
    }
    await ensureStates(ctx, p.type);
    if (states.categoryOf(p.state, p.type, ctx.snap, config) !== 'Proposed') break;
    out.push(p);
    pid = p.parentId;
  }
  return out;
}

/** Open tickets whose titles look like the new one. */
function findDuplicates(title, openItems, policies) {
  const min = (policies.thresholds && policies.thresholds.duplicateTitleSimilarity) ?? 0.8;
  return openItems
    .map((w) => ({ id: w.id, title: w.title, state: w.state, similarity: textSimilarity(title, w.title) }))
    .filter((d) => d.similarity >= min)
    .sort((a, b) => b.similarity - a.similarity);
}

/**
 * Plan for creating a new ticket assigned to me in the current sprint.
 * Acceptance criteria go in their own field for requirement types; for others they are added
 * to the description under "Done when".
 */
function buildCreatePlan(draft, ctx, { config, policies, noSprint = false, now = new Date() }) {
  const { type, title, description = '', acceptanceCriteria = '', parentId = null, areaPath = null } = draft;
  const warnings = [];
  if (!type) throw new Error('a work-item type is required (--wi-type Task|Bug|"Product Backlog Item"|...)');
  if (isBlank(title)) throw new Error('a title is required (--title "...")');
  const toHtml = (s) => String(s).split(/\r?\n\r?\n/).filter((p) => p.trim()).map((p) => `<p>${escapeHtml(p.trim())}</p>`).join('');
  // capture.bodyTemplates: the type's fixed sections (--section-<slug>); without a template, the description as is.
  const body = renderBody({ type, description, sections: draft.sections }, config, toHtml);
  const minDesc = ((policies && policies.thresholds) || {}).minDescriptionLength || 30;
  if (body.text.length < minDesc) {
    const what = body.template ? 'the template sections (--section-*)' : '--description "what the work is and why"';
    throw new Error(`a description of at least ${minDesc} characters is required (${what}). ` +
      'If the work is not clear, ask the user — do not invent one.');
  }
  warnings.push(...body.warnings);
  const types = (config.workItems && config.workItems.types) || {};
  const isRequirement = (types.requirement || []).includes(type);
  const fields = { 'System.Title': String(title).trim() };
  let desc = body.html;
  if (!isBlank(acceptanceCriteria)) {
    if (isRequirement) fields[config.workItems.fields.acceptanceCriteria] = toHtml(acceptanceCriteria);
    else desc += `<p><b>Done when:</b></p>${toHtml(acceptanceCriteria)}`;
  } else if (isRequirement) warnings.push('no acceptance criteria given — add "what done looks like" so reviewers know when it is finished');
  if (acFormatProblem(acceptanceCriteria, config)) warnings.push('your team writes acceptance criteria as "Given <context>, when <action>, then <outcome>" — this one does not use that form');
  if (desc) fields['System.Description'] = desc;
  // The body always goes in the Description too, so `item find` and the description checks still read it.
  if (desc && body.field !== DESCRIPTION_FIELD) fields[body.field] = desc;
  if (ctx.me && (ctx.me.displayName || ctx.me.uniqueName)) fields['System.AssignedTo'] = assignValue(ctx.me);
  else warnings.push('could not tell who you are, so the new ticket will be unassigned (pass --as "<your name>")');
  const sw = config.startWork || {};
  if (sw.moveToCurrentSprint !== false && !noSprint && ctx.iteration && ctx.iteration.path) fields['System.IterationPath'] = ctx.iteration.path;
  if (areaPath) fields['System.AreaPath'] = areaPath;
  const parent = parentId ? draft.parentItem || { id: parentId } : null;
  const problem = parentProblem(type, parent, config);
  if (problem && parentRefuses(config)) throw Object.assign(new Error(problem), { parentRefused: true });
  if (problem) warnings.push(problem);
  const parentState = parent && parent.state ? parentStateProblem(parent, states.categoryOf(parent.state, parent.type, ctx.snap, config)) : {};
  if (parentState.refused) throw Object.assign(new Error(parentState.refused), { parentRefused: true });
  if (parentState.warning) warnings.push(parentState.warning);
  const parentAc = parentAcProblem(type, parent, config);
  if (parentAc) warnings.push(parentAc);

  const action = makeAction({
    type: 'create_work_item',
    payload: { type, fields, parentId: parentId || undefined },
    evidence: [`requested by the developer: "${fields['System.Title']}"`],
    confidence: 1,
    reason: 'new ticket to start work on',
  });
  const finding = { id: 'SW-NEW', severity: 'info', confidence: 1, evidence: action.evidence, proposedActions: [action] };
  const plan = buildPlan([finding], { module: 'start-work-create', policies: startWorkPolicies(policies), snapshot: ctx.snap, now });
  return { plan, warnings };
}

/** Open, unassigned child Tasks of my open requirements: the next slices nobody has taken yet. */
async function freeChildTasks(items, ctx, config) {
  const types = (config.workItems && config.workItems.types) || {};
  const parentOf = new Map();
  for (const w of items.filter((x) => (types.requirement || []).includes(x.type))) {
    for (const r of w.relations || []) if (r.kind === 'child' && !parentOf.has(r.targetId)) parentOf.set(r.targetId, w.id);
  }
  const kids = parentOf.size ? await ctx.adapter.getWorkItems([...parentOf.keys()]) : [];
  return (await openOnly(kids, ctx, config))
    .filter((t) => (types.task || []).includes(t.type) && !t.assignedTo)
    .map((t) => ({ id: t.id, title: t.title, state: t.state, parentId: parentOf.get(t.id) }));
}

/** Developer prefix: --dev wins, then config.startWork.devName, then my display name. */
function resolveDev(opts, ctx, config) {
  if (opts.dev) return conventional.slugify(opts.dev, 20);
  return conventional.devSegment(ctx.me && ctx.me.displayName, config);
}

/**
 * Whole flow used by `sage start`.
 * @returns {object} report: {mode:'list'|'create'|'start', ...}
 */
async function startWork({ adapter, config, policies, snapshot = {}, id = null, draft = null, opts = {} }) {
  const execute = Boolean(opts.execute);
  const approve = opts.approve || [];
  const now = opts.now || new Date();
  const logDir = opts.logDir;
  const ctx = await gatherContext({ adapter, snapshot, as: opts.as });
  const who = ctx.me ? ctx.me.displayName || '(signed in)' : null;
  const sprint = ctx.iteration ? { name: ctx.iteration.name, path: ctx.iteration.path } : null;

  if (!id && !draft) {
    const items = await listMyOpenItems(ctx, config, { allSprints: opts.allSprints });
    const freeTasks = await freeChildTasks(items, ctx, config).catch(() => []);
    return { mode: 'list', me: who, sprint, freeTasks, items: items.map((w) => ({ id: w.id, type: w.type, title: w.title, state: w.state, url: w.url || null })) };
  }

  const execOpts = { adapter, policies: startWorkPolicies(policies), approve, execute, snapshot: ctx.snap, config, now };
  if (logDir !== undefined) execOpts.logDir = logDir;
  let created = null;

  if (draft) {
    if (draft.parentId && !draft.parentItem) {
      // A missing parent is kept as a readError, so the parent check reports it instead of passing it.
      // Any other error (sign-in, timeout) propagates, so the real cause shows.
      // A copy, so the caller's draft is not changed (a reused draft would keep a stale parent).
      const pid = Number(draft.parentId);
      draft = { ...draft, parentItem: await adapter.getWorkItem(pid).catch((e) => {
        if (e && e.status === 404) return { id: pid, type: null, readError: `work item ${pid} does not exist` };
        throw e;
      }) };
    }
    let built;
    try {
      built = buildCreatePlan(draft, ctx, { config, policies, noSprint: opts.noSprint, now });
    } catch (e) {
      // parentRule "refuse": a normal "Stopped" report (also for --format json), not a crash.
      if (!e.parentRefused) throw e;
      return { mode: 'create', me: who, sprint, draft, plan: null, warnings: [], refused: e.message };
    }
    const { plan, warnings } = built;
    if (config.localBacklog && config.localBacklog.path && !opts.localId) {
      warnings.push(`your team keeps a local backlog (${config.localBacklog.path}); pass --local-id <id> to link the new ticket to its item`);
    }
    const open = policies.startWork && policies.startWork.duplicateCheck === false ? [] : await duplicateCandidates(ctx, config, adapter.snapshot || snapshot);
    const duplicates = findDuplicates(draft.title, open, policies);
    const base = { mode: 'create', me: who, sprint, draft, plan, warnings, duplicates };
    if (duplicates.length && !opts.force) {
      return { ...base, refused: `this looks like an existing ticket (#${duplicates[0].id} "${duplicates[0].title}"). Start that one with --id ${duplicates[0].id}, or pass --force to create anyway.` };
    }
    const run = await executePlan(plan, execOpts);
    const r = run.results.find((x) => x.type === 'create_work_item');
    if (!execute || !r || r.status !== 'applied' || !r.createdId) {
      const lbPreview = opts.localId ? { status: 'dry-run', file: config.localBacklog.path, localId: opts.localId, adoId: null, detail: `would link ${opts.localId} to the new ticket` } : null;
      return { ...base, execution: run, localBacklog: lbPreview, next: r && r.status === 'not-approved' ? `review the draft, then re-run with --approve ${r.id} --execute` : null };
    }
    created = { id: r.createdId, planId: plan.planId };
    id = r.createdId;
  }

  const wi = await adapter.getWorkItem(Number(id));
  await ensureStates(ctx, wi.type);
  const check = assess(wi, ctx, config, { take: opts.take });
  const item = { id: wi.id, type: wi.type, title: wi.title, state: wi.state, assignedTo: displayOf(wi.assignedTo) || null, iterationPath: wi.iterationPath || null, url: wi.url || null };
  if (check.refuse) return { mode: 'start', me: who, sprint, created, item, refused: check.refuse, warnings: check.warnings };

  const warnings = [...check.warnings];
  const type = conventional.inferType(wi.type, config, opts.commitType);
  let branch = null;
  try {
    branch = conventional.branchName({ type, id: wi.id, title: wi.title, dev: resolveDev(opts, ctx, config) }, config);
  } catch (e) {
    warnings.push(e.message);
  }

  const parents = await proposedParents(wi, ctx, config, warnings);
  const { plan, warnings: planWarnings } = buildStartPlan(wi, ctx, { config, policies, branch, parents, take: opts.take, noSprint: opts.noSprint, noComment: opts.noComment, now });
  warnings.push(...planWarnings);
  const execution = await executePlan(plan, execOpts);
  const children = await startChildTasks(wi, ctx, { config, policies, branch, opts, execOpts, now, warnings });

  const sw = config.startWork || {};
  let git = null;
  if (branch && sw.createBranch !== false && !opts.noBranch) {
    const repoPath = opts.repoPath || (config.git && config.git.repoPath) || '.';
    const defaultBranch = config.git && config.git.defaultBranch;
    git = execute
      ? gitBranch.createWorkBranch(repoPath, branch, { defaultBranch, fetch: sw.fetchBase !== false })
      : { status: 'dry-run', ...gitBranch.inspectBranch(repoPath, branch, { defaultBranch }) };
  }

  const commit = conventional.commitMessage({ type, scope: opts.scope, description: wi.title, id: wi.id });
  const localLink = opts.localId
    ? linkLocalBacklog(config, opts.repoPath || (config.git && config.git.repoPath) || '.', opts.localId, wi.id, execute)
    : null;
  return { mode: 'start', me: who, sprint, created, item, warnings, branch, plan, execution, children, git, commit, localBacklog: localLink };
}

/**
 * Starting a requirement (User Story / PBI) also starts its open child Tasks that are
 * unassigned or mine. No child Task -> a warning with the command to create one.
 * Off with config.startWork.startChildTasks === false.
 */
async function startChildTasks(wi, ctx, { config, policies, branch, opts, execOpts, now, warnings }) {
  const types = (config.workItems && config.workItems.types) || {};
  if (!(types.requirement || []).includes(wi.type) || (config.startWork || {}).startChildTasks === false) return [];
  const ids = (wi.relations || []).filter((r) => r.kind === 'child').map((r) => r.targetId);
  const kids = ids.length ? await ctx.adapter.getWorkItems(ids) : [];
  const tasks = (await openOnly(kids, ctx, config)).filter((t) => (types.task || []).includes(t.type));
  if (!tasks.length) {
    warnings.push(`#${wi.id} has no open child Task — create one: sage start --new --wi-type Task --parent ${wi.id} --title "..."`);
    return [];
  }
  const out = [];
  for (const t of tasks) {
    if (t.assignedTo && !(ctx.me && sameName(t.assignedTo, ctx.me.displayName))) {
      warnings.push(`child Task #${t.id} belongs to ${displayOf(t.assignedTo)}; left as is`);
      continue;
    }
    const { plan, warnings: w } = buildStartPlan(t, ctx, { config, policies, branch, noSprint: opts.noSprint, noComment: opts.noComment, now });
    warnings.push(...w);
    out.push({ id: t.id, title: t.title, plan, execution: await executePlan(plan, execOpts) });
  }
  return out;
}

const STATUS_WORDS = {
  applied: 'done', 'dry-run': 'would do', 'not-approved': 'waiting for approval', skipped: 'skipped', failed: 'FAILED',
};

/** Plain-language markdown for a startWork() report. */
function renderStart(r) {
  const L = [];
  const head = (t) => L.push(`## ${t}`, '');
  if (r.me || r.sprint) L.push(`You: ${r.me || 'unknown'} · Sprint: ${r.sprint ? r.sprint.name : 'none found'}`, '');

  if (r.mode === 'list') {
    head('Your open tickets');
    if (!r.items.length) L.push('Nothing open is assigned to you in this sprint. Use `--all-sprints` to look wider, or `--new` to create a ticket.');
    for (const i of r.items) L.push(`- #${i.id} ${i.type} — ${i.title} (${i.state})`);
    if (r.freeTasks && r.freeTasks.length) {
      L.push('', '## Free Tasks under your stories (nobody assigned)', '');
      for (const t of r.freeTasks) L.push(`- #${t.id} Task — ${t.title} (${t.state}, story #${t.parentId})`);
    }
    L.push('', 'Start one with: `sage start --id <id>` (add `--execute` to actually do it).');
    return L.join('\n') + '\n';
  }

  if (r.mode === 'start' && r.created) L.push(`Created #${r.created.id} and started it.`, '');
  if (r.mode === 'create') {
    head('New ticket');
    const a = r.plan && r.plan.actions[0];
    if (a) {
      const f = a.payload.fields;
      L.push(`- Type: ${a.payload.type}`, `- Title: ${f['System.Title']}`);
      if (a.payload.parentId) L.push(`- Parent: #${a.payload.parentId}`);
      if (f['System.IterationPath']) L.push(`- Sprint: ${f['System.IterationPath']}`);
      if (f['System.AreaPath']) L.push(`- Area: ${f['System.AreaPath']}`);
    }
    if (r.created) L.push('', `Created #${r.created.id}.`);
    L.push('');
  }
  if (r.duplicates && r.duplicates.length) {
    L.push('Looks similar to:');
    for (const d of r.duplicates.slice(0, 5)) L.push(`- #${d.id} ${d.title} (${d.state}, ${Math.round(d.similarity * 100)}% similar)`);
    L.push('');
  }
  if (r.item) {
    head(`#${r.item.id} ${r.item.title}`);
    L.push(`${r.item.type} · ${r.item.state} · ${r.item.assignedTo ? `assigned to ${r.item.assignedTo}` : 'unassigned'}`, '');
  }
  if (r.refused) L.push(`**Stopped:** ${r.refused}`, '');
  if (r.warnings && r.warnings.length) {
    L.push('Heads up:');
    for (const w of r.warnings) L.push(`- ${w}`);
    L.push('');
  }
  if (r.execution) {
    head('Board updates');
    const actions = new Map(((r.plan && r.plan.actions) || []).map((a) => [a.id, a]));
    for (const x of r.execution.results) {
      const a = actions.get(x.id);
      L.push(`- [${STATUS_WORDS[x.status] || x.status}] ${x.id} ${a ? a.reason : x.type}: ${x.detail}`);
    }
    if (!r.execution.results.length) L.push('- nothing to change on the board');
    L.push('');
  }
  if (r.children && r.children.length) {
    head('Child Tasks');
    for (const c of r.children) {
      const actions = new Map(c.plan.actions.map((a) => [a.id, a]));
      L.push(`#${c.id} ${c.title}`);
      for (const x of c.execution.results) {
        const a = actions.get(x.id);
        L.push(`- [${STATUS_WORDS[x.status] || x.status}] ${x.id} ${a ? a.reason : x.type}: ${x.detail}`);
      }
      if (!c.execution.results.length) L.push('- nothing to change on the board');
    }
    L.push('');
  }
  if (r.git) {
    head('Branch');
    const g = r.git;
    if (g.status === 'dry-run') L.push(g.ok ? `Would ${g.exists ? 'switch to' : `create from ${g.baseRef}`}: \`${g.branch}\`` : `Cannot create \`${g.branch}\`: ${g.reason}`);
    else L.push(`${g.status === 'failed' ? 'FAILED' : g.status}: ${g.detail}`);
    for (const w of g.warnings || []) L.push(`- ${w}`);
    L.push('');
  } else if (r.branch) L.push(`Branch name: \`${r.branch}\``, '');
  if (r.localBacklog) {
    head('Local backlog');
    L.push(`${r.localBacklog.status === 'failed' ? 'FAILED' : r.localBacklog.status}: ${r.localBacklog.detail}`, '');
  }
  if (r.commit) L.push('Suggested commit message:', '', '```', r.commit, '```', '');
  const dry = r.execution && !r.execution.execute;
  if (r.next) L.push(`Next: ${r.next}`);
  else if (dry && !r.refused) L.push('This was a preview — nothing changed. Re-run with `--execute` to do it.');
  return L.join('\n') + '\n';
}

module.exports = {
  renderStart,
  startWork,
  gatherContext,
  listMyOpenItems,
  assess,
  buildStartPlan,
  buildCreatePlan,
  findDuplicates,
  startWorkPolicies,
  displayOf,
  linkLocalBacklog,
  ensureStates,
  proposedParents,
};
