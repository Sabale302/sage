'use strict';
/**
 * `sage local-backlog --migrate`: make the board the only backlog. For every item of the local backlog file:
 *   - already linked ("- **ado:** #N")          → skipped (re-runs are safe)
 *   - a ticket carries the item's ticket tags    → link it (file write, only with --execute)
 *       localBacklog.ticketTags[0] finds candidates; the other tags narrow 2+ candidates. A Story with child
 *       Tasks that all carry the tag is one group: its root (parent not in the group) is the match.
 *   - no ticket                                  → create one (type from capture.typeByTag, tags from
 *       localBacklog.migrateTags, body + "Imported from …", final state from the item's status), then link it
 *   - 2+ possible tickets                        → listed as ambiguous; nothing is written for the item
 * Status drift on matched tickets: file ahead of the board → update_state (per-item approval); board ahead →
 * report only (SAGE never moves a ticket back).
 * Creates and state moves go through lib/plan.js + lib/execute.js under plan module `local-backlog-migrate`.
 * Dropped items → Removed needs protected.allowTransitionTo['local-backlog-migrate'] (a temporary policies file).
 */
const { makeAction, createFindings } = require('./analyze/findings');
const { buildPlan } = require('./plan');
const localBacklog = require('./local-backlog');
const lbSync = require('./local-backlog-sync');
const states = require('./states');
const { renderTags, typeFor, toHtml } = require('./capture');
const { parentProblem, parentRefuses } = require('./hierarchy');

const MODULE = 'local-backlog-migrate';
const META_LINE = /^-\s+\*\*[^*]+:\*\*/;

/** The item's free text: its lines after the "- **key:** value" block, without separators. */
function itemBody(lines, item) {
  const body = lines.slice(item.line, item.endLine);
  let i = 0;
  while (i < body.length && (META_LINE.test(body[i]) || !body[i].trim())) i++;
  const rest = body.slice(i).filter((l) => !/^\s*(---+|\*\*\*+)\s*$/.test(l) && !/^<!--.*-->\s*$/.test(l.trim()));
  while (rest.length && !rest[rest.length - 1].trim()) rest.pop();
  return rest.join('\n').trim();
}

/** "solution-spec-open-questions" → "Solution spec open questions". */
function titleFromSlug(slug) {
  const s = String(slug || '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

const hasTag = (wi, tag) => (wi.tags || []).some((t) => t.toLowerCase() === tag.toLowerCase());

function tagIndex(workItems) {
  const index = new Map();
  for (const w of workItems) {
    for (const t of w.tags || []) {
      const k = t.toLowerCase();
      if (!index.has(k)) index.set(k, []);
      index.get(k).push(w);
    }
  }
  return index;
}

/** Lower = more likely the group root: requirement, bug, feature, epic, task, other. */
function typeRank(type, config) {
  const t = (config.workItems && config.workItems.types) || {};
  const order = [t.requirement, t.bug, t.feature, t.epic, t.task];
  const i = order.findIndex((list) => (list || []).includes(type));
  return i < 0 ? order.length : i;
}

/**
 * The ticket for one local item, by tags.
 * @returns {{kind: 'match', workItem, via, group} | {kind: 'ambiguous', ids, reason} | {kind: 'none'}}
 */
function matchItem(item, index, { lb, config, strict = false }) {
  const tags = renderTags(lb.ticketTags || [], { id: item.id, slug: item.slug, tag: item.tag });
  if (!tags.length) return { kind: 'none' };
  let cands = index.get(tags[0].toLowerCase()) || [];
  if (!cands.length) return { kind: 'none' };
  let via = `tag ${tags[0]}`;
  if (tags.length > 1 && (cands.length > 1 || strict)) {
    const narrowed = cands.filter((w) => tags.slice(1).every((t) => hasTag(w, t)));
    if (narrowed.length) {
      cands = narrowed;
      via += ` + ${tags.slice(1).join(' + ')}`;
    } else if (strict) {
      return { kind: 'ambiguous', ids: cands.map((w) => w.id), reason: `the id occurs twice in the file and no ticket carries ${tags.slice(1).join(' + ')}` };
    }
  }
  if (cands.length === 1) return { kind: 'match', workItem: cands[0], via, group: 1 };
  const inGroup = new Set(cands.map((w) => w.id));
  const roots = cands.filter((w) => !inGroup.has(w.parentId));
  if (roots.length === 1) return { kind: 'match', workItem: roots[0], via: `${via}, group root of ${cands.length}`, group: cands.length };
  const best = Math.min(...roots.map((w) => typeRank(w.type, config)));
  const top = roots.filter((w) => typeRank(w.type, config) === best);
  if (top.length === 1) return { kind: 'match', workItem: top[0], via: `${via}, ${top[0].type} of ${roots.length} roots`, group: cands.length };
  return { kind: 'ambiguous', ids: cands.map((w) => w.id).sort((a, b) => a - b), reason: `${top.length} tickets of type ${top[0].type} carry ${tags[0]}` };
}

const EVENT_STATE = { done: 'workDone', started: 'workStarted', removed: 'workRemoved' };

/**
 * Build the migration: matches, creates, drift.
 * @param text the local backlog file
 * @param workItems every work item of the project (capture.listProjectItems)
 * @param snap a snapshot-like object with processStates for every type involved
 * @returns {{items, alreadyLinked, matched, ambiguous, blocked, boardAhead, plan, createFor: Map<idempotencyKey, item>}}
 */
function planMigration(text, workItems, { config, policies, snap, now = new Date(), onlyId = null }) {
  const lb = config.localBacklog || {};
  const cap = config.capture || {};
  const lines = String(text).split(/\r?\n/);
  const all = localBacklog.parse(text, lb);
  const items = onlyId ? all.filter((i) => i.id === onlyId) : all;
  const idCount = all.reduce((m, i) => m.set(i.id, (m.get(i.id) || 0) + 1), new Map());
  const byId = new Map(workItems.map((w) => [w.id, w]));
  const index = tagIndex(workItems);
  const out = { items: items.length, alreadyLinked: [], matched: [], ambiguous: [], blocked: [], boardAhead: [], createFor: new Map() };
  const resolved = []; // [{item, workItem}]
  const creates = [];

  for (const item of items) {
    const label = { id: item.id, slug: item.slug, line: item.line, status: item.status };
    if (item.adoId) {
      out.alreadyLinked.push({ ...label, adoId: item.adoId });
      if (byId.has(item.adoId)) resolved.push({ item, workItem: byId.get(item.adoId) });
      continue;
    }
    const m = matchItem(item, index, { lb, config, strict: idCount.get(item.id) > 1 });
    if (m.kind === 'match') {
      out.matched.push({ ...label, adoId: m.workItem.id, via: m.via, group: m.group });
      resolved.push({ item, workItem: m.workItem });
    } else if (m.kind === 'ambiguous') out.ambiguous.push({ ...label, ids: m.ids, reason: m.reason });
    else creates.push(item);
  }

  // One ticket must not be claimed by two items (e.g. a duplicated id without a narrowing tag).
  const claims = new Map();
  for (const m of out.matched) claims.set(m.adoId, (claims.get(m.adoId) || 0) + 1);
  for (const m of out.matched.filter((x) => claims.get(x.adoId) > 1)) out.ambiguous.push({ ...m, ids: [m.adoId], reason: `#${m.adoId} matches ${claims.get(m.adoId)} file items` });
  out.matched = out.matched.filter((x) => claims.get(x.adoId) === 1);
  const claimed = new Set(out.matched.map((m) => m.adoId));
  const drifting = resolved.filter((r) => r.item.adoId || claimed.has(r.workItem.id));

  // "done" honours workItems.transitions.qaSignOff (like `sage item done` and ticket sync): with QA sign-off the
  // ticket stops at the hand-off state, or the item is blocked when the process has none.
  const targetFor = (event, type) => (event === 'done' ? states.completionTarget(type, snap, config) : states.targetState(EVENT_STATE[event], type, snap, config));

  // Creates.
  const F = createFindings('MIGRATE', MODULE);
  const project = (config.azureDevOps && config.azureDevOps.project) || null;
  for (const item of creates) {
    const label = { id: item.id, slug: item.slug, line: item.line, status: item.status };
    let type;
    try {
      type = typeFor(item.tag, null, cap);
    } catch (e) {
      out.blocked.push({ ...label, reason: e.message });
      continue;
    }
    // A migrated ticket has no parent: workItems.requireParent applies here too (refuse = hold the item).
    const noParent = parentProblem(type, null, config);
    if (noParent && parentRefuses(config)) {
      out.blocked.push({ ...label, reason: `${noParent.replace(/ \(pass --parent <id>\)$/, '')}; create it with sage item add --parent <id>, then link it in the file` });
      continue;
    }
    const body = itemBody(lines, item);
    const minDesc = (policies && policies.thresholds && policies.thresholds.minDescriptionLength) || 30;
    if (body.length < minDesc) {
      out.blocked.push({ ...label, reason: `only ${body.length} characters of description (minimum ${minDesc}); add it in the file or create the ticket by hand` });
      continue;
    }
    const fields = {
      'System.Title': item.title || titleFromSlug(item.slug) || item.id,
      'System.Description': `${toHtml(body)}<p><em>Imported from ${lb.path || 'the local backlog'} item ${item.id} (${item.slug}).</em></p>`,
    };
    const tags = renderTags(lb.migrateTags || ['{id}'], { id: item.id, slug: item.slug, tag: item.tag });
    if (tags.length) fields['System.Tags'] = tags.join('; ');
    const iteration = cap.iterationPath || project;
    if (iteration) fields['System.IterationPath'] = iteration;
    if (cap.areaPath) fields['System.AreaPath'] = cap.areaPath;
    const payload = { type, fields };
    const event = lbSync.wantedEvent(item.status, lb);
    if (event) {
      const t = targetFor(event, type);
      if (t.state) payload.state = t.state;
      else {
        out.blocked.push({ ...label, reason: `cannot tell the ${event} state for ${type}: ${t.reason}` });
        continue;
      }
    }
    const key = `create_work_item:${item.id}:${item.slug}`;
    out.createFor.set(key, item);
    const ev = [`${lb.path || 'local backlog'} line ${item.line}: ${item.slug} (${item.id}), tag ${item.tag || 'none'}, status ${item.status || 'none'}`, 'no ticket carries its ticket tags'];
    if (noParent) ev.push(`warning: ${noParent.replace(/ \(pass --parent <id>\)$/, '')}; add the parent after the create (sage item parent)`);
    F.add({ rule: 'local-item-without-ticket', severity: 'low', title: `${item.id} has no ticket`, evidence: ev, automatable: true, confidence: 1,
      data: { localId: item.id, line: item.line },
      proposedActions: [makeAction({ type: 'create_work_item', payload, evidence: ev, confidence: 1, reason: `ticket for ${item.id}${payload.state ? ` (${item.status})` : ''}`, idempotencyKey: key })] });
  }

  // Drift on matched / linked tickets.
  const categoryOf = (wi) => states.categoryOf(wi.state, wi.type, snap, config);
  const syncItems = drifting.map((r) => ({ ...r.item, adoId: r.workItem.id }));
  const sync = lbSync.syncFindings(syncItems, new Map(drifting.map((r) => [r.workItem.id, r.workItem])), { categoryOf, targetFor: (event, wi) => targetFor(event, wi.type), cfg: lb });
  for (const b of sync.blocked) out.blocked.push({ id: b.item.id, slug: b.item.slug, line: b.item.line, status: b.item.status, reason: `#${b.workItem.id}: ${b.reason}` });
  const rank = { Proposed: 0, InProgress: 1, Resolved: 2, Completed: 2, Removed: 2 };
  const fileRank = (status) => {
    const e = lbSync.wantedEvent(status, lb);
    return e === 'done' || e === 'removed' ? 2 : e === 'started' ? 1 : 0;
  };
  for (const r of drifting) {
    const cat = categoryOf(r.workItem);
    if (cat && rank[cat] > fileRank(r.item.status)) {
      out.boardAhead.push({ id: r.item.id, slug: r.item.slug, line: r.item.line, status: r.item.status, adoId: r.workItem.id, state: r.workItem.state });
    }
  }

  out.plan = buildPlan([...F.list(), ...sync.findings], { module: MODULE, policies, snapshot: snap, now });
  return out;
}

/**
 * Write "- **ado:** #N" for matched and created items. Bottom-up, so earlier line numbers stay valid.
 * @param links [{id, line, adoId}]
 * @returns {{text, written: [{id, line, adoId}], failed: [{id, line, adoId, error}]}}
 */
function writeLinks(text, links, lb) {
  let out = text;
  const written = [];
  const failed = [];
  for (const l of [...links].sort((a, b) => b.line - a.line)) {
    try {
      const r = localBacklog.link(out, l.id, l.adoId, lb, { line: l.line });
      out = r.text;
      if (r.changed) written.push(l);
    } catch (e) {
      failed.push({ ...l, error: e.message });
    }
  }
  return { text: out, written, failed };
}

function renderMigration(m, { path: file, execution, links }) {
  const L = [`# Migrate ${file} → Azure DevOps`, ''];
  const toCreate = m.plan.actions.filter((a) => a.type === 'create_work_item').length;
  const held = m.plan.skipped.filter((s) => s.action.type === 'create_work_item').length;
  const moves = m.plan.actions.filter((a) => a.type === 'update_state').length;
  L.push(`${m.items} item(s): ${m.alreadyLinked.length} already linked, ${m.matched.length} matched to a ticket, ${toCreate} to create` +
    `${held ? ` (+${held} held back, see "skipped")` : ''}, ` +
    `${m.ambiguous.length} ambiguous, ${m.blocked.length} blocked. ${moves} state move(s) proposed, ${m.boardAhead.length} ticket(s) ahead of the file.`);
  if (m.matched.length) {
    L.push('', `## Link to an existing ticket (${m.matched.length})`, '');
    for (const x of m.matched) L.push(`- ${x.id} ${x.slug} (line ${x.line}) → #${x.adoId} — ${x.via}`);
  }
  if (m.ambiguous.length) {
    L.push('', `## Ambiguous — link by hand ("- **ado:** #N"), then re-run (${m.ambiguous.length})`, '');
    for (const x of m.ambiguous) L.push(`- ${x.id} ${x.slug} (line ${x.line}): ${x.ids.map((i) => `#${i}`).join(', ')} — ${x.reason}`);
  }
  if (m.blocked.length) {
    L.push('', `## Blocked (${m.blocked.length})`, '');
    for (const x of m.blocked) L.push(`- ${x.id} ${x.slug} (line ${x.line}): ${x.reason}`);
  }
  if (m.plan.actions.length || m.plan.skipped.length) {
    L.push('', '## Board changes (approve per id)', '');
    for (const a of m.plan.actions) {
      if (a.type === 'create_work_item') {
        const f = a.payload.fields;
        L.push(`- ${a.id}: create ${a.payload.type} "${f['System.Title']}"${a.payload.state ? `, then ${a.payload.state}` : ', stays in the initial state'} — tags ${f['System.Tags'] || 'none'} (${a.reason})`);
      } else L.push(`- ${a.id}: #${a.workItemId} ${a.payload.from} → ${a.payload.to} (${a.reason})`);
    }
    for (const s of m.plan.skipped) L.push(`- skipped: ${s.action.type === 'create_work_item' ? `create "${s.action.payload.fields['System.Title']}"` : `#${s.action.workItemId} → ${s.action.payload.to}`}: ${s.reason}`);
  }
  if (m.boardAhead.length) {
    L.push('', `## Ticket ahead of the file — report only (${m.boardAhead.length})`, '');
    for (const x of m.boardAhead) L.push(`- ${x.id} ${x.slug}: file "${x.status}", #${x.adoId} is ${x.state}`);
  }
  if (execution) {
    L.push('', '## Result', '');
    for (const r of execution.results) L.push(`- [${r.status}] ${r.id}: ${r.detail}`);
  }
  if (links) {
    L.push('', '## File links', '');
    if (links.status === 'dry-run') L.push(`Would write ${links.count} "ado:" link(s) into ${file} (links to found tickets need --approve all or --approve links, then --execute).`);
    else {
      L.push(`Wrote ${links.written.length} link(s) into ${file}.`);
      if (links.held) L.push(`Held ${links.held} link(s) to tickets found by tag: re-run with --approve links --execute to write them.`);
      for (const f of links.failed) L.push(`- FAILED ${f.id} (line ${f.line}) → #${f.adoId}: ${f.error}`);
    }
  }
  L.push('', '_Re-runs skip linked items, so a run capped by limits.maxCreatesPerRun continues where it stopped._', '');
  return L.join('\n');
}

module.exports = { planMigration, writeLinks, renderMigration, matchItem, itemBody, titleFromSlug, tagIndex, MODULE };
