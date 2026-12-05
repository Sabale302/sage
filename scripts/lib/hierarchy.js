'use strict';
/** Parent checks for a new work item: workItems.requireParent, workItems.hierarchy, workItems.parentRule. */

/** The parent problem of a new `type` item, or null. `parent` is {id, type?} or null. */
function parentProblem(type, parent, config) {
  const wi = (config && config.workItems) || {};
  const allowed = (wi.hierarchy || {})[type] || [];
  const want = allowed.length ? `a parent of type ${allowed.join(' or ')}` : 'a parent';
  if (!parent) return (wi.requireParent || []).includes(type) ? `${type} needs ${want} (pass --parent <id>)` : null;
  if (allowed.length && parent.type && !allowed.includes(parent.type)) return `parent #${parent.id} has type ${parent.type}; ${type} needs ${want}`;
  return null;
}

/** True when workItems.parentRule is "refuse": a parent problem stops the create. */
const parentRefuses = (config) => ((config && config.workItems) || {}).parentRule === 'refuse';

module.exports = { parentProblem, parentRefuses };
