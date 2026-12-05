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

/** True when workItems.parentRule is "refuse": a parent problem stops the create. */
const parentRefuses = (config) => ((config && config.workItems) || {}).parentRule === 'refuse';

module.exports = { parentProblem, parentRefuses };
