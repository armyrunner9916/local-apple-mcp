const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apple-mcp-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(path.join(__dirname, '..', 'server.js'), path.join(dir, 'server.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'mail-body.js'), path.join(dir, 'mail-body.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'daily-briefing.js'), path.join(dir, 'daily-briefing.js'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'osascript'), '#!/usr/bin/env node\nrequire("fs").writeFileSync(process.env.CAPTURE, JSON.stringify(process.argv.slice(2)));\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'photos_helper'), '#!/usr/bin/env node\nconst fs = require("fs"); const args = process.argv.slice(2); const dir = args[args.indexOf("--out") + 1]; fs.writeFileSync(process.env.CAPTURE, JSON.stringify({args, dir, mode: fs.statSync(dir).mode & 0o777})); const file = require("path").join(dir,"photo.jpg"); fs.writeFileSync(file,"image"); console.log(JSON.stringify([{id:"id",path:file,ok:true}]));\n', { mode: 0o755 });
  return { dir, bin, capture: path.join(dir, 'capture') };
}
function call(f, name, args) {
  const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n';
  const p = spawnSync(process.execPath, [path.join(f.dir, 'server.js')], { input, encoding: 'utf8', env: { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, CAPTURE: f.capture } });
  assert.equal(p.status, 0, p.stderr);
  return JSON.parse(p.stdout);
}
test('mail arguments remain data, including shell heredoc delimiters', (t) => {
  const f = fixture(t);
  const account = `test\nAPPLESCRIPT\ntouch ${f.dir}/injected\nAPPLESCRIPT`;
  const result = call(f, 'read_mail', { accounts: [account], days_back: 2, max_messages: 5 });
  assert.ok(result.result);
  assert.equal(result.result.isError, false);
  const args = JSON.parse(fs.readFileSync(f.capture));
  assert.equal(args[0], '-e');
  assert.ok(!args[1].includes(account));
  assert.deepEqual(args.slice(2), [account, '2', '5']);
  assert.equal(fs.existsSync(path.join(f.dir, 'injected')), false);
});
test('invalid arguments never invoke a helper', (t) => {
  const f = fixture(t);
  for (const args of [{ days_back: '1)\ntell application "Finder"' }, { max_messages: -1 }, { accounts: [42] }]) {
    assert.ok(call(f, 'read_mail', args).error);
    assert.equal(fs.existsSync(f.capture), false);
  }
  assert.ok(call(f, 'view_photos', { ids: ['--out'] }).error);
});
test('photo exports use private temporary directories, cleaned up; iCloud is opt-in', (t) => {
  const f = fixture(t);
  for (const allow of [false, true]) {
    const result = call(f, 'view_photos', { ids: ['id'], allow_icloud_download: allow });
    assert.equal(result.result.content[1].type, 'image');
    const capture = JSON.parse(fs.readFileSync(f.capture));
    assert.equal(capture.mode, 0o700);
    assert.equal(fs.existsSync(capture.dir), false);
    assert.equal(capture.args.includes('--allow-icloud-download'), allow);
  }
});
test('malformed tool call does not terminate the server', (t) => {
  const f = fixture(t);
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'tools/call' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ].map(JSON.stringify).join('\n') + '\n';
  const p = spawnSync(process.execPath, [path.join(f.dir, 'server.js')], { input, encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  const results = p.stdout.trim().split('\n').map(JSON.parse);
  assert.ok(results[0].error);
  assert.equal(results[1].result.tools.length, 7);
});
