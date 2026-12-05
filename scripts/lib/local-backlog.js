'use strict';
/**
 * Local backlog file (markdown) ↔ Azure DevOps tickets. Pure text functions; the caller does file I/O.
 * Item format is configurable (config.localBacklog):
 *   itemHeading  regex with 2 groups: (slug/title, local id)     default: "## <slug>  <!-- id: <id> -->"
 *   statusLine   regex with 1 group:  (status)                   default: "- **status:** <status>"
 *   linkLabel    label of the ticket link line                   default: "- **ado:** #<ticket id>"
 *   tagLine      regex with 1 group:  (tag list; first word used)  default: "- **tag:** <tag>"
 *   titleLine    regex with 1 group:  (human title)               default: "- **title:** <title>"
 */

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function regexes(cfg) {
  const label = escapeRe(cfg.linkLabel || 'ado');
  return {
    heading: new RegExp(cfg.itemHeading),
    status: new RegExp(cfg.statusLine, 'i'),
    link: new RegExp(`^-\\s+\\*\\*${label}:\\*\\*\\s*(?:AB)?#?(\\d+)`, 'i'),
    tag: cfg.tagLine ? new RegExp(cfg.tagLine, 'i') : null,
    title: cfg.titleLine ? new RegExp(cfg.titleLine, 'i') : null,
  };
}

/** Indexes of lines inside fenced code blocks (``` or ~~~), fences included — e.g. an item template. */
function fencedLines(lines) {
  const inside = new Set();
  let fence = null;
  lines.forEach((line, i) => {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      inside.add(i);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.trim().slice(m[1].length).trim()) fence = null;
    } else if (m) {
      fence = m[1];
      inside.add(i);
    }
  });
  return inside;
}

/**
 * @returns {{id, slug, status, tag, title, adoId, line, endLine}[]} line = 1-based heading line; endLine = 1-based last line
 * of the item. Code blocks are ignored.
 */
function parse(text, cfg) {
  const re = regexes(cfg);
  const items = [];
  let cur = null;
  const lines = String(text || '').split(/\r?\n/);
  const fenced = fencedLines(lines);
  lines.forEach((line, i) => {
    if (fenced.has(i)) return;
    const h = re.heading.exec(line);
    if (h) {
      if (cur) cur.endLine = i;
      cur = { id: h[2], slug: h[1].trim(), status: null, tag: null, title: null, adoId: null, line: i + 1, endLine: lines.length };
      items.push(cur);
      return;
    }
    if (!cur) return;
    if (/^#{1,2}\s/.test(line)) {
      cur.endLine = i;
      cur = null; // a heading that is not a backlog item ends the current item
      return;
    }
    const s = cur.status === null && re.status.exec(line);
    if (s) cur.status = s[1].toLowerCase();
    const l = cur.adoId === null && re.link.exec(line);
    if (l) cur.adoId = parseInt(l[1], 10);
    const t = cur.tag === null && re.tag && re.tag.exec(line);
    if (t) cur.tag = String(t[1]).replace(/[`*]/g, '').trim().split(/[\s,;]+/)[0].toLowerCase() || null;
    const ti = cur.title === null && re.title && re.title.exec(line);
    if (ti) cur.title = String(ti[1]).trim() || null;
  });
  return items;
}

/**
 * Write "- **<label>:** #<adoId>" into the item: replaces an existing link line, else inserts it after the
 * status line, else right after the heading. Keeps the file's line endings.
 * opts.line (1-based heading line) picks one item when the same local id occurs twice.
 * @returns {{text: string, changed: boolean, previous: number|null}}
 */
function link(text, localId, adoId, cfg, opts = {}) {
  const re = regexes(cfg);
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = String(text).split(/\r?\n/);
  const fenced = fencedLines(lines);
  const start = lines.findIndex((l, i) => {
    if (fenced.has(i)) return false;
    const h = re.heading.exec(l);
    return h && h[2] === localId && (!opts.line || i === opts.line - 1);
  });
  if (start < 0) throw new Error(`local backlog item "${localId}"${opts.line ? ` at line ${opts.line}` : ''} not found`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (re.heading.test(lines[i]) || /^#{1,2}\s/.test(lines[i])) {
      end = i;
      break;
    }
  }
  const newLine = `- **${cfg.linkLabel || 'ado'}:** #${adoId}`;
  let statusAt = -1;
  for (let i = start + 1; i < end; i++) {
    const l = re.link.exec(lines[i]);
    if (l) {
      const previous = parseInt(l[1], 10);
      if (previous === adoId) return { text, changed: false, previous };
      lines[i] = newLine;
      return { text: lines.join(eol), changed: true, previous };
    }
    if (statusAt < 0 && re.status.test(lines[i])) statusAt = i;
  }
  lines.splice(statusAt >= 0 ? statusAt + 1 : start + 1, 0, newLine);
  return { text: lines.join(eol), changed: true, previous: null };
}

/**
 * Compare local items with their tickets.
 * @param items parse() output
 * @param workItems Map id → work item (may be empty when Azure DevOps is unavailable)
 * @param isDoneFn (workItem) → boolean
 * @returns {{unlinked, missing, mismatches: {item, workItem, kind: 'local-open-ticket-done'|'local-done-ticket-open'}[], linked}}
 */
function compare(items, workItems, isDoneFn, cfg) {
  const done = new Set((cfg.doneStatuses || []).map((s) => s.toLowerCase()));
  const out = { unlinked: [], missing: [], mismatches: [], linked: 0 };
  for (const item of items) {
    if (!item.adoId) {
      if (!done.has(item.status)) out.unlinked.push(item);
      continue;
    }
    out.linked++;
    const wi = workItems.get(item.adoId);
    if (!wi) {
      if (workItems.size) out.missing.push(item);
      continue;
    }
    const localDone = done.has(item.status);
    const ticketDone = isDoneFn(wi);
    if (!localDone && ticketDone) out.mismatches.push({ item, workItem: wi, kind: 'local-open-ticket-done' });
    if (localDone && !ticketDone) out.mismatches.push({ item, workItem: wi, kind: 'local-done-ticket-open' });
  }
  return out;
}

function render(result, { path: file, live }) {
  const out = [`# Local backlog ↔ Azure DevOps (${file})`, ''];
  out.push(`${result.linked} item(s) linked to a ticket, ${result.unlinked.length} open item(s) without one.`);
  if (!live) out.push('', '_Azure DevOps not available: ticket states were not checked._');
  if (result.unlinked.length) {
    out.push('', '## Open items without a ticket');
    for (const i of result.unlinked) out.push(`- ${i.slug} (\`${i.id}\`, status ${i.status || 'unknown'}, line ${i.line})`);
  }
  if (result.mismatches.length) {
    out.push('', '## Status differs');
    for (const m of result.mismatches) {
      const what = m.kind === 'local-open-ticket-done' ? `local "${m.item.status}" but ticket is ${m.workItem.state}` : `local "${m.item.status}" but ticket is still ${m.workItem.state}`;
      out.push(`- ${m.item.slug} (\`${m.item.id}\`) ↔ #${m.workItem.id}: ${what}`);
    }
  }
  if (result.missing.length) {
    out.push('', '## Linked ticket not found');
    for (const i of result.missing) out.push(`- ${i.slug} (\`${i.id}\`) → #${i.adoId}`);
  }
  if (live && !result.unlinked.length && !result.mismatches.length && !result.missing.length) out.push('', 'Everything matches.');
  return out.join('\n') + '\n';
}

module.exports = { parse, link, compare, render };
