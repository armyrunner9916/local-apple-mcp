const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Exercise the actual stdio server, in isolation from any personal config or data.
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apple-mcp-protocol-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(path.join(__dirname, '..', 'server.js'), path.join(dir, 'server.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'mail-body.js'), path.join(dir, 'mail-body.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'daily-briefing.js'), path.join(dir, 'daily-briefing.js'));
  return dir;
}
function exchange(dir, lines) {
  const input = lines.map((line) => typeof line === 'string' ? line : JSON.stringify(line)).join('\n') + '\n';
  const processResult = spawnSync(process.execPath, [path.join(dir, 'server.js')], {
    input, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(processResult.status, 0, processResult.stderr);
  return processResult.stdout.trim().split('\n').filter(Boolean).map(JSON.parse);
}
function request(id, method, params) {
  return { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) };
}

test('one stdio session initializes, lists tools and calls a tool', (t) => {
  const dir = fixture(t);
  const replies = exchange(dir, [
    request(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } }),
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    request(2, 'tools/list'),
    request(3, 'tools/call', { name: 'read_mail', arguments: {} }),
  ]);
  assert.deepEqual(replies.map((r) => r.id), [1, 2, 3]);
  assert.equal(replies[0].result.protocolVersion, '2024-11-05');
  assert.equal(replies[0].result.serverInfo.name, 'local-apple-mcp');
  assert.deepEqual(replies[0].result.capabilities.tools, {});
  const tools = replies[1].result.tools;
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ['create_note', 'daily_briefing', 'read_calendar', 'read_mail', 'read_mail_body', 'search_photos', 'view_photos']);
  assert.ok(tools.every((tool) => tool.inputSchema.type === 'object'));
  const view = tools.find((tool) => tool.name === 'view_photos');
  assert.ok(view.inputSchema.required.includes('ids'));
  assert.equal(view.inputSchema.properties.allow_icloud_download.type, 'boolean');
  assert.match(replies[2].result.content[0].text, /No mail accounts configured/);
  assert.equal(replies[2].result.isError, true);
});

test('malformed calls and unknown methods return errors and do not kill the server', (t) => {
  const dir = fixture(t);
  const replies = exchange(dir, [
    request('missing', 'tools/call'),
    request('bad-params', 'tools/call', []),
    request('bad-name', 'tools/call', { name: 1 }),
    request('bad-args', 'tools/call', { name: 'read_mail', arguments: { days_back: '10' } }),
    request('missing-required', 'tools/call', { name: 'view_photos', arguments: {} }),
    request('unknown-tool', 'tools/call', { name: 'not_a_tool', arguments: {} }),
    request('unknown-method', 'not/a_method'),
    request('still-running', 'tools/list'),
  ]);
  assert.equal(replies.length, 8);
  for (const reply of replies.slice(0, 7)) {
    assert.equal(reply.jsonrpc, '2.0');
    assert.equal(typeof reply.error.code, 'number');
    assert.equal(typeof reply.error.message, 'string');
  }
  assert.equal(replies[6].error.code, -32601);
  assert.equal(replies[7].id, 'still-running');
  assert.equal(replies[7].result.tools.length, 7);
});

test('bad JSON does not prevent subsequent valid requests', (t) => {
  const dir = fixture(t);
  const replies = exchange(dir, ['{broken', request(1, 'tools/list')]);
  assert.equal(replies[0].error.code, -32700);
  assert.equal(replies.at(-1).id, 1);
  assert.equal(replies.at(-1).result.tools.length, 7);
});

test('newer clients can see the supported protocol version and a successful tool call', (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'calendar_helper'), '#!/usr/bin/env node\nconsole.log(JSON.stringify([{id:"event-1",calendar:"Test",title:"Standup",start_iso:"2026-12-02T09:00:00Z",end_iso:"2026-12-02T09:30:00Z",start_human:"9 AM",end_human:"9:30 AM",all_day:false}]));\n', { mode: 0o755 });
  const replies = exchange(dir, [
    request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }),
    request(2, 'tools/call', { name: 'read_calendar', arguments: {} }),
  ]);
  assert.equal(replies[0].result.protocolVersion, '2024-11-05');
  assert.equal(replies[1].result.isError, false);
  assert.match(replies[1].result.content[0].text, /Standup/);
});

test('missing platform helpers return a tool result without terminating the session', (t) => {
  const dir = fixture(t);
  const replies = exchange(dir, [
    request(1, 'tools/call', { name: 'read_calendar', arguments: { today_only: true } }),
    request(2, 'tools/call', { name: 'search_photos', arguments: {} }),
    request(3, 'tools/list'),
  ]);
  assert.match(replies[0].result.content[0].text, /Unable to read calendar/);
  assert.match(replies[1].result.content[0].text, /Unable to read Photos/);
  assert.equal(replies[0].result.isError, true);
  assert.equal(replies[1].result.isError, true);
  assert.equal(replies[2].result.tools.length, 7);
});

test('helper permission errors and empty notes are reported as tool errors', (t) => {
  const dir = fixture(t);
  for (const helper of ['calendar_helper', 'photos_helper']) {
    fs.writeFileSync(path.join(dir, helper), '#!/usr/bin/env node\nconsole.log(JSON.stringify({error:"Permission denied"})); process.exit(1);\n', { mode: 0o755 });
  }
  const replies = exchange(dir, [
    request(1, 'tools/call', { name: 'read_calendar', arguments: {} }),
    request(2, 'tools/call', { name: 'search_photos', arguments: {} }),
    request(3, 'tools/call', { name: 'view_photos', arguments: { ids: ['id'] } }),
    request(4, 'tools/call', { name: 'create_note', arguments: { title: '', body: 'test' } }),
  ]);
  for (const reply of replies) assert.equal(reply.result.isError, true);
  for (const reply of replies.slice(0, 3)) assert.match(reply.result.content[0].text, /Permission denied/);
});

test('invalid JSON-RPC values produce errors while ping and notifications preserve the session', (t) => {
  const dir = fixture(t);
  const replies = exchange(dir, [
    'null',
    request({}, 'ping'),
    request(1, 'ping'),
    { jsonrpc: '2.0', method: 'notifications/unknown' },
    request(2, 'tools/list'),
  ]);
  assert.equal(replies.length, 4);
  assert.equal(replies[0].id, null);
  assert.equal(replies[0].error.code, -32600);
  assert.equal(replies[1].id, null);
  assert.equal(replies[1].error.code, -32600);
  assert.equal(replies[2].id, 1);
  assert.deepEqual(replies[2].result, {});
  assert.equal(replies[3].id, 2);
  assert.equal(replies[3].result.tools.length, 7);
});
