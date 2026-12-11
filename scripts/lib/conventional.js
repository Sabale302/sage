'use strict';
/**
 * Conventional Commits 1.0.0 helpers (https://www.conventionalcommits.org/en/v1.0.0/).
 * Commit header: <type>[optional scope][!]: <description>   footer: Refs: AB#<id>
 * Branch names reuse the same type vocabulary: <dev>/<type>/<id>-<slug> (template configurable).
 */

const TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert'];

const HEADER_RE = /^([a-z]+)(\(([^()\r\n]+)\))?(!)?: (\S.*)$/;

/** Conventional type for a work item: explicit override > config map by work-item type > config default. */
function inferType(workItemType, config, override) {
  if (override) {
    const t = String(override).toLowerCase();
    if (!TYPES.includes(t)) throw new Error(`commit type "${override}" is not a Conventional Commits type (${TYPES.join(', ')})`);
    return t;
  }
  const sw = (config && config.startWork) || {};
  const map = sw.typeByWorkItemType || {};
  const mapped = map[workItemType];
  if (mapped && TYPES.includes(mapped)) return mapped;
  return TYPES.includes(sw.defaultType) ? sw.defaultType : 'feat';
}

/** Lowercase ASCII slug, hyphen separated, cut at a word boundary. */
function slugify(text, maxLength = 40) {
  const slug = String(text || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length <= maxLength) return slug || 'work';
  const cut = slug.slice(0, maxLength + 1);
  const at = cut.lastIndexOf('-');
  return (at > 10 ? cut.slice(0, at) : slug.slice(0, maxLength)).replace(/-+$/g, '');
}

/** Valid git ref name (subset of git check-ref-format rules that matter for generated names). */
function isValidBranchName(name) {
  return Boolean(name) && !/(^[/.-])|([/.]$)|\.\.|\/\/|[\s~^:?*[\\]|@\{|\.lock(\/|$)/.test(name);
}

const DEFAULT_BRANCH_TEMPLATE = '{dev}/{type}/{id}-{slug}';

/**
 * Developer segment for branch names: config.startWork.devName wins, else the first word of the
 * person's display name ("Alex Morgan" -> "alex"). Returns null when nothing usable is known.
 */
function devSegment(displayName, config) {
  const sw = (config && config.startWork) || {};
  const source = sw.devName || String(displayName || '').trim().split(/\s+/)[0];
  if (!source) return null;
  const seg = slugify(source, 20);
  return seg === 'work' && !/work/i.test(source) ? null : seg;
}

function branchName({ type, id, title, dev }, config) {
  const sw = (config && config.startWork) || {};
  const template = sw.branchTemplate || DEFAULT_BRANCH_TEMPLATE;
  if (/\{dev\}/.test(template) && !dev) {
    throw new Error('branch name needs a developer name: set startWork.devName in config or pass --dev <name>');
  }
  const name = template
    .replace(/\{dev\}/g, dev || '')
    .replace(/\{type\}/g, type)
    .replace(/\{id\}/g, String(id))
    .replace(/\{slug\}/g, slugify(title, sw.slugMaxLength || 40));
  if (!isValidBranchName(name)) throw new Error(`branch name "${name}" from template "${template}" is not a valid git ref name`);
  return name;
}

/** Suggested commit message. scope optional; description defaults to the work-item title. */
function commitMessage({ type, scope, description, id, breaking = false }) {
  const desc = String(description || '').trim().replace(/\s+/g, ' ');
  const keepCase = /^[A-Z]{2}/.test(desc); // an acronym such as HOTO or API keeps its case
  const first = desc ? (keepCase ? desc : desc[0].toLowerCase() + desc.slice(1)) : '<description>';
  const header = `${type}${scope ? `(${scope})` : ''}${breaking ? '!' : ''}: ${first.replace(/\.$/, '')}`;
  return `${header}\n\nRefs: AB#${id}`;
}

/** Validate a commit message header against Conventional Commits. Returns {valid, errors, type, scope, breaking}. */
function validateCommitMessage(message) {
  const header = String(message || '').split(/\r?\n/)[0];
  const m = header.match(HEADER_RE);
  if (!m) return { valid: false, errors: ['header must look like "<type>(<scope>): <description>"'] };
  const errors = [];
  if (!TYPES.includes(m[1])) errors.push(`type "${m[1]}" is not one of ${TYPES.join(', ')}`);
  return { valid: errors.length === 0, errors, type: m[1], scope: m[3] || null, breaking: Boolean(m[4]) || /^BREAKING[ -]CHANGE: /m.test(message) };
}

module.exports = {
  TYPES,
  DEFAULT_BRANCH_TEMPLATE,
  inferType,
  slugify,
  devSegment,
  branchName,
  isValidBranchName,
  commitMessage,
  validateCommitMessage,
};
