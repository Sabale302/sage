#!/usr/bin/env node
'use strict';
/**
 * S.A.G.E. skill installer (zero dependencies).
 *
 *   node scripts/install.js [--target <dir>] [--commands-target <dir>] [--mode copy|link]
 *                           [--dry-run] [--uninstall] [--force] [--no-commands]
 *
 * Defaults: skill  -> ~/.claude/skills/sage
 *           commands -> ~/.claude/commands/   (sage*.md from ./commands)
 *
 * Copies: SKILL.md, references/, workflows/, modules/, scripts/, config/ (example + policies only),
 *         package.json, README.md, LICENSE.
 * Never copies: tests/, .sage/, node_modules/, config/config.yaml or *.local.yaml (user data).
 * link mode: creates a directory junction (Windows) / symlink (others) to this repository instead of copying.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = path.resolve(__dirname, '..');
const MARKER = '.sage-install.json';
const INCLUDE = ['SKILL.md', 'README.md', 'LICENSE', 'CHANGELOG.md', 'package.json', 'commands', 'references', 'workflows', 'modules', 'scripts', 'config'];
const SKIP_NAMES = new Set(['node_modules', '.sage', 'tests', '.git']);
const isUserConfig = (rel) => {
  const n = rel.replace(/\\/g, '/');
  return n === 'config/config.yaml' || /\.local\.ya?ml$/i.test(n) || /(^|\/)\.env/.test(n);
};

function parseArgs(argv) {
  const opts = {
    target: path.join(os.homedir(), '.claude', 'skills', 'sage'),
    commandsTarget: path.join(os.homedir(), '.claude', 'commands'),
    mode: 'copy',
    dryRun: false,
    uninstall: false,
    force: false,
    commands: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--target') opts.target = path.resolve(val());
    else if (a === '--commands-target') opts.commandsTarget = path.resolve(val());
    else if (a === '--mode') opts.mode = val();
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--uninstall') opts.uninstall = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--no-commands') opts.commands = false;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!['copy', 'link'].includes(opts.mode)) throw new Error('--mode must be copy or link');
  return opts;
}

const log = (dry, msg) => console.log(`${dry ? '[dry-run] ' : ''}${msg}`);

function isSageInstall(dir) {
  try {
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink()) {
      const real = fs.realpathSync(dir);
      return fs.existsSync(path.join(real, 'SKILL.md')) && /name:\s*sage\b/.test(fs.readFileSync(path.join(real, 'SKILL.md'), 'utf8'));
    }
    if (fs.existsSync(path.join(dir, MARKER))) return true;
    const skill = path.join(dir, 'SKILL.md');
    return fs.existsSync(skill) && /^name:\s*sage\s*$/m.test(fs.readFileSync(skill, 'utf8'));
  } catch {
    return false;
  }
}

function isLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function removePath(p, dry) {
  if (!fs.existsSync(p) && !isLink(p)) return;
  log(dry, `remove ${p}`);
  if (dry) return;
  if (isLink(p)) fs.unlinkSync(p); // junction/symlink: remove the link only, never the target
  else fs.rmSync(p, { recursive: true, force: true });
}

function copyTree(src, dst, rel, dry, counter) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    if (SKIP_NAMES.has(path.basename(src))) return;
    if (!dry) fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src)) copyTree(path.join(src, name), path.join(dst, name), path.join(rel, name), dry, counter);
  } else if (st.isFile()) {
    if (isUserConfig(rel)) {
      log(dry, `skip (user data) ${rel}`);
      return;
    }
    if (!dry) fs.copyFileSync(src, dst);
    counter.files++;
  }
}

function commandFiles() {
  const dir = path.join(SRC, 'commands');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^sage.*\.md$/.test(f));
}

function install(opts) {
  const dry = opts.dryRun;
  if (path.resolve(opts.target) === SRC) throw new Error('target is the source repository itself');
  if (!fs.existsSync(path.join(SRC, 'SKILL.md'))) throw new Error(`SKILL.md not found in ${SRC}`);

  if (fs.existsSync(opts.target) || isLink(opts.target)) {
    if (!isSageInstall(opts.target) && !opts.force) {
      throw new Error(`${opts.target} exists and is not a SAGE install — refusing to overwrite (use --force)`);
    }
    removePath(opts.target, dry);
  }
  if (!dry) fs.mkdirSync(path.dirname(opts.target), { recursive: true });

  if (opts.mode === 'link') {
    log(dry, `link ${opts.target} -> ${SRC} (${process.platform === 'win32' ? 'junction' : 'symlink'})`);
    if (!dry) fs.symlinkSync(SRC, opts.target, process.platform === 'win32' ? 'junction' : 'dir');
  } else {
    const counter = { files: 0 };
    if (!dry) fs.mkdirSync(opts.target, { recursive: true });
    for (const item of INCLUDE) {
      const src = path.join(SRC, item);
      if (!fs.existsSync(src)) continue;
      copyTree(src, path.join(opts.target, item), item, dry, counter);
    }
    if (!dry) {
      fs.writeFileSync(
        path.join(opts.target, MARKER),
        JSON.stringify({ name: 'sage', installedAt: new Date().toISOString(), source: SRC, mode: 'copy' }, null, 2) + '\n'
      );
    }
    log(dry, `copied ${counter.files} files to ${opts.target}`);
  }

  if (opts.commands) {
    const files = commandFiles();
    if (!dry) fs.mkdirSync(opts.commandsTarget, { recursive: true });
    for (const f of files) {
      const dst = path.join(opts.commandsTarget, f);
      log(dry, `command ${f} -> ${dst}`);
      if (!dry) fs.copyFileSync(path.join(SRC, 'commands', f), dst);
    }
  }

  console.log('');
  console.log(`${dry ? 'Dry run complete' : 'Installed'}: skill "sage" at ${opts.target}`);
  console.log(`Next: node "${path.join(opts.target, 'scripts', 'sage.js')}" doctor`);
}

function uninstall(opts) {
  const dry = opts.dryRun;
  if (fs.existsSync(opts.target) || isLink(opts.target)) {
    if (!isSageInstall(opts.target) && !opts.force) {
      throw new Error(`${opts.target} is not a SAGE install — refusing to remove (use --force)`);
    }
    removePath(opts.target, dry);
  } else {
    log(dry, `nothing at ${opts.target}`);
  }
  if (opts.commands) {
    for (const f of commandFiles()) {
      const dst = path.join(opts.commandsTarget, f);
      if (fs.existsSync(dst)) removePath(dst, dry);
    }
  }
  console.log(`${dry ? 'Dry run complete' : 'Uninstalled'}: ${opts.target}`);
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(1);
  }
  if (opts.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].replace(/^[\s\S]*?\/\*\*/, '').replace(/^ \* ?/gm, ''));
    return;
  }
  try {
    if (opts.uninstall) uninstall(opts);
    else install(opts);
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { parseArgs, isUserConfig, isSageInstall, INCLUDE, SKIP_NAMES };
