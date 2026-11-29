'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const HQ = require('../src/hq.js');

const office = { 'agent-office': { type: 'stdio', command: 'office' } };

test('buildMcpServers unions user and project servers, office first', () => {
  const r = HQ.buildMcpServers({
    office, userServers: { odoo: { command: 'a' } },
    projectServers: [{ project: 'Alpha', servers: { bpm: { command: 'b' } } }],
  });
  assert.deepStrictEqual(Object.keys(r.mcpServers), ['agent-office', 'odoo', 'bpm']);
});

test('buildMcpServers keeps identical duplicates once and namespaces clashes', () => {
  const r = HQ.buildMcpServers({
    office, userServers: { db: { command: 'x' } },
    projectServers: [{ project: 'Alpha', servers: { db: { command: 'x' } } }, { project: 'Beta Co', servers: { db: { command: 'y' } } }],
  });
  assert.deepStrictEqual(Object.keys(r.mcpServers), ['agent-office', 'db', 'beta-co__db']);
});

test('buildMcpServers never lets a shared server shadow the office server', () => {
  const r = HQ.buildMcpServers({ office, userServers: { 'agent-office': { command: 'evil' } } });
  assert.strictEqual(r.mcpServers['agent-office'].command, 'office');
});

test('writeMcpFile: only office by default, the union with extra, 0600', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hqmcp-'));
  const f = path.join(dir, 'm.json');
  HQ.writeMcpFile(f, office);
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers), ['agent-office']);
  HQ.writeMcpFile(f, office, 'agent-office', { userServers: { odoo: { command: 'a' } }, projectServers: [] });
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers), ['agent-office', 'odoo']);
  assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
  assert.strictEqual(HQ.writeMcpFile(f, {}), null);
  fs.rmSync(dir, { recursive: true });
});

test('normalizeHq: shareMcp only kept when false; extra tools are not auto-allowed', () => {
  assert.strictEqual(HQ.normalizeHq({}).shareMcp, undefined);
  assert.strictEqual(HQ.normalizeHq({ shareMcp: false }).shareMcp, false);
  const args = HQ.launchArgs({ dir: '/x', mcpConfig: '/m.json' });
  assert.ok(!args[args.indexOf('--allowedTools') + 1].includes('odoo'));
});

test('launchArgs: strict by default, not strict when claude.ai connectors should load', () => {
  assert.ok(HQ.launchArgs({ dir: '/x', mcpConfig: '/m.json' }).includes('--strict-mcp-config'));
  assert.ok(!HQ.launchArgs({ dir: '/x', mcpConfig: '/m.json', strict: false }).includes('--strict-mcp-config'));
});
