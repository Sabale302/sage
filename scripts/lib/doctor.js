'use strict';
/**
 * `sage doctor` — environment, config, auth and connectivity checks. Prints PASS/WARN/FAIL lines.
 * Never prints secrets: only the NAME of the PAT environment variable and az exit codes are used.
 */
const { exec } = require('child_process');
const { loadConfig } = require('./config');
const { createAdapter } = require('./adapters');
const fs = require('fs');
const path = require('path');
const { loadPageMap } = require('./wiki-pages');
const localBacklog = require('./local-backlog');

/** WARN text when the local backlog file repeats an id and ticketTags has no second tag to tell the items apart. */
function duplicateIdWarning(text, lb) {
  const count = new Map();
  for (const it of localBacklog.parse(text, lb)) count.set(it.id, (count.get(it.id) || 0) + 1);
  const dup = [...count].filter(([, n]) => n > 1).map(([id]) => id);
  if (!dup.length || (lb.ticketTags || []).length > 1) return null;
  return `localBacklog: ${dup.length} id(s) occur more than once in ${lb.path} (for example ${dup[0]}), and ` +
    `ticketTags has only ${JSON.stringify(lb.ticketTags || [])}. The migration cannot tell those items apart: ` +
    `add a second tag that the tickets carry, for example '<prefix>:{slug}'.`;
}

/** Optional per-project files named in config; each is checked only when set. */
function optionalFiles(config) {
  const list = [];
  if (config.azureDevOps.wiki.pageMap) list.push({ label: 'azureDevOps.wiki.pageMap', file: config.azureDevOps.wiki.pageMap });
  if (config.quality && config.quality.definitionOfDone) list.push({ label: 'quality.definitionOfDone', file: config.quality.definitionOfDone });
  if (config.localBacklog && config.localBacklog.path) list.push({ label: 'localBacklog.path', file: config.localBacklog.path });
  for (const d of (config.notes && config.notes.dirs) || []) list.push({ label: 'notes.dirs', file: d, dir: true });
  return list;
}

// Commands are fixed strings defined in this file (no user input), run through the shell so az.cmd resolves on Windows.
function run(cmd, args, timeout = 30000) {
  return new Promise((resolve) => {
    exec([cmd, ...args].join(' '), { timeout, windowsHide: true }, (err, stdout) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || '') });
    });
  });
}

async function doctor({ configPath, env = process.env, out = console.log } = {}) {
  const lines = [];
  let configFail = false;
  let liveFail = false;
  const pass = (m) => lines.push(`PASS  ${m}`);
  const warn = (m) => lines.push(`WARN  ${m}`);
  const fail = (m) => lines.push(`FAIL  ${m}`);

  const major = parseInt(process.versions.node.split('.')[0], 10);
  if (major >= 18) pass(`Node.js ${process.versions.node}`);
  else { fail(`Node.js ${process.versions.node} — version 18.17 or newer is required`); configFail = true; }

  const git = await run('git', ['--version']);
  if (git.code === 0) pass(git.stdout.trim());
  else warn('git not found — repository evidence will be unavailable');

  const az = await run('az', ['version', '--output', 'none']);
  if (az.code === 0) {
    pass('Azure CLI installed');
    const acct = await run('az', ['account', 'show', '--output', 'none']);
    if (acct.code === 0) pass('Azure CLI signed in');
    else warn('Azure CLI not signed in (run `az login`) — needed only for auth.method azure-cli/auto without a PAT');
    const ext = await run('az', ['extension', 'show', '--name', 'azure-devops', '--output', 'none']);
    if (ext.code === 0) pass('azure-devops CLI extension installed');
    else warn('azure-devops CLI extension not installed (optional: `az extension add --name azure-devops`)');
  } else warn('Azure CLI not found — use a PAT (auth.method pat) or an MCP-produced snapshot');

  let loaded = null;
  try {
    loaded = loadConfig({ configPath });
    if (loaded.configPath) pass(`config: ${loaded.configPath}`);
    else warn('no config file found — using built-in defaults (run `node scripts/sage.js init`)');
    pass(`policies: ${loaded.policiesPath || 'built-in defaults'} (mode ${loaded.policies.mode})`);
    for (const e of loaded.validation.errors) { fail(`config: ${e}`); configFail = true; }
    for (const w of loaded.validation.warnings) warn(`config: ${w}`);
  } catch (e) {
    fail(`config could not be loaded: ${e.message}`);
    configFail = true;
  }

  if (loaded) {
    const varName = loaded.config.auth.patEnvVar || 'AZURE_DEVOPS_EXT_PAT';
    if (env[varName]) pass(`PAT environment variable ${varName} is set (value not shown)`);
    else warn(`PAT environment variable ${varName} is not set`);
    pass(`auth.method: ${loaded.config.auth.method}`);
    for (const { label, file, dir } of optionalFiles(loaded.config)) {
      const abs = path.resolve(loaded.config.git.repoPath || '.', file);
      const ok = fs.existsSync(abs) && (dir ? fs.statSync(abs).isDirectory() : fs.statSync(abs).isFile());
      if (ok) pass(`${label}: ${file}`);
      else warn(`${label}: ${file} not found (looked in ${abs})`);
    }
    const pm = loaded.config.azureDevOps.wiki.pageMap;
    if (pm) {
      try {
        const n = Object.keys(loadPageMap(path.resolve(loaded.config.git.repoPath || '.', pm))).length;
        pass(`wiki page map has ${n} path prefix(es)`);
      } catch (e) {
        if (fs.existsSync(path.resolve(loaded.config.git.repoPath || '.', pm))) { fail(`wiki page map: ${e.message}`); configFail = true; }
      }
    }
    const lb = loaded.config.localBacklog || {};
    const lbFile = lb.path && path.resolve(loaded.config.git.repoPath || '.', lb.path);
    if (lbFile && fs.existsSync(lbFile)) {
      const w = duplicateIdWarning(fs.readFileSync(lbFile, 'utf8'), lb);
      if (w) warn(w);
    }
    if (loaded.validation.liveReady && !configFail) {
      const { adapter, method, reason } = await createAdapter(loaded.config, loaded.validation, { env });
      if (!adapter || typeof adapter.getProject !== 'function') {
        warn(`live connection not attempted: ${reason || `auth method ${method}`}`);
      } else {
        try {
          const p = await adapter.getProject();
          pass(`connected to Azure DevOps project "${p.name}" via ${method}`);
        } catch (e) {
          fail(`Azure DevOps connectivity (${method}): ${e.message}`);
          liveFail = true;
        }
      }
    } else warn('live Azure DevOps checks skipped — organization/project not configured');
  }
  for (const l of lines) out(l);
  const code = configFail ? 1 : liveFail ? 2 : 0;
  out(code === 0 ? '\nDoctor finished: no failures.' : '\nDoctor finished with failures.');
  return code;
}

module.exports = { doctor, duplicateIdWarning };
