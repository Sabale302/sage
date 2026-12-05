'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;

const STOPWORDS = new Set(
  ('the a an and or of to in on for with without from by at as is are be been was were it this that ' +
    'into onto via per new add adds added update updates updated fix fixes fixed make makes use using ' +
    'when should can will not all any some more less get set')
    .split(/\s+/)
);

function toDate(x) {
  if (x === null || x === undefined || x === '') return null;
  const d = x instanceof Date ? x : new Date(x);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Whole or fractional days from a to b (b - a). Returns null when either date is missing. */
function daysBetween(a, b) {
  const da = toDate(a);
  const db = toDate(b);
  if (!da || !db) return null;
  return (db.getTime() - da.getTime()) / DAY_MS;
}

function isoDate(x) {
  const d = toDate(x);
  return d ? d.toISOString().slice(0, 10) : 'n/a';
}

function stripHtml(s) {
  if (!s) return '';
  return String(s)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isBlank(s) {
  return stripHtml(s || '').trim() === '';
}

function tokens(s) {
  return stripHtml(s || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

function jaccard(a, b) {
  const A = new Set(a);
  const B = new Set(b);
  if (A.size === 0 && B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

function textSimilarity(a, b) {
  return jaccard(tokens(a), tokens(b));
}

function uniq(arr) {
  return [...new Set(arr)];
}

function truncate(s, n) {
  const str = String(s || '');
  return str.length > n ? str.slice(0, Math.max(0, n - 1)) + '…' : str;
}

function groupBy(arr, fn) {
  const out = new Map();
  for (const x of arr) {
    const k = fn(x);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(x);
  }
  return out;
}

/** Stable short hash (FNV-1a, hex) for idempotency keys — not cryptographic. */
function shortHash(s) {
  let h = 0x811c9dc5;
  const str = String(s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function deepMerge(base, override) {
  if (override === undefined) return base;
  if (Array.isArray(base) || Array.isArray(override) || typeof base !== 'object' || base === null ||
      typeof override !== 'object' || override === null) {
    return override;
  }
  const out = { ...base };
  for (const [k, v] of Object.entries(override)) out[k] = k in base ? deepMerge(base[k], v) : v;
  return out;
}

function get(obj, path, dflt) {
  let cur = obj;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined || !(part in Object(cur))) return dflt;
    cur = cur[part];
  }
  return cur === undefined || cur === null ? dflt : cur;
}

function round(n, digits = 1) {
  if (n === null || n === undefined || Number.isNaN(n)) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

module.exports = {
  DAY_MS,
  toDate,
  daysBetween,
  isoDate,
  stripHtml,
  escapeHtml,
  isBlank,
  tokens,
  jaccard,
  textSimilarity,
  uniq,
  truncate,
  groupBy,
  shortHash,
  deepMerge,
  get,
  round,
};
