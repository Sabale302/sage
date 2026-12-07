'use strict';
/** Parent checks for a new work item: workItems.requireParent, workItems.hierarchy, workItems.parentRule. */

/**
 * The parent problem of a new `type` item, or null. `parent` is {id, type?, readError?} or null.
 * A parent that could not be read, or whose type is not known, is a problem (never a silent pass), so
 * parentRule "refuse" fails closed.
 */
function parentProblem(type, parent, config) {
  const wi = (config && config.workItems) || {};
  const allowed = (wi.hierarchy || {})[type] || [];
  const want = allowed.length ? `a parent of type ${allowed.join(' or ')}` : 'a parent';
  if (!parent) return (wi.requireParent || []).includes(type) ? `${type} needs ${want} (pass --parent <id>)` : null;
  if (parent.readError) return `parent #${parent.id} could not be read (${parent.readError}); ${type} needs ${want}`;
  if (allowed.length && !parent.type) return `the type of parent #${parent.id} is not known; ${type} needs ${want}`;
  if (allowed.length && !allowed.includes(parent.type)) return `parent #${parent.id} has type ${parent.type}; ${type} needs ${want}`;
  return null;
}

/**
 * The state check of a parent (the same for item add, start --new and item parent). `category` is the
 * parent's state category. A Removed parent is always refused; a finished one gives a warning.
 * @returns {{refused?: string, warning?: string}}
 */
function parentStateProblem(parent, category) {
  if (!parent || parent.readError) return {};
  if (category === 'Removed') return { refused: `#${parent.id} was removed ("${parent.state}"); pick an open parent.` };
  if (category === 'Completed' || category === 'Resolved') {
    return { warning: `#${parent.id} is already finished ("${parent.state}"); new work goes under an open parent` };
  }
  return {};
}

/** True when workItems.parentRule is "refuse": a parent problem stops the create. */
const parentRefuses = (config) => ((config && config.workItems) || {}).parentRule === 'refuse';

/**
 * A warning when a new non-requirement item (Task, Bug) goes under a requirement (User Story, PBI) whose
 * acceptance criteria are empty: the AC lives on the story, so the new item has no "done" to work to.
 * Only an AC read from the board counts (a string); a parent read without its fields is not judged.
 * @returns {string|null}
 */
function parentAcProblem(type, parent, config) {
  if (!parent || parent.readError || typeof parent.acceptanceCriteria !== 'string') return null;
  const req = (((config && config.workItems) || {}).types || {}).requirement || [];
  if (req.includes(type) || !req.includes(parent.type)) return null;
  if (String(parent.acceptanceCriteria).replace(/<[^>]*>|&nbsp;/g, '').trim()) return null;
  return `parent #${parent.id} (${parent.type}) has no acceptance criteria, so this ${type} has no "done" to work to; add them to #${parent.id} first`;
}

module.exports = { parentProblem, parentStateProblem, parentRefuses, parentAcProblem };
