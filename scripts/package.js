#!/usr/bin/env node
'use strict';
/**
 * Build a drop-in download of the SAGE skill (zero dependencies).
 *
 *   node scripts/package.js [--out dist]
 *
 * Produces one drop-in skill folder:
 *   dist/sage-<version>/sage/...            the skill, incl. INSTALL.md and commands/ (routed by SKILL.md)
 *   dist/sage-<version>.zip                 the same, zipped (top-level folder "sage/")
 * A user copies `sage` into their ~/.claude/skills folder and the skill is ready.
 * Never includes tests/, .sage/, config/config.yaml, *.local.yaml, .env or install markers.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { INCLUDE, SKIP_NAMES, isUserConfig } = require('./install');

const SRC = path.resolve(__dirname, '..');

// ---- staging ---------------------------------------------------------------------------------------

function copyTree(src, dst, rel, files) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    if (SKIP_NAMES.has(path.basename(src))) return;
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src).sort()) copyTree(path.join(src, name), path.join(dst, name), path.join(rel, name), files);
  } else if (st.isFile() && !isUserConfig(rel) && path.basename(src) !== '.sage-install.json') {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    files.push(rel);
  }
}

function installGuide(version) {
  return `# S.A.G.E. ${version} — install

## Already in your repo?

If this folder is \`<repo>/.claude/skills/sage\`, your team already installed SAGE. Do not copy it again.
1. Sign in to Azure DevOps once: \`az login\`, or set AZURE_DEVOPS_EXT_PAT.
2. Restart Claude Code in the repo.
3. In the repo folder, run \`node .claude/skills/sage/scripts/sage.js doctor\` to check the sign-in and the connection.

The repo's \`.sage/config.yaml\` already holds the project settings. Type commands as \`/sage <name>\`,
for example \`/sage backlog add\` or \`/sage start\`.

## Install for yourself

1. Find your Claude folder:
   - Windows: C:\\Users\\<you>\\.claude
   - macOS / Linux: ~/.claude
2. Copy this \`sage\` folder into its \`skills\` folder, so you have \`.claude/skills/sage/SKILL.md\`.
   If an older SAGE is there, replace it.
3. Restart Claude Code.
4. Sign in to Azure DevOps once: \`az login\` (Azure CLI), or set AZURE_DEVOPS_EXT_PAT to a personal access token.

Needs: Node.js 18.17 or newer and git. Nothing else to install.

## Use it in a project

In the project's code folder, ask Claude: "set up SAGE for this project", or run:

    node ~/.claude/skills/sage/scripts/sage.js init     # creates .sage/config.yaml
    # fill in organization, project, team and repository in .sage/config.yaml
    node ~/.claude/skills/sage/scripts/sage.js doctor   # checks sign-in and connection

Then: \`/sage start\` (pick up a ticket), \`/sage daily\`, \`/sage audit\`, \`/sage sync\` … or just ask in plain words.
SAGE only previews changes until you approve them, and never pushes branches.
More: README.md in this folder
`;
}

// ---- zip writer (deflate, no dependencies) -------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/** entries: [{ name: 'a/b.txt', data: Buffer }] → Buffer of a .zip file */
function buildZip(entries, now = new Date()) {
  const { time, date } = dosDateTime(now);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name.replace(/\\/g, '/'), 'utf8');
    const crc = crc32(e.data);
    const deflated = zlib.deflateRawSync(e.data, { level: 9 });
    const useDeflate = deflated.length < e.data.length;
    const body = useDeflate ? deflated : e.data;
    const method = useDeflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// ---- main ------------------------------------------------------------------------------------------

function build({ outDir = path.join(SRC, 'dist'), now = new Date() } = {}) {
  const version = JSON.parse(fs.readFileSync(path.join(SRC, 'package.json'), 'utf8')).version;
  const base = `sage-${version}`;
  const stage = path.join(outDir, base);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });

  // One folder, "sage/", that drops straight into .claude/skills (shortcuts live in sage/commands, routed by SKILL.md).
  const files = [];
  for (const item of INCLUDE) {
    const src = path.join(SRC, item);
    if (fs.existsSync(src)) copyTree(src, path.join(stage, 'sage', item), path.join('sage', item), files);
  }
  fs.writeFileSync(path.join(stage, 'sage', 'INSTALL.md'), installGuide(version));
  files.unshift(path.join('sage', 'INSTALL.md'));

  const entries = files.map((rel) => ({ name: rel.replace(/\\/g, '/'), data: fs.readFileSync(path.join(stage, rel)) }));
  const zipPath = path.join(outDir, `${base}.zip`);
  fs.writeFileSync(zipPath, buildZip(entries, now));
  return { version, folder: stage, zip: zipPath, files: entries.map((e) => e.name) };
}

function main() {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--out');
  const outDir = i >= 0 && argv[i + 1] ? path.resolve(argv[i + 1]) : path.join(SRC, 'dist');
  const r = build({ outDir });
  console.log(`Packaged SAGE ${r.version}: ${r.files.length} files`);
  console.log(`  folder: ${r.folder}`);
  console.log(`  zip:    ${r.zip}`);
  console.log('Share either one. Users copy its "sage" folder into their .claude/skills folder (see sage/INSTALL.md).');
}

if (require.main === module) main();

module.exports = { build, buildZip, crc32 };
