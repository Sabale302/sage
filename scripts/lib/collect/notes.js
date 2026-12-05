'use strict';
/**
 * Work notes (config.notes.dirs): markdown files that record what was done, e.g. phase or session notes.
 * Local and read-only. For each note: path, ticket ids it mentions (#123 / AB#123), local backlog ids it
 * mentions, last-modified time and its outcome section (first heading matching outcome/result/reconcile/summary).
 */
const fs = require('fs');
const path = require('path');
const ids = require('../ids');

const OUTCOME_HEADING = /^#{1,4}\s+(outcomes?|results?|reconcile|reconciliation|summary|what changed|done)\b.*$/im;
const MAX_OUTCOME = 1500;

function walk(dir, out, max) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (out.length >= max) return;
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out, max);
    else if (/\.md$/i.test(e.name)) out.push(full);
  }
}

/** Body of the first outcome-like section, up to the next heading of any level. */
function outcomeOf(text) {
  const m = OUTCOME_HEADING.exec(text);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length).replace(/^\r?\n/, '');
  const next = /^#{1,6}\s/m.exec(rest);
  const body = (next ? rest.slice(0, next.index) : rest).trim();
  return body ? body.slice(0, MAX_OUTCOME) : null;
}

/**
 * @param localIds Set of local backlog ids to look for (from the local backlog file), may be empty
 * @returns {{available: boolean, dirs: string[], notes: {path, ids, localIds, mtime, outcome}[], truncated: boolean}}
 */
function collectNotes({ repoPath = '.', config, localIds = new Set() }) {
  const dirs = (config.notes && config.notes.dirs) || [];
  const max = (config.notes && config.notes.maxFiles) || 500;
  if (!dirs.length) return { available: false, dirs: [], notes: [], truncated: false };
  const files = [];
  for (const d of dirs) walk(path.resolve(repoPath, d), files, max + 1);
  const truncated = files.length > max;
  const notes = files.slice(0, max).map((file) => {
    const text = fs.readFileSync(file, 'utf8');
    return {
      path: path.relative(path.resolve(repoPath), file).replace(/\\/g, '/'),
      ids: ids.idsFromText(text, config),
      localIds: [...localIds].filter((id) => text.includes(id)),
      mtime: fs.statSync(file).mtime.toISOString(),
      outcome: outcomeOf(text),
    };
  });
  return { available: true, dirs, notes, truncated };
}

/** Notes that mention a work item (by ticket id, or by the local backlog id linked to it), newest first. */
function notesFor(snapshot, workItemId, localId = null) {
  const list = (snapshot.notes && snapshot.notes.notes) || [];
  return list
    .filter((n) => (n.ids || []).includes(workItemId) || (localId && (n.localIds || []).includes(localId)))
    .sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
}

module.exports = { collectNotes, notesFor, outcomeOf };
