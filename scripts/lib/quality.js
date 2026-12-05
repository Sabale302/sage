'use strict';
/** Team quality settings (config.quality) and local-backlog lookups shared by the analyzers and start-work. */
const { stripHtml, isBlank } = require('./util');

/** True when the text uses Given … When … Then (case-insensitive). */
function isGherkin(text) {
  const t = stripHtml(text || '');
  return /\bgiven\b/i.test(t) && /\bwhen\b/i.test(t) && /\bthen\b/i.test(t);
}

const acFormat = (config) => (config.quality && config.quality.acceptanceCriteriaFormat) || 'free';

/** Acceptance criteria present but not in the team's required Given/When/Then format. */
function acFormatProblem(ac, config) {
  return acFormat(config) === 'gherkin' && !isBlank(stripHtml(ac || '')) && !isGherkin(ac);
}

const dodPath = (config) => (config.quality && config.quality.definitionOfDone) || null;

/** Local backlog id linked to a ticket (snapshot.localBacklog), or null. */
function localIdFor(snapshot, workItemId) {
  const items = (snapshot.localBacklog && snapshot.localBacklog.items) || [];
  const hit = items.find((i) => i.adoId === workItemId);
  return hit ? hit.id : null;
}

module.exports = { isGherkin, acFormat, acFormatProblem, dodPath, localIdFor };
