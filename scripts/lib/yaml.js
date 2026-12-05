'use strict';
/**
 * Minimal YAML-subset parser (zero dependencies).
 *
 * Supports what SAGE configuration files use:
 *   - nested block mappings and sequences (space indentation)
 *   - sequences of scalars and sequences of mappings ("- key: value")
 *   - flow sequences [a, b, "c"] and empty flow mapping {}
 *   - quoted / unquoted scalars, numbers, booleans, null (~)
 *   - literal (|) and folded (>) block scalars
 *   - full-line and trailing comments
 * It intentionally does NOT support anchors, aliases, tags or multi-document streams.
 */

class YamlError extends Error {
  constructor(message, lineNo) {
    super(lineNo ? `YAML line ${lineNo}: ${message}` : message);
    this.name = 'YamlError';
    this.lineNo = lineNo;
  }
}

function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).replace(/\s+$/, '');
    }
  }
  return line.replace(/\s+$/, '');
}

function splitFlow(inner) {
  const parts = [];
  let cur = '';
  let quote = null;
  for (const ch of inner) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ',') {
      parts.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim() !== '') parts.push(cur.trim());
  return parts;
}

function parseScalar(raw, lineNo) {
  const s = raw.trim();
  if (s === '' || s === '~' || s === 'null' || s === 'Null' || s === 'NULL') return null;
  if (s === 'true' || s === 'True' || s === 'TRUE') return true;
  if (s === 'false' || s === 'False' || s === 'FALSE') return false;
  if (s === '{}') return {};
  if (s === '[]') return [];
  if (s.startsWith('[')) {
    if (!s.endsWith(']')) throw new YamlError('unterminated flow sequence', lineNo);
    return splitFlow(s.slice(1, -1)).map((p) => parseScalar(p, lineNo));
  }
  if (s.startsWith('{')) throw new YamlError('flow mappings other than {} are not supported', lineNo);
  if (s.startsWith('"')) {
    if (!s.endsWith('"') || s.length < 2) throw new YamlError('unterminated double-quoted string', lineNo);
    return JSON.parse(s);
  }
  if (s.startsWith("'")) {
    if (!s.endsWith("'") || s.length < 2) throw new YamlError('unterminated single-quoted string', lineNo);
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (/^[-+]?\d+$/.test(s)) return parseInt(s, 10);
  if (/^[-+]?(\d+\.\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return parseFloat(s);
  return s;
}

/** Find the "key: value" separator outside quotes. Returns index or -1. */
function findKeySep(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if ((ch === '"' || ch === "'") && i === 0) {
      quote = ch;
      continue;
    }
    if (ch === ':' && (i === text.length - 1 || text[i + 1] === ' ')) return i;
  }
  return -1;
}

function parseKey(rawKey, lineNo) {
  const k = rawKey.trim();
  if (k.startsWith('"') || k.startsWith("'")) return String(parseScalar(k, lineNo));
  return k;
}

function parse(text) {
  const lines = String(text)
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((raw, i) => {
      if (/^ *\t/.test(raw)) throw new YamlError('tabs are not allowed for indentation', i + 1);
      return { raw, no: i + 1 };
    });

  const meaningful = (idx) => {
    while (idx < lines.length) {
      const t = stripComment(lines[idx].raw).trim();
      if (t !== '' && t !== '---') return idx;
      idx++;
    }
    return idx;
  };
  const indentOf = (idx) => lines[idx].raw.match(/^ */)[0].length;
  const textOf = (idx) => stripComment(lines[idx].raw).trim();
  const isSeqItem = (t) => t === '-' || t.startsWith('- ');

  function readBlockScalar(startIdx, parentIndent, style, chomp) {
    const out = [];
    let idx = startIdx;
    let blockIndent = null;
    while (idx < lines.length) {
      const raw = lines[idx].raw;
      if (raw.trim() === '') {
        out.push('');
        idx++;
        continue;
      }
      const ind = raw.match(/^ */)[0].length;
      if (ind <= parentIndent) break;
      if (blockIndent === null) blockIndent = ind;
      out.push(raw.slice(Math.min(ind, blockIndent)));
      idx++;
    }
    while (out.length && out[out.length - 1] === '') out.pop();
    let value = style === '>' ? out.join('\n').replace(/([^\n])\n(?=[^\n])/g, '$1 ') : out.join('\n');
    if (out.length && chomp !== '-') value += '\n';
    return [value, idx];
  }

  function parseValueAfterKey(rest, idx, indent, lineNo) {
    const r = rest.trim();
    const block = r.match(/^([|>])([-+]?)$/);
    if (block) return readBlockScalar(idx + 1, indent, block[1], block[2]);
    if (r !== '') return [parseScalar(r, lineNo), idx + 1];
    const nextIdx = meaningful(idx + 1);
    if (nextIdx < lines.length) {
      const ni = indentOf(nextIdx);
      if (ni > indent || (ni === indent && isSeqItem(textOf(nextIdx)))) return parseBlock(nextIdx, ni);
    }
    return [null, idx + 1];
  }

  function parseBlock(idx, indent) {
    idx = meaningful(idx);
    if (idx >= lines.length) return [null, idx];
    return isSeqItem(textOf(idx)) ? parseSeq(idx, indent) : parseMap(idx, indent);
  }

  function parseMap(idx, indent, initial) {
    const obj = initial || {};
    while (true) {
      idx = meaningful(idx);
      if (idx >= lines.length) break;
      const ind = indentOf(idx);
      if (ind < indent) break;
      const no = lines[idx].no;
      if (ind > indent) throw new YamlError('unexpected indentation', no);
      const text = textOf(idx);
      if (isSeqItem(text)) break;
      const sep = findKeySep(text);
      if (sep < 0) throw new YamlError(`expected "key: value", got "${text}"`, no);
      const key = parseKey(text.slice(0, sep), no);
      if (Object.prototype.hasOwnProperty.call(obj, key)) throw new YamlError(`duplicate key "${key}"`, no);
      const [val, next] = parseValueAfterKey(text.slice(sep + 1), idx, indent, no);
      obj[key] = val;
      idx = next;
    }
    return [obj, idx];
  }

  function parseSeq(idx, indent) {
    const arr = [];
    while (true) {
      idx = meaningful(idx);
      if (idx >= lines.length) break;
      const ind = indentOf(idx);
      if (ind < indent) break;
      const no = lines[idx].no;
      const text = textOf(idx);
      if (ind > indent) throw new YamlError('unexpected indentation in sequence', no);
      if (!isSeqItem(text)) break;
      const rest = text === '-' ? '' : text.slice(2).trimStart();
      if (rest === '') {
        const nextIdx = meaningful(idx + 1);
        if (nextIdx < lines.length && indentOf(nextIdx) > indent) {
          const [val, next] = parseBlock(nextIdx, indentOf(nextIdx));
          arr.push(val);
          idx = next;
        } else {
          arr.push(null);
          idx++;
        }
        continue;
      }
      const sep = rest.startsWith('[') ? -1 : findKeySep(rest);
      if (sep > 0) {
        // "- key: value" starts a mapping whose sibling keys align with the first key.
        const lineText = lines[idx].raw;
        const itemIndent = lineText.indexOf(rest, ind + 1);
        const key = parseKey(rest.slice(0, sep), no);
        const [val, next] = parseValueAfterKey(rest.slice(sep + 1), idx, itemIndent, no);
        const [obj, after] = parseMap(next, itemIndent, { [key]: val });
        arr.push(obj);
        idx = after;
      } else {
        arr.push(parseScalar(rest, no));
        idx++;
      }
    }
    return [arr, idx];
  }

  const start = meaningful(0);
  if (start >= lines.length) return {};
  const [value, end] = parseBlock(start, indentOf(start));
  const trailing = meaningful(end);
  if (trailing < lines.length) {
    throw new YamlError('could not parse remaining content (check indentation)', lines[trailing].no);
  }
  return value;
}

module.exports = { parse, YamlError };
