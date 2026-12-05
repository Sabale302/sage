'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig } = require('../../scripts/lib/config');

const ROOT = path.resolve(__dirname, '..', '..');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures');
const SNAPSHOT = path.join(FIXTURES, 'snapshot.basic.json');
const CONFIG = path.join(FIXTURES, 'config.test.yaml');
const NOW = new Date('2026-11-20T12:00:00Z');

function snapshot() {
  return JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
}

function ctx(overrides = {}) {
  const { config, policies } = loadConfig({ configPath: CONFIG });
  return { config, policies, now: NOW, ...overrides };
}

function tmpDir(prefix = 'sage-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const rules = (result) => result.findings.map((f) => f.rule);
const findRule = (result, rule, id) => result.findings.filter((f) => f.rule === rule && (id === undefined || f.workItemIds.includes(id)));

module.exports = { ROOT, FIXTURES, SNAPSHOT, CONFIG, NOW, snapshot, ctx, tmpDir, rules, findRule };
