'use strict';
/**
 * Backlog capture on the board: `sage item find|add|done|drop|merge|parent`. The board is the backlog.
 *
 *   find   rank open tickets by word overlap with a text (the agent then judges by meaning)
 *   add    create a ticket (type from capture.typeByTag), or --extend an existing one with a comment;
 *          both can add `related` links
 *   done   outcome comment + move to the completion state (honours workItems.transitions.qaSignOff)
 *   drop   reason comment + move to the Removed state (plan module backlog-drop: a protected.allowTransitionTo
 *          exception that still needs approval)
 *   merge  keep one ticket: copy each folded ticket's text into one comment on it + related links;
 *          each folded ticket gets "Merged into #N" and moves to Removed (module backlog-merge)
 *   parent set the parent of a ticket (replaces the old parent link; workItems.hierarchy type check)
 *
 * Plan builders are pure. Board writes go through lib/plan.js + lib/execute.js (dry-run, approval, drift checks,
 * action log), like every other SAGE write.
 */
const { makeAction } = require('./analyze/findings');
const { buildPlan } = require('./plan');
const states = require('./states');
const { parentProblem, parentStateProblem, parentRefuses, parentAcProblem } = require('./hierarchy');
const { acFormatProblem } = require('./quality');
const { renderBody, DESCRIPTION_FIELD } = require('./body-template');
const { escapeHtml, stripHtml, textSimilarity, truncate, isoDate, shortHash } = require('./util');

const MAX_PROJECT_ITEMS = 5000;

/**
 * Work items of the project, newest first (ids by WIQL, then fields + relations in batches). At most `top`;
 * when the cap is hit, the result has `capped: true` (the oldest items are left out) — callers must say so.
 */
async function listProjectItems(adapter, { top = MAX_PROJECT_ITEMS } = {}) {
  if (typeof adapter.queryIds !== 'function') throw new Error(`adapter "${adapter.kind || 'unknown'}" cannot query work items`);
  const ids = await adapter.queryIds('SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project ORDER BY [System.Id] DESC', top);
  const items = ids.length ? await adapter.getWorkItems(ids) : [];
  items.capped = ids.length >= top;
  return items;
}

/** The warning for a capped listProjectItems result. */
const capWarning = (top = MAX_PROJECT_ITEMS) =>
  `the project has ${top}+ work items; only the newest ${top} were searched, so an older ticket can be missed`;

/** Fill {tag}, {id}, {slug} in tag templates; a template whose value is missing is dropped. */
function renderTags(templates, values) {
  const out = [];
  for (const t of templates || []) {
    let missing = false;
    const s = String(t).replace(/\{(\w+)\}/g, (_, k) => {
      const v = values[k];
      if (v === undefined || v === null || v === '') missing = true;
      return v == null ? '' : String(v);
    }).trim();
    if (!missing && s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out;
}

/** Plain text (paragraphs split by blank lines) → HTML. */
function toHtml(text) {
  return String(text || '').split(/\r?\n\s*\r?\n/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, '<br>')}</p>`).join('');
}

/** A comment with a SAGE ref footer, so a re-run of the same plan is caught as a duplicate. */
function commentHtml(workItemId, kind, bodyHtml, maxLength = 4000) {
  const ref = shortHash(`${kind}|${workItemId}|${bodyHtml}`);
  const footer = `<p><em>SAGE ref ${ref}</em></p>`;
  const room = Math.max(0, maxLength - footer.length);
  return (bodyHtml.length > room ? fitHtml(bodyHtml, room) : bodyHtml) + footer;
}

/**
 * Cut HTML to at most `room` characters: keep whole paragraphs while they fit, then cut the next one as plain
 * text (escaped after the cut, so no entity is split) and mark it with "…".
 */
function fitHtml(html, room) {
  const paras = String(html).match(/<p>[\s\S]*?<\/p>/g) || [`<p>${escapeHtml(stripHtml(html))}</p>`];
  let out = '';
  for (const p of paras) {
    if (out.length + p.length <= room) {
      out += p;
      continue;
    }
    const left = room - out.length;
    const text = stripHtml(p).trim();
    let n = left - 7; // room for <p></p>
    let cut = '';
    while (n > 1) {
      cut = `<p>${escapeHtml(truncate(text, n))}</p>`;
      if (cut.length <= left) break;
      n -= cut.length - left; // escaping made it longer: cut more
    }
    if (n > 1 && text) out += cut;
    break;
  }
  return out;
}

/**
 * Open tickets ranked by word overlap with `text` (title, and title + description; the higher one counts).
 * @returns {{id, type, state, title, similarity, url}[]}
 */
function findCandidates(text, items, { isOpen, cfg = {}, exclude = [] }) {
  const min = cfg.findMinSimilarity ?? 0.15;
  const limit = cfg.findLimit ?? 10;
  return items
    .filter((w) => isOpen(w) && !exclude.includes(w.id))
    .map((w) => {
      const sim = Math.max(textSimilarity(text, w.title), textSimilarity(text, `${w.title} ${stripHtml(w.description || '')}`));
      return { id: w.id, type: w.type, state: w.state, title: w.title, similarity: Math.round(sim * 100) / 100, url: w.url || null };
    })
    .filter((c) => c.similarity >= min)
    .sort((a, b) => b.similarity - a.similarity || a.id - b.id)
    .slice(0, limit);
}

/** Work-item type for a capture tag: --wi-type, then capture.typeByTag, then capture.defaultType. */
function typeFor(tag, wiType, cfg = {}) {
  if (wiType) return wiType;
  const map = cfg.typeByTag || {};
  const key = Object.keys(map).find((k) => k.toLowerCase() === String(tag || '').toLowerCase());
  if (key) return map[key];
  if (cfg.defaultType) return cfg.defaultType;
  throw new Error(tag
    ? `no work item type for tag "${tag}": add it to capture.typeByTag in the config, or pass --wi-type`
    : 'pass --tag (mapped in capture.typeByTag) or --wi-type');
}

function planOf(actions, module, { policies, snap, now }) {
  const finding = { id: `CAP-${module}`, severity: 'info', confidence: 1, evidence: actions.length ? actions[0].evidence : [], proposedActions: actions };
  return buildPlan([finding], { module, policies, snapshot: snap, now });
}

const relatedLinks = (fromId, ids, ev) => ids.filter((t) => t !== fromId).map((t) => makeAction({
  type: 'add_link', workItemId: fromId, payload: { kind: 'related', targetId: t }, evidence: ev, confidence: 1, reason: `related to #${t}`,
  idempotencyKey: `add_link:${fromId}:related:${t}`,
}));

/**
 * `item add`: a new ticket, or (extendId) a comment on an existing one. Plus related links.
 * @param draft {tag, title, description, wiType, related: number[], parentId, extendId}
 */
function buildAddPlan(draft, { config, policies, snap = {}, now = new Date() }) {
  const cap = config.capture || {};
  const title = String(draft.title || '').trim();
  const description = String(draft.description || '').trim();
  if (!title) throw new Error('a title is required (--title "...")');
  const related = [...new Set(draft.related || [])];
  const date = isoDate(now);
  const maxLen = (policies.limits && policies.limits.maxCommentLength) || 4000;
  if (draft.extendId) {
    const id = draft.extendId;
    if (draft.extendItem) {
      const closed = refuseClosed(draft.extendItem, snap, config, 'extend');
      if (closed) return { refused: `${closed} Nobody works on it any more: add a new ticket and link it with --related ${id}.` };
    }
    const ev = [`requested by the developer: extend #${id} with "${title}"`];
    const body = `<p><b>Extended (${date}):</b> ${escapeHtml(title)}</p>${toHtml(description)}`;
    const actions = [
      makeAction({ type: 'add_comment', workItemId: id, payload: { html: commentHtml(id, 'extend', body, maxLen) }, evidence: ev, confidence: 1, reason: 'add the new detail to the existing ticket' }),
      ...relatedLinks(id, related, ev),
    ];
    return { plan: planOf(actions, 'backlog-add', { policies, snap, now }), type: null, warnings: [] };
  }
  const type = typeFor(draft.tag, draft.wiType, cap);
  // capture.bodyTemplates: the type's fixed sections (--section-<slug>); without a template, the description as is.
  const body = renderBody({ type, description, sections: draft.sections }, config, toHtml);
  const minDesc = (policies.thresholds && policies.thresholds.minDescriptionLength) || 30;
  if (body.text.length < minDesc) {
    const what = body.template ? 'the template sections (--section-*)' : '--description "what the work is and why"';
    throw new Error(`a description of at least ${minDesc} characters is required (${what}). ` +
      'If the work is not clear, ask the user — do not invent one.');
  }
  const parent = draft.parentId ? draft.parentItem || { id: draft.parentId } : null;
  const problem = parentProblem(type, parent, config);
  // A refusal is a normal "Stopped" report (exit 1, also for --format json), not a usage error.
  if (problem && parentRefuses(config)) return { refused: problem, plan: null, type, warnings: [] };
  const parentState = parent && parent.state ? parentStateProblem(parent, states.categoryOf(parent.state, parent.type, snap, config)) : {};
  if (parentState.refused) return { refused: parentState.refused, plan: null, type, warnings: [] };
  // Same rule as start --new: a requirement type keeps its criteria in the AC field, other types under "Done when:".
  const ac = String(draft.acceptanceCriteria || '').trim();
  const types = (config.workItems && config.workItems.types) || {};
  const isRequirement = (types.requirement || []).includes(type);
  const acWarning = !ac && isRequirement ? 'no acceptance criteria given — add --ac "what done looks like" so reviewers know when it is finished'
    : ac && acFormatProblem(ac, config) ? 'your team writes acceptance criteria as "Given <context>, when <action>, then <outcome>" — this one does not use that form'
    : null;
  const bodyHtml = body.html + (ac && !isRequirement ? `<p><b>Done when:</b></p>${toHtml(ac)}` : '');
  // The body always goes in the Description too, so `item find` and the description checks still read it.
  const fields = { 'System.Title': title, 'System.Description': bodyHtml };
  if (body.field !== DESCRIPTION_FIELD) fields[body.field] = bodyHtml;
  if (ac && isRequirement) fields[config.workItems.fields.acceptanceCriteria] = toHtml(ac);
  const tags = renderTags(cap.tags || [], { tag: draft.tag });
  if (tags.length) fields['System.Tags'] = tags.join('; ');
  const project = (config.azureDevOps && config.azureDevOps.project) || null;
  const iteration = cap.iterationPath || project;
  if (iteration) fields['System.IterationPath'] = iteration;
  const area = draft.areaPath || cap.areaPath;
  if (area) fields['System.AreaPath'] = area;
  const payload = { type, fields };
  if (draft.parentId) payload.parentId = draft.parentId;
  if (related.length) payload.relations = related.map((t) => ({ kind: 'related', targetId: t }));
  const action = makeAction({ type: 'create_work_item', payload, evidence: [`requested by the developer: "${title}"${draft.tag ? ` (tag ${draft.tag})` : ''}`],
    confidence: 1, reason: 'new backlog item' });
  return { plan: planOf([action], 'backlog-add', { policies, snap, now }), type, warnings: [problem, parentState.warning, parentAcProblem(type, parent, config), acWarning, ...body.warnings].filter(Boolean) };
}

/** A ticket that is already finished or removed cannot be done, dropped or merged. */
function refuseClosed(wi, snap, config, verb) {
  const cat = states.categoryOf(wi.state, wi.type, snap, config);
  if (cat === 'Completed' || cat === 'Resolved') return `#${wi.id} is already finished ("${wi.state}"); nothing to ${verb}.`;
  if (cat === 'Removed') return `#${wi.id} was already removed ("${wi.state}"); nothing to ${verb}.`;
  return null;
}

function stateAction(wi, to, ev, reason) {
  return makeAction({ type: 'update_state', workItemId: wi.id, payload: { from: wi.state, to, expectedRev: Number.isInteger(wi.rev) ? wi.rev : null },
    evidence: ev, confidence: 1, reason, idempotencyKey: `update_state:${wi.id}:${to}` });
}

/** `item done`: outcome comment (when given) + move to the completion state. */
function buildDonePlan(wi, note, { config, policies, snap, now = new Date() }) {
  const refused = refuseClosed(wi, snap, config, 'finish');
  if (refused) return { refused };
  const t = states.completionTarget(wi.type, snap, config);
  const ev = [`#${wi.id} (${wi.type}, "${wi.state}")`, 'requested by the developer: the work is done'];
  const actions = [];
  const maxLen = (policies.limits && policies.limits.maxCommentLength) || 4000;
  const warnings = [];
  // The move goes first: the comment adds a revision, and the move checks the revision it was planned on.
  if (t.state) actions.push(stateAction(wi, t.state, ev, 'the work is done'));
  else warnings.push(`state left as "${wi.state}": ${t.reason}`);
  if (note && String(note).trim()) {
    const body = `<p><b>Done (${isoDate(now)}):</b></p>${toHtml(note)}`;
    actions.push(makeAction({ type: 'add_comment', workItemId: wi.id, payload: { html: commentHtml(wi.id, 'done', body, maxLen) }, evidence: ev, confidence: 1, reason: 'record the outcome' }));
  }
  return { plan: planOf(actions, 'backlog-done', { policies, snap, now }), warnings };
}

/** `item drop`: reason comment + move to Removed (module backlog-drop; needs approval). */
function buildDropPlan(wi, reason, { config, policies, snap, now = new Date() }) {
  if (!reason || !String(reason).trim()) throw new Error('drop needs --reason "why the work is not needed"');
  const refused = refuseClosed(wi, snap, config, 'drop');
  if (refused) return { refused };
  const t = states.targetState('workRemoved', wi.type, snap, config);
  const ev = [`#${wi.id} (${wi.type}, "${wi.state}")`, `requested by the developer: drop — ${reason}`];
  const maxLen = (policies.limits && policies.limits.maxCommentLength) || 4000;
  const body = `<p><b>Dropped (${isoDate(now)}):</b></p>${toHtml(reason)}`;
  const actions = [];
  const warnings = [];
  // The move goes first: the comment adds a revision, and the move checks the revision it was planned on.
  if (t.state) actions.push(stateAction(wi, t.state, ev, 'the work was dropped'));
  else warnings.push(`state left as "${wi.state}": ${t.reason}`);
  actions.push(makeAction({ type: 'add_comment', workItemId: wi.id, payload: { html: commentHtml(wi.id, 'drop', body, maxLen) }, evidence: ev, confidence: 1, reason: 'record why the work was dropped' }));
  return { plan: planOf(actions, 'backlog-drop', { policies, snap, now }), warnings };
}

/**
 * `item merge`: keep one ticket, fold the others into it.
 * keep: one comment that copies each folded ticket's title + description, and a related link to each.
 * folded: "Merged into #keep" comment + Removed (module backlog-merge; needs approval).
 */
function buildMergePlan(keep, folded, { config, policies, snap, now = new Date() }) {
  if (!folded.length) throw new Error('merge needs --ids <ticket ids to fold into --keep>');
  if (folded.some((w) => w.id === keep.id)) throw new Error(`#${keep.id} cannot be merged into itself`);
  const refused = refuseClosed(keep, snap, config, 'merge into') || folded.map((w) => refuseClosed(w, snap, config, 'merge')).find(Boolean);
  if (refused) return { refused };
  const date = isoDate(now);
  const maxLen = (policies.limits && policies.limits.maxCommentLength) || 4000;
  // Each folded ticket gets an equal share of the comment, so the total stays under the limit and the cut
  // falls inside one ticket's text, never across tickets.
  const head = `<p><b>Merged in (${date}):</b></p>`;
  const per = Math.floor((maxLen - 60 - head.length) / folded.length);
  const full = folded.map((w) => `<p><b>#${w.id} ${escapeHtml(w.title)}</b></p>${toHtml(stripHtml(w.description || '').trim() || '(no description)')}`);
  const fitted = full.map((h) => (h.length > per ? fitHtml(h, per) : h));
  const copied = fitted.join('');
  const truncated = fitted.some((h, i) => h !== full[i]);
  const evKeep = [`keep #${keep.id} "${keep.title}"`, ...folded.map((w) => `fold #${w.id} "${w.title}" (${w.state})`)];
  // State moves go first: a comment or a link adds a revision, and the move checks the revision it was planned on.
  const actions = [];
  const warnings = [];
  for (const w of folded) {
    const ev = [`#${w.id} (${w.type}, "${w.state}") is folded into #${keep.id}`];
    const t = states.targetState('workRemoved', w.type, snap, config);
    if (t.state) actions.push(stateAction(w, t.state, ev, `merged into #${keep.id}`));
    else warnings.push(`#${w.id} state left as "${w.state}": ${t.reason}`);
    actions.push(makeAction({ type: 'add_comment', workItemId: w.id, payload: { html: commentHtml(w.id, 'merged-into', `<p><b>Merged into #${keep.id} (${date}).</b> The work continues there.</p>`, maxLen) },
      evidence: ev, confidence: 1, reason: `point to #${keep.id}` }));
  }
  actions.push(
    makeAction({ type: 'add_comment', workItemId: keep.id, payload: { html: commentHtml(keep.id, 'merge', `${head}${copied}`, maxLen) },
      evidence: evKeep, confidence: 1, reason: 'copy the folded tickets’ detail into the kept ticket' }),
    ...relatedLinks(keep.id, folded.map((w) => w.id), evKeep),
  );
  if (truncated) warnings.push(`the copied text was cut to fit limits.maxCommentLength; add the rest to #${keep.id} in an extra comment`);
  return { plan: planOf(actions, 'backlog-merge', { policies, snap, now }), warnings };
}

/**
 * `item parent`: make `parent` the parent of `wi` (one add_link of kind parent; the executor replaces the old
 * parent link in the same update). The type check of workItems.hierarchy applies, as in `item add`.
 */
function buildParentPlan(wi, parent, { config, policies, snap, now = new Date(), parentChain = [], chainIncomplete = false }) {
  if (wi.id === parent.id) throw new Error(`#${wi.id} cannot be its own parent`);
  if (wi.parentId === parent.id) return { refused: `#${parent.id} is already the parent of #${wi.id}.` };
  // parentChain: the ids above `parent` (its parent, grandparent, ...). #wi among them would make a loop.
  if (parentChain.includes(wi.id)) return { refused: `#${parent.id} sits under #${wi.id}; making it the parent of #${wi.id} would make a loop.` };
  // The walk up stopped early (an ancestor could not be read, or too many levels): the loop check is not complete.
  const loopUnknown = chainIncomplete ? `the loop check could not read every ticket above #${parent.id}, so a parent loop is not ruled out` : null;
  if (loopUnknown && parentRefuses(config)) return { refused: loopUnknown };
  const cat = (w) => states.categoryOf(w.state, w.type, snap, config);
  const parentState = parentStateProblem(parent, cat(parent));
  if (parentState.refused) return { refused: parentState.refused };
  const problem = parentProblem(wi.type, parent, config);
  if (problem && parentRefuses(config)) return { refused: problem };
  const warnings = [problem, loopUnknown, parentState.warning].filter(Boolean);
  if (cat(parent) === 'Proposed' && !['Proposed', 'Removed'].includes(cat(wi))) {
    warnings.push(`#${parent.id} is still "${parent.state}" while #${wi.id} is "${wi.state}": move #${parent.id} to its started state too`);
  }
  const from = wi.parentId || null;
  const ev = [`#${wi.id} (${wi.type}, "${wi.state}")`, `new parent #${parent.id} (${parent.type}, "${parent.state}")`, from ? `old parent #${from}` : 'no parent before'];
  const action = makeAction({ type: 'add_link', workItemId: wi.id, payload: { kind: 'parent', targetId: parent.id, fromParentId: from }, evidence: ev, confidence: 1,
    reason: from ? `move under #${parent.id} (was #${from})` : `put under #${parent.id}`, idempotencyKey: `add_link:${wi.id}:parent:${parent.id}` });
  return { plan: planOf([action], 'backlog-parent', { policies, snap, now }), warnings };
}

const STATUS_WORDS = {applied: 'done', 'dry-run': 'would do', 'not-approved': 'waiting for approval', skipped: 'skipped', failed: 'FAILED' };

/** Plain-language markdown for a `sage item` report. */
function renderItem(r) {
  const L = [];
  if (r.command === 'find') {
    const under = r.parentId ? ` under #${r.parentId}` : '';
    const kind = r.wiType ? `${r.wiType} ` : '';
    L.push(r.text ? `## Open ${kind}tickets${under} like "${r.text}"` : `## Open ${kind}children of #${r.parentId}`, '');
    for (const w of r.warnings || []) L.push(`**Heads up:** ${w}`, '');
    if (!r.candidates.length) L.push(r.text ? `No open ${kind}ticket${under} shares enough words with this text. Judge by meaning before you add a new one.` : `#${r.parentId} has no open ${kind}children.`);
    for (const c of r.candidates) L.push(`- #${c.id} ${c.type} — ${c.title} (${c.state}${c.similarity == null ? '' : `, ${Math.round(c.similarity * 100)}% word overlap`})`);
    return L.join('\n') + '\n';
  }
  L.push(`## sage item ${r.command}`, '');
  for (const i of r.items || []) L.push(`- #${i.id} ${i.type} — ${i.title} (${i.state})`);
  if ((r.items || []).length) L.push('');
  if (r.candidates && r.candidates.length) {
    L.push('Open tickets with similar words (extend one with --extend <id> if it is the same work):');
    for (const c of r.candidates) L.push(`- #${c.id} ${c.title} (${c.state}, ${Math.round(c.similarity * 100)}%)`);
    L.push('');
  }
  if (r.refused) L.push(`**Stopped:** ${r.refused}`, '');
  if (r.warnings && r.warnings.length) {
    L.push('Heads up:');
    for (const w of r.warnings) L.push(`- ${w}`);
    L.push('');
  }
  if (r.plan) {
    const actions = new Map(r.plan.actions.map((a) => [a.id, a]));
    for (const a of r.plan.actions.filter((x) => x.type === 'create_work_item')) {
      const f = a.payload.fields || {};
      L.push('### New ticket', '', `- Type: ${a.payload.type}`, `- Title: ${f['System.Title'] || ''}`);
      if (a.payload.parentId) L.push(`- Parent: #${a.payload.parentId}`);
      if (f['System.IterationPath']) L.push(`- Iteration: ${f['System.IterationPath']}`);
      if (f['System.AreaPath']) L.push(`- Area: ${f['System.AreaPath']}`);
      if (f['System.Tags']) L.push(`- Tags: ${f['System.Tags']}`);
      if ((a.payload.relations || []).length) L.push(`- Related: ${a.payload.relations.map((x) => `#${x.targetId}`).join(', ')}`);
      L.push('');
    }
    L.push('### Board updates', '');
    for (const x of (r.execution && r.execution.results) || []) {
      const a = actions.get(x.id);
      L.push(`- [${STATUS_WORDS[x.status] || x.status}] ${x.id} ${a ? a.reason : x.type}: ${x.detail}`);
    }
    for (const s of r.plan.skipped) L.push(`- [skipped] ${s.action.type}: ${s.reason}`);
    if (!r.plan.actions.length && !r.plan.skipped.length) L.push('- nothing to change on the board');
    L.push('');
    const waiting = ((r.execution && r.execution.results) || []).filter((x) => x.status === 'not-approved').map((x) => x.id);
    if (waiting.length) L.push(`Next: review the plan, then re-run with --approve ${waiting.join(',')} --execute`);
    else if (r.execution && !r.execution.execute) L.push('This was a preview — nothing changed. Re-run with `--execute` to do it.');
  }
  return L.join('\n') + '\n';
}

module.exports = {
  renderItem,
  listProjectItems, findCandidates, typeFor, renderTags, toHtml, commentHtml,
  buildAddPlan, buildDonePlan, buildDropPlan, buildMergePlan, buildParentPlan, MAX_PROJECT_ITEMS, capWarning, fitHtml,
};
