'use strict';
/**
 * Ticket body templates (`capture.bodyTemplates`): fixed sections for each work item type, so every new ticket
 * of that type has the same structure. The agent passes only the text of each section; the engine writes the
 * headings. Used by `sage item add` and `sage start --new`.
 *
 *   capture:
 *     bodyTemplates:
 *       Bug:
 *         field: Microsoft.VSTS.TCM.ReproSteps   # optional; the field the form shows (default System.Description)
 *         sections: [Steps, Expected, Actual, Environment]
 *
 * Each section is one flag: --section-<slug> "text", where <slug> is the section name in lower case with
 * dashes ("Out of scope" → --section-out-of-scope). A section that is not given is left out, with a warning.
 */

const { escapeHtml } = require('./util');

const FLAG_PREFIX = 'section-';
const DESCRIPTION_FIELD = 'System.Description';

/** "Out of scope" → "out-of-scope". */
const slugOf = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** The section values from CLI flags: { slug: text } for every --section-<slug> flag. */
function sectionFlags(flags) {
  const out = {};
  for (const [k, v] of Object.entries(flags || {})) {
    if (k.startsWith(FLAG_PREFIX) && k.length > FLAG_PREFIX.length) out[k.slice(FLAG_PREFIX.length)] = v === true ? '' : String(v);
  }
  return out;
}

/** The template for a work item type (exact name first, then case-insensitive), or null. */
function templateFor(type, config) {
  const all = ((config && config.capture) || {}).bodyTemplates || {};
  if (!type) return null;
  const key = Object.prototype.hasOwnProperty.call(all, type) ? type : Object.keys(all).find((k) => k.toLowerCase() === String(type).toLowerCase());
  const t = key ? all[key] : null;
  if (!t || !Array.isArray(t.sections) || !t.sections.length) return null;
  return { field: t.field || DESCRIPTION_FIELD, sections: t.sections.map((name) => ({ name: String(name), slug: slugOf(name) })) };
}

const flagList = (tpl) => tpl.sections.map((s) => `--${FLAG_PREFIX}${s.slug}`).join(', ');

/**
 * The ticket body for a new ticket.
 * @param type  work item type
 * @param description  optional free text that goes before the sections
 * @param sections  { slug: text } (from sectionFlags)
 * @param toHtml  plain text → HTML paragraphs (the caller's own, so the output matches the rest of its fields)
 * @returns { template: boolean, field, html, text, warnings }
 *   field: where the body goes (System.Description, or the template's field); text: the plain text, for length checks.
 * Throws on a section flag that the type's template does not have (or when the type has no template).
 */
function renderBody({ type, description = '', sections = {} }, config, toHtml) {
  const given = Object.entries(sections || {});
  const tpl = templateFor(type, config);
  const desc = String(description || '').trim();
  if (!tpl) {
    if (given.length) {
      throw new Error(`"${type}" has no body template (capture.bodyTemplates), so --${FLAG_PREFIX}* flags do not apply. Put the text in --description.`);
    }
    return { template: false, field: DESCRIPTION_FIELD, html: desc ? toHtml(desc) : '', text: desc, warnings: [] };
  }
  const known = new Set(tpl.sections.map((s) => s.slug));
  const unknown = given.filter(([slug]) => !known.has(slug)).map(([slug]) => `--${FLAG_PREFIX}${slug}`);
  if (unknown.length) throw new Error(`${unknown.join(', ')}: not a section of the "${type}" template. Its sections are: ${flagList(tpl)}.`);
  const parts = desc ? [toHtml(desc)] : [];
  const texts = desc ? [desc] : [];
  const missing = [];
  for (const s of tpl.sections) {
    const v = String((sections || {})[s.slug] || '').trim();
    if (!v) {
      missing.push(`--${FLAG_PREFIX}${s.slug}`);
      continue;
    }
    parts.push(`<p><b>${escapeHtml(s.name)}</b></p>${toHtml(v)}`);
    texts.push(v);
  }
  const warnings = missing.length ? [`the "${type}" template has sections that were not given, so they are left out: ${missing.join(', ')}`] : [];
  return { template: true, field: tpl.field, html: parts.join(''), text: texts.join('\n\n'), warnings };
}

/** Config check: errors for capture.bodyTemplates. */
function validateBodyTemplates(bodyTemplates) {
  const errors = [];
  if (bodyTemplates === undefined || bodyTemplates === null) return errors;
  if (typeof bodyTemplates !== 'object' || Array.isArray(bodyTemplates)) return ['capture.bodyTemplates must be a map of work item type → { sections, field }'];
  for (const [type, t] of Object.entries(bodyTemplates)) {
    const at = `capture.bodyTemplates["${type}"]`;
    if (!t || typeof t !== 'object' || Array.isArray(t)) {
      errors.push(`${at} must be a map with "sections" (a list of section names) and an optional "field"`);
      continue;
    }
    if (!Array.isArray(t.sections) || !t.sections.length || t.sections.some((s) => typeof s !== 'string' || !slugOf(s))) {
      errors.push(`${at}.sections must be a non-empty list of section names`);
    } else {
      const slugs = t.sections.map(slugOf);
      const dup = slugs.find((s, i) => slugs.indexOf(s) !== i);
      if (dup) errors.push(`${at}.sections: two sections give the same flag --${FLAG_PREFIX}${dup}`);
    }
    if (t.field !== undefined && t.field !== null && (typeof t.field !== 'string' || !/^[A-Za-z][\w]*(\.[\w]+)+$/.test(t.field))) {
      errors.push(`${at}.field must be a field reference name, e.g. Microsoft.VSTS.TCM.ReproSteps`);
    }
  }
  return errors;
}

module.exports = { renderBody, sectionFlags, templateFor, validateBodyTemplates, slugOf, FLAG_PREFIX, DESCRIPTION_FIELD };
