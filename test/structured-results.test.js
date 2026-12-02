'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apple-results-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.copyFileSync(path.join(__dirname, '..', 'server.js'), path.join(root, 'server.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'mail-body.js'), path.join(root, 'mail-body.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'daily-briefing.js'), path.join(root, 'daily-briefing.js'));
  return root;
}
function call(root, name, args) {
  const req = { jsonrpc:'2.0', id:1, method:'tools/call', params:{name, arguments:args} };
  const child = spawnSync(process.execPath, [path.join(root, 'server.js')], { encoding:'utf8', input:JSON.stringify(req)+'\n', timeout:5000 });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}
test('calendar output preserves IDs and ISO times without exposing event notes', (t) => {
  const root = fixture(t);
  const event = {id:'calendar-event',calendar:'Work',title:'Review',start_iso:'2026-12-02T09:00:00Z',end_iso:'2026-12-02T10:00:00Z',all_day:false,is_recurring:true,notes:'DO-NOT-RETURN'};
  fs.writeFileSync(path.join(root,'calendar_helper'), `#!/usr/bin/env node\nconsole.log(${JSON.stringify(JSON.stringify([event]))})\n`, {mode:0o755});
  const result = call(root, 'read_calendar', { days_ahead: 30 });
  assert.equal(result.result.isError, false);
  const data = JSON.parse(result.result.content[0].text);
  assert.equal(data.events[0].id, 'calendar-event');
  assert.equal(data.events[0].start_iso, '2026-12-02T09:00:00Z');
  assert.equal(data.events[0].is_recurring, true);
  assert.ok(!JSON.stringify(data).includes('DO-NOT-RETURN'));
});
test('photo pagination is forwarded and structured, including zero latitude', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root,'photos_helper'), `#!/usr/bin/env node\nconst a=process.argv.slice(2); console.log(JSON.stringify({items:[{id:'photo',lat:0,lon:0}],offset:Number(a[a.indexOf('--offset')+1]),next_offset:3,has_more:true,scan_truncated:false}));\n`, {mode:0o755});
  const result = call(root, 'search_photos', { limit:1, offset:2 });
  assert.equal(result.result.isError, false);
  const data = JSON.parse(result.result.content[0].text);
  assert.equal(data.items[0].lat, 0);
  assert.equal(data.offset, 2);
  assert.equal(data.next_offset, 3);
  assert.equal(data.has_more, true);
});

test('stale helpers missing required result fields prompt a rebuild', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root,'photos_helper'), '#!/usr/bin/env node\nconsole.log(JSON.stringify({items:[],offset:0,next_offset:null,has_more:false}));\n', {mode:0o755});
  fs.writeFileSync(path.join(root,'calendar_helper'), '#!/usr/bin/env node\nconsole.log(JSON.stringify([{title:"Old event"}]));\n', {mode:0o755});
  for (const [name,args] of [['search_photos',{}],['read_calendar',{}]]) {
    const result=call(root,name,args).result;
    assert.equal(result.isError,true);
    assert.match(result.content[0].text,/Rebuild/);
  }
});

test('briefing is available over MCP and preserves calendar source references', (t) => {
  const root = fixture(t);
  const event = {id:'event-7',calendar:'Work',title:'Review',start_iso:'2026-12-02T09:00:00Z',end_iso:'2026-12-02T10:00:00Z',all_day:false,is_recurring:false};
  fs.writeFileSync(path.join(root,'calendar_helper'), `#!/usr/bin/env node\nconsole.log(${JSON.stringify(JSON.stringify([event]))})\n`, {mode:0o755});
  const result = call(root, 'daily_briefing', {sources:['calendar']});
  assert.equal(result.result.isError, false);
  const data = JSON.parse(result.result.content[0].text);
  assert.equal(data.sources.calendar.events[0].provenance.id, 'event-7');
  assert.equal(data.sources.calendar.events[0].provenance.calendar, 'Work');
  assert.ok(!('mail' in data.sources));
  assert.ok(!('special_dates_next_14_days' in data.sources.calendar));
});
