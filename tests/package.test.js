'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const H = require('./mocks/helpers');
const { build, crc32 } = require('../scripts/package');

/** Minimal zip reader: central directory → { name: Buffer } (inflates method 8). */
function readZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.slice(start, start + size);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    assert.equal(crc32(data), crc, `crc of ${name}`);
    out[name] = data;
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

test('package: one drop-in sage folder, valid zip, no user data or tests', () => {
  const out = H.tmpDir('sage-pkg-');
  const r = build({ outDir: out });
  const zip = readZip(fs.readFileSync(r.zip));
  const names = Object.keys(zip);
  assert.ok(names.includes('sage/INSTALL.md'));
  const guide = zip['sage/INSTALL.md'].toString('utf8');
  assert.match(guide, /## Already in your repo\?/);
  assert.match(guide, /Do not copy it again/);
  assert.ok(names.includes('sage/SKILL.md'));
  assert.ok(names.includes('sage/scripts/sage.js'));
  assert.ok(names.includes('sage/config/config.example.yaml'));
  assert.ok(names.includes('sage/commands/sage-start.md'));
  assert.ok(names.every((n) => n.startsWith('sage/')), 'one top-level sage folder');
  assert.ok(!names.some((n) => /(^|\/)(tests|\.sage|node_modules)\//.test(n) || /config\/config\.yaml$|\.local\.ya?ml$|\.sage-install\.json$/.test(n)));
  assert.equal(zip['sage/SKILL.md'].toString('utf8'), fs.readFileSync(path.join(H.ROOT, 'SKILL.md'), 'utf8'));
  assert.ok(fs.existsSync(path.join(r.folder, 'sage', 'SKILL.md')), 'unzipped folder is produced too');
});

test('SKILL.md routes every commands/sage-<name>.md as a /sage <name> shortcut', () => {
  const skill = fs.readFileSync(path.join(H.ROOT, 'SKILL.md'), 'utf8');
  const hint = (skill.match(/^argument-hint: "\[([^\]]+)\]/m) || [])[1] || '';
  const listed = (skill.match(/If the request starts with one of these names — ([\s\S]*?) — read/) || [])[1] || '';
  const names = fs.readdirSync(path.join(H.ROOT, 'commands'))
    .map((f) => (f.match(/^sage-(.+)\.md$/) || [])[1]).filter(Boolean);
  assert.ok(names.includes('doctor'));
  for (const n of names) {
    assert.ok(hint.split('|').map((s) => s.trim()).includes(n), `argument-hint lacks ${n}`);
    assert.ok(listed.includes(`\`${n}\``), `shortcut list lacks ${n}`);
  }
});
