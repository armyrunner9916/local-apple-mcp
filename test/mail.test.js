'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-mcp-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(path.join(__dirname, '..', 'server.js'), path.join(dir, 'server.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'mail-body.js'), path.join(dir, 'mail-body.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'daily-briefing.js'), path.join(dir, 'daily-briefing.js'));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const source = `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.CAPTURE, JSON.stringify(argv) + '\\n');
if (argv[2] === 'broken') { process.stderr.write('private detail'); process.exit(1); }
const encode = (v) => Buffer.from(v).toString('base64');
let rows = [
 ['2','ALICE@example.com','Hello 2','yesterday',-500,'false','true','line 1\\nline 2\\t🌞'],
 ['1','Bob@example.com','Hello 1','today',-20,'false','false',''],
 ['2','ALICE@example.com','Hello 2','yesterday',-500,'false','true','line 1\\nline 2\\t🌞'],
 ['3','Alice@example.com','Another','today',-20,'true','true','preview']
];
if (argv[2] === 'sparse' && argv[7] === '1000') rows = [['4','target@example.com','Older read','old',-900,'true','false','old preview']];
if (argv[1].includes('set requestedIds to rest of argv')) {
  if (argv[2] === 'preview_error') { process.stderr.write('private detail'); process.exit(1); }
  console.log(argv.slice(3).map(id => { const row = rows.find(r => r[0] === id); return encode(id) + '\\t' + (row ? 'x' + encode(row[7]) : 'E'); }).join('\\n'));
} else {
  console.log(rows.map(r => [encode(r[0]),encode(r[1]),encode(r[2]),encode(r[3]),r[4],r[5],r[6]].join('\\t')).join('\\n') + ((argv[2] === 'limited' || (argv[2] === 'sparse' && argv[7] !== '1000')) ? '\\n#SCAN_TRUNCATED' : ''));
}
`;
  fs.writeFileSync(path.join(bin, 'osascript'), source, { mode: 0o755 });
  return { dir, bin, capture: path.join(dir, 'capture') };
}
function call(f, args) {
  const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_mail', arguments: args } }) + '\n';
  const p = spawnSync(process.execPath, [path.join(f.dir, 'server.js')], { input, encoding: 'utf8', env: { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, CAPTURE: f.capture } });
  assert.equal(p.status, 0, p.stderr);
  return JSON.parse(p.stdout);
}
test('deduplicates, orders newest first with stable tie break and preserves content', (t) => {
  const f = setup(t);
  const response = call(f, { accounts: ['test'], include_previews: true });
  const account = JSON.parse(response.result.content[0].text).accounts[0];
  assert.deepEqual(account.messages.map((m) => m.id), ['1', '3', '2']);
  assert.equal(account.total_matches_in_scan, 3);
  assert.equal(account.messages[2].preview, 'line 1\nline 2\t🌞');
  assert.equal(account.messages[2].unread, true);
  assert.equal(account.messages[2].flagged, true);
  assert.equal(account.messages[0].preview, '');
});
test('filters and independently pages each account', (t) => {
  const f = setup(t);
  const response = call(f, { accounts: ['one', 'two'], sender: 'aLiCe', max_messages: 1 });
  const accounts = JSON.parse(response.result.content[0].text).accounts;
  for (const account of accounts) {
    assert.deepEqual(account.messages.map((m) => m.id), ['3']);
    assert.equal(account.total_matches_in_scan, 2);
    assert.equal(account.next_offset, 1);
    assert.equal(account.truncated, true);
  }
  const next = JSON.parse(call(f, { accounts: ['one'], sender: 'alice', subject: 'HELLO', offset: 0 }).result.content[0].text).accounts[0];
  assert.deepEqual(next.messages.map((m) => m.id), ['2']);
  const second = JSON.parse(call(f, { accounts: ['one'], sender: 'alice', offset: 1, max_messages: 1 }).result.content[0].text).accounts[0];
  assert.deepEqual(second.messages.map((m) => m.id), ['2']);
  assert.equal(second.next_offset, null);
});
test('metadata scan does not read bodies and previews fetch only selected IDs', (t) => {
  const f = setup(t);
  const response = call(f, { accounts: ['one'], sender: 'alice', max_messages: 1, include_previews: true });
  assert.equal(response.result.isError, false);
  const invocations = fs.readFileSync(f.capture, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(invocations.length, 2);
  assert.doesNotMatch(invocations[0][1], /content of m/);
  assert.match(invocations[1][1], /content of m/);
  assert.deepEqual(invocations[1].slice(2), ['one', '3']);
});
test('preview failures preserve metadata and report partial results', (t) => {
  const f = setup(t);
  const response = call(f, { accounts: ['preview_error'], max_messages: 1, include_previews: true }).result;
  assert.equal(response.isError, true);
  const account = JSON.parse(response.content[0].text).accounts[0];
  assert.equal(account.messages[0].id, '1');
  assert.equal(account.messages[0].preview, null);
  assert.match(account.error, /previews/);
  assert.ok(!account.error.includes('private detail'));
});

test('search defaults to metadata only', (t) => {
  const f = setup(t);
  const response = call(f, { accounts: ['one'], max_messages: 1 });
  const invocations = fs.readFileSync(f.capture, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(invocations.length, 1);
  assert.doesNotMatch(invocations[0][1], /content of m/);
  assert.ok(!Object.hasOwn(JSON.parse(response.result.content[0].text).accounts[0].messages[0], 'preview'));
});
test('reports account errors and incomplete scans without exposing helper errors', (t) => {
  const f = setup(t);
  const result = call(f, { accounts: ['limited', 'broken'] }).result;
  assert.equal(result.isError, true);
  assert.ok(!result.content[0].text.includes('private detail'));
  const accounts = JSON.parse(result.content[0].text).accounts;
  assert.equal(accounts[0].scan_truncated, true);
  assert.equal(accounts[0].truncated, true);
  assert.equal(accounts[0].next_offset, null);
  assert.ok(accounts[1].error);
});
test('rejects unbounded filter and offset inputs without executing Mail', (t) => {
  const f = setup(t);
  assert.ok(call(f, { accounts: ['one'], sender: 'a'.repeat(201) }).error);
  assert.ok(call(f, { accounts: ['one'], offset: 1001 }).error);
  assert.equal(fs.existsSync(f.capture), false);
});
test('scan continuation advances after an empty page and can include older read mail', (t) => {
  const f = setup(t);
  const options = { accounts: ['sparse'], sender: 'target', scope: 'all', all_dates: true, scan_limit: 1000, include_previews: true };
  const firstResult = call(f, options).result;
  assert.equal(firstResult.isError, false);
  const first = JSON.parse(firstResult.content[0].text);
  assert.equal(first.days_back, null);
  assert.equal(first.scope, 'all');
  assert.deepEqual(first.accounts[0].messages, []);
  assert.equal(first.accounts[0].next_offset, null);
  assert.equal(first.accounts[0].next_scan_cursor, 1000);
  const second = JSON.parse(call(f, { ...options, scan_cursor: first.accounts[0].next_scan_cursor }).result.content[0].text);
  assert.deepEqual(second.accounts[0].messages.map(m => m.id), ['4']);
  assert.equal(second.accounts[0].messages[0].unread, false);
  assert.equal(second.accounts[0].next_scan_cursor, null);
  const calls = fs.readFileSync(f.capture, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(calls.length, 3);
  assert.doesNotMatch(calls[0][1], /set allMessages|messages of inboxRef whose/);
  assert.deepEqual(calls[1].slice(2), ['sparse', '30', '10', 'all', 'true', '1000', '1000']);
  assert.deepEqual(calls[2].slice(2), ['sparse', '4']);
});
test('rejects invalid scope and scan cursor before invoking Mail', (t) => {
  const f = setup(t);
  assert.ok(call(f, { accounts: ['one'], scope: 'everything' }).error);
  assert.ok(call(f, { accounts: ['one'], scan_cursor: -1 }).error);
  assert.ok(call(f, { accounts: ['one'], scan_limit: 0 }).error);
  assert.equal(fs.existsSync(f.capture), false);
});
