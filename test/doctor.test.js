'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runDoctor } = require('../doctor');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apple-doctor-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // These files must never be executed by the doctor.
  for (const helper of ['calendar_helper', 'photos_helper']) {
    fs.writeFileSync(path.join(root, helper), '#!/bin/sh\ntouch "' + root + '/executed"\n', { mode: 0o755 });
  }
  return root;
}
const run = (root, overrides = {}) => runDoctor({ root, platform: 'darwin', nodeVersion: '18.20.0', ...overrides });

test('valid installation without config succeeds and does not run helpers', (t) => {
  const root = fixture(t);
  const result = run(root);
  assert.equal(result.exitCode, 0);
  assert.match(result.lines.join('\n'), /config.json not found/);
  assert.match(result.lines.join('\n'), /UNVERIFIED.*permissions/);
  assert.equal(fs.existsSync(path.join(root, 'executed')), false);
});

test('missing and non-executable helpers and unsupported platforms or Node fail', (t) => {
  const root = fixture(t);
  fs.rmSync(path.join(root, 'calendar_helper'));
  fs.chmodSync(path.join(root, 'photos_helper'), 0o644);
  const result = run(root, { platform: 'linux', nodeVersion: '16.0.0' });
  assert.equal(result.exitCode, 1);
  assert.equal(result.lines.filter((line) => line.startsWith('FAIL:')).length, 4);
});

test('reports config validity without printing personal values', (t) => {
  const root = fixture(t);
  const secret = 'PRIVATE-ACCOUNT-DO-NOT-PRINT';
  const config = path.join(root, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ mail: { accounts: [secret] }, specialDates: { birthdays: [{ name: secret, month: 2, day: 29 }] } }));
  let result = run(root);
  assert.equal(result.exitCode, 0);
  assert.ok(!result.lines.join('\n').includes(secret));
  for (const invalid of ['{ ' + secret, JSON.stringify({ mail: { accounts: [1] } }), JSON.stringify({ specialDates: { birthdays: [{ name: secret, month: 2, day: 31 }] } })]) {
    fs.writeFileSync(config, invalid);
    result = run(root);
    assert.equal(result.exitCode, 1);
    assert.ok(!result.lines.join('\n').includes(secret));
  }
});

test('partial configuration uses defaults and newer helper source produces a warning', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ mail: null, notes: {} }));
  const source = path.join(root, 'calendar_helper.swift');
  fs.writeFileSync(source, '// placeholder');
  const future = new Date(Date.now() + 10000);
  fs.utimesSync(source, future, future);
  const result = run(root);
  assert.equal(result.exitCode, 0);
  assert.match(result.lines.join('\n'), /Mail accounts are not configured/);
  assert.match(result.lines.join('\n'), /WARN: calendar_helper may be out of date/);
});

test('unknown fields are reported without revealing names or values', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ mail: { account: 'PRIVATE-ACCOUNT' }, 'PRIVATE-KEY': 'value' }));
  const result = run(root);
  assert.equal(result.exitCode, 0);
  assert.match(result.lines.join('\n'), /unrecognized fields/);
  assert.ok(!result.lines.join('\n').includes('PRIVATE-'));
});

test('CLI returns a failure exit status when prerequisites are missing', (t) => {
  const root = fixture(t);
  fs.copyFileSync(path.join(__dirname, '..', 'doctor.js'), path.join(root, 'doctor.js'));
  fs.rmSync(path.join(root, 'calendar_helper'));
  const child = spawnSync(process.execPath, [path.join(root, 'doctor.js')], { encoding: 'utf8' });
  assert.equal(child.status, 1);
  assert.match(child.stdout, /FAIL: calendar_helper/);
  assert.equal(child.stderr, '');
});
