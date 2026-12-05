'use strict';
/**
 * `sage hooks install|uninstall [--user]` — add or remove a Claude Code SessionStart hook that runs
 * `sage remind --hook`. Writes only the chosen settings.json; keeps every other setting and hook.
 * Idempotent: an existing SAGE remind hook is recognised by `sage.js" remind` in its command.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const MARKER = 'sage.js" remind';
const EVENT = 'SessionStart';
const MATCHER = 'startup|resume|clear';

function settingsPath({ user = false, repoPath = process.cwd(), home = os.homedir() } = {}) {
  return user ? path.join(home, '.claude', 'settings.json') : path.join(path.resolve(repoPath), '.claude', 'settings.json');
}

function hookCommand(sageJs, home = os.homedir()) {
  // Prefer the stable install path, so a hook survives if a repo copy is removed.
  const stable = path.join(home, '.claude', 'skills', 'sage', 'scripts', 'sage.js');
  const target = fs.existsSync(stable) ? stable : path.resolve(sageJs);
  return `node "${target.replace(/\\/g, '/')}" remind --hook`;
}

function readSettings(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`cannot parse ${file}: ${e.message} — fix it by hand, SAGE will not overwrite it`);
  }
}

const isSageHook = (h) => h && typeof h.command === 'string' && h.command.includes(MARKER);

/** Pure: returns {settings, changed, action}. */
function installInto(settings, command) {
  const out = JSON.parse(JSON.stringify(settings || {}));
  out.hooks = out.hooks || {};
  const groups = (out.hooks[EVENT] = out.hooks[EVENT] || []);
  for (const g of groups) {
    const hit = (g.hooks || []).find(isSageHook);
    if (!hit) continue;
    if (hit.command === command) return { settings: out, changed: false, action: 'already installed' };
    hit.command = command;
    hit.timeout = 15;
    return { settings: out, changed: true, action: 'updated' };
  }
  groups.push({ matcher: MATCHER, hooks: [{ type: 'command', command, timeout: 15 }] });
  return { settings: out, changed: true, action: 'installed' };
}

/** Pure: returns {settings, changed, action}. Removes empty groups/events it leaves behind. */
function uninstallFrom(settings) {
  const out = JSON.parse(JSON.stringify(settings || {}));
  const groups = out.hooks && out.hooks[EVENT];
  if (!groups) return { settings: out, changed: false, action: 'not installed' };
  let removed = 0;
  for (const g of groups) {
    const before = (g.hooks || []).length;
    g.hooks = (g.hooks || []).filter((h) => !isSageHook(h));
    removed += before - g.hooks.length;
  }
  if (!removed) return { settings: out, changed: false, action: 'not installed' };
  out.hooks[EVENT] = groups.filter((g) => g.hooks.length);
  if (!out.hooks[EVENT].length) delete out.hooks[EVENT];
  if (!Object.keys(out.hooks).length) delete out.hooks;
  return { settings: out, changed: true, action: 'removed' };
}

/** Apply install/uninstall to a settings file. Returns {file, action, changed, command}. */
function manageHook(op, { sageJs, user = false, repoPath, home } = {}) {
  if (!['install', 'uninstall'].includes(op)) throw new Error(`unknown hooks action "${op}" (use install or uninstall)`);
  const file = settingsPath({ user, repoPath, home });
  const current = readSettings(file);
  const command = hookCommand(sageJs, home);
  const res = op === 'install' ? installInto(current, command) : uninstallFrom(current);
  if (res.changed) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(res.settings, null, 2) + '\n');
  }
  return { file, action: res.action, changed: res.changed, command };
}

module.exports = { manageHook, installInto, uninstallFrom, settingsPath, hookCommand, MARKER };
