'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-body-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'osascript'), `#!/usr/bin/env node
const fs = require('fs');
fs.writeFileSync(process.env.CAPTURE, JSON.stringify(process.argv.slice(2)));
if (process.env.FAIL) { process.stderr.write('private error detail'); process.exit(1); }
const chars = Array.from(process.env.BODY || '');
const limit = Number(process.argv[6]);
const offset = Number(process.argv[7]);
const hasMore = process.env.TRUNCATED || String(chars.length > offset + limit);
process.stdout.write(hasMore + '\\n' + 'x' + Buffer.from(chars.slice(offset, offset + limit).join('')).toString('base64') + '\\n');
`, { mode: 0o755 });
  return { dir, capture: path.join(dir, 'capture') };
}
function call(f, args, env = {}) {
  const entry = `const m = require(process.argv[1]); console.log(JSON.stringify(m.handle(JSON.parse(process.argv[2]))));`;
  const p = spawnSync(process.execPath, ['-e', entry, path.join(__dirname, '..', 'mail-body.js'), JSON.stringify(args)], {
    encoding: 'utf8', env: { ...process.env, ...env, PATH: `${f.dir}:${process.env.PATH}`, CAPTURE: f.capture },
  });
  assert.equal(p.status, 0, p.stderr);
  return JSON.parse(p.stdout);
}
test('passes account and id as arguments without invoking a shell or mutating Mail', (t) => {
  const f = fixture(t);
  const account = `test\nAPPLESCRIPT\ntouch ${f.dir}/injected\nAPPLESCRIPT`;
  const result = call(f, { account, id: '42' }, { BODY: 'Message 😀\ntext' });
  const argv = JSON.parse(fs.readFileSync(f.capture));
  assert.deepEqual(argv.slice(2), [account, '42', '100000', '0']);
  assert.ok(!argv[1].includes(account));
  assert.doesNotMatch(argv[1], /\b(?:set read status|set flagged status|delete|move|send)\b/i);
  assert.equal(fs.existsSync(path.join(f.dir, 'injected')), false);
  assert.equal(JSON.parse(result.content[0].text).body, 'Message 😀\ntext');
});
test('honors cap and explicitly reports truncation', (t) => {
  const f = fixture(t);
  const result = JSON.parse(call(f, { account: 'acct', id: '42', max_chars: 3 }, { BODY: 'a😀bc' }).content[0].text);
  assert.equal(result.body, 'a😀b');
  assert.equal(result.truncated, true);
  assert.equal(result.has_more, true);
  assert.equal(result.next_offset, 3);
  const second = JSON.parse(call(f, { account: 'acct', id: '42', offset: result.next_offset, max_chars: 3 }, { BODY: 'a😀bc' }).content[0].text);
  assert.equal(second.body, 'c');
  assert.equal(second.has_more, false);
  assert.equal(second.next_offset, null);
  assert.equal(second.truncated, true);
  const helperTruncated = JSON.parse(call(f, { account: 'acct', id: '42' }, { BODY: 'short', TRUNCATED: 'true' }).content[0].text);
  assert.equal(helperTruncated.truncated, true);
});
test('rejects invalid parameters before invoking helper and sanitizes errors', (t) => {
  const f = fixture(t);
  for (const args of [{ account: 'a', id: '1; do shell script' }, { account: '', id: '1' }, { account: 'a', id: '1', max_chars: 100001 }]) {
    assert.equal(call(f, args).isError, true);
    assert.equal(fs.existsSync(f.capture), false);
  }
  const result = call(f, { account: 'acct', id: '42' }, { FAIL: '1' });
  assert.equal(result.isError, true);
  assert.ok(!JSON.stringify(result).includes('private error detail'));
});

test('MCP exposes and dispatches the body tool', (t) => {
  const f = fixture(t);
  const request = { jsonrpc:'2.0', id:1, method:'tools/call', params:{ name:'read_mail_body', arguments:{ account:'acct', id:'42', max_chars:3 } } };
  const p = spawnSync(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    input: JSON.stringify(request)+'\n', encoding:'utf8',
    env: { ...process.env, PATH:`${f.dir}:${process.env.PATH}`, CAPTURE:f.capture, BODY:'hello' },
  });
  assert.equal(p.status, 0, p.stderr);
  const reply = JSON.parse(p.stdout);
  const body = JSON.parse(reply.result.content[0].text);
  assert.equal(body.body, 'hel');
  assert.equal(body.next_offset, 3);
});
