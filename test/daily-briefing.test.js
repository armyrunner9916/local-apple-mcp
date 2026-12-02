'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { dailyBriefingTool, handleDailyBriefing } = require('../daily-briefing');
const wrap = (data, isError = false) => ({ isError, content: [{ type: 'text', text: JSON.stringify(data) }] });
const result = (output) => JSON.parse(output.content[0].text);
const calendarData = () => ({ days: 1, window: 'today', excluded_calendars: [], error: null, special_dates_next_14_days: ['private birthday'], events: [
  { id: 'event1', start_iso: '2026-01-01T09:00:00Z', title: 'Standup', notes: 'private note' },
  { id: 'event2', start_iso: '2026-01-01T10:00:00Z', title: 'Review' },
] });
const mailData = () => ({ days_back: 7, scope: 'unread_flagged', pagination: 'live inbox positions', accounts: [
  { account: 'Work', messages: [{ id: '42', sender: 'a@example.com', subject: 'Hello', date: 'today', unread: true, flagged: false, preview: 'private preview', body: 'private body' }], total_matches_in_scan: 1, offset: 0, truncated: true, next_offset: null, scan_cursor: 0, scan_limit: 100, next_scan_cursor: 100, scan_truncated: true, error: null },
] });

test('requires explicit, valid sources and rejects options for unselected sources', () => {
  let calls = 0;
  const deps = { readCalendar() { calls++; }, readMail() { calls++; } };
  for (const args of [{}, { sources: [] }, { sources: ['mail', 'mail'] }, { sources: ['photos'] }, { sources: ['calendar'], mail_accounts: ['Work'] }, { sources: ['mail'], include_special_dates: true }, { sources: ['mail'], mail_accounts: [] }, { sources: ['mail'], mail_days_back: 31 }, { sources: ['calendar'], calendar_max_events: 0 }, { sources: ['mail'], mail_accounts: [null] }, { sources: ['mail'], nested: { scope: 'all' } }]) {
    assert.equal(handleDailyBriefing(args, deps).isError, true);
  }
  assert.equal(calls, 0);
});

test('calendar-only is bounded, provides provenance and excludes special dates by default', () => {
  let actual;
  const output = handleDailyBriefing({ sources: ['calendar'], calendar_max_events: 1 }, { readCalendar(args) { actual = args; return wrap(calendarData()); }, readMail() { throw Error('Mail must not run'); } });
  assert.equal(output.isError, false);
  assert.deepEqual(actual, { days_ahead: 1, today_only: false });
  const data = result(output);
  assert.deepEqual(Object.keys(data.sources), ['calendar']);
  assert.deepEqual(data.sources.calendar.events[0].provenance, { source: 'calendar', calendar: null, id: 'event1', start_iso: '2026-01-01T09:00:00Z' });
  assert.equal(data.sources.calendar.has_more, true);
  assert.equal(data.sources.calendar.next_offset, 1);
  assert.equal(data.sources.calendar.total_events, 2);
  assert.ok(!output.content[0].text.includes('private birthday'));
  assert.ok(!output.content[0].text.includes('private note'));
  const second = result(handleDailyBriefing({ sources: ['calendar'], calendar_offset: 1, include_special_dates: true }, { readCalendar: () => wrap(calendarData()) }));
  assert.equal(second.sources.calendar.events[0].title, 'Review');
  assert.deepEqual(second.sources.calendar.special_dates_next_14_days, ['private birthday']);
});

test('mail-only forces recent unread/flagged metadata without previews and preserves pagination', () => {
  let actual;
  const output = handleDailyBriefing({ sources: ['mail'], mail_accounts: ['Work'], mail_days_back: 3, mail_scan_cursor: 100, mail_offset: 2 }, { readMail(args) { actual = args; return wrap(mailData()); }, readCalendar() { throw Error('Calendar must not run'); } });
  assert.equal(output.isError, false);
  assert.deepEqual(actual, { days_back: 3, max_messages: 5, scan_limit: 100, scan_cursor: 100, offset: 2, scope: 'unread_flagged', all_dates: false, include_previews: false, accounts: ['Work'] });
  const account = result(output).sources.mail.accounts[0];
  assert.deepEqual(account.messages[0].provenance, { source: 'mail', account: 'Work', id: '42' });
  assert.equal(account.truncated, true);
  assert.equal(account.scan_truncated, true);
  assert.equal(account.next_scan_cursor, 100);
  assert.ok(!output.content[0].text.includes('private preview'));
  assert.ok(!output.content[0].text.includes('private body'));
});

test('one failing source retains successful source and marks result error', () => {
  const output = handleDailyBriefing({ sources: ['calendar', 'mail'] }, { readCalendar: () => wrap(calendarData()), readMail: () => { throw Error('secret details'); } });
  assert.equal(output.isError, true);
  const data = result(output);
  assert.equal(data.sources.calendar.events.length, 2);
  assert.match(data.sources.mail.error, /unavailable/);
  assert.ok(!output.content[0].text.includes('secret details'));
});

test('partial Mail errors preserve account details and successful messages', () => {
  const data = mailData();
  data.accounts.push({ account: 'Other', messages: [], error: 'Access denied', total_matches_in_scan: null, next_scan_cursor: null });
  const output = handleDailyBriefing({ sources: ['mail'] }, { readMail: () => wrap(data, true) });
  assert.equal(output.isError, true);
  const accounts = result(output).sources.mail.accounts;
  assert.equal(accounts[0].messages[0].subject, 'Hello');
  assert.equal(accounts[1].error, 'Access denied');
});

test('unidentifiable entries are omitted and surfaced as partial failures', () => {
  const data = calendarData(); data.events.push({ title: 'Missing ID', start_iso: '2026-01-01T11:00:00Z' });
  const output = handleDailyBriefing({ sources: ['calendar'] }, { readCalendar: () => wrap(data) });
  assert.equal(output.isError, true);
  assert.equal(result(output).sources.calendar.events.length, 2);
  assert.match(result(output).sources.calendar.error, /omitted/);
});

test('tool metadata describes explicit sources and supported bounds', () => {
  assert.equal(dailyBriefingTool.name, 'daily_briefing');
  assert.deepEqual(dailyBriefingTool.inputSchema.required, ['sources']);
  assert.equal(dailyBriefingTool.inputSchema.properties.mail_max_messages.maximum, 5);
  assert.equal(dailyBriefingTool.inputSchema.properties.include_special_dates.type, 'boolean');
});

test('enforces per-account cap, truncates long fields and marks text as untrusted', () => {
  const data = mailData();
  data.accounts[0].messages = Array.from({ length: 8 }, (_, i) => ({ id: String(i), subject: 'x'.repeat(1100), sender: { body: 'hidden body' }, unread: true, flagged: false }));
  const output = handleDailyBriefing({ sources: ['mail'] }, { readMail: () => wrap(data) });
  const parsed = result(output);
  const account = parsed.sources.mail.accounts[0];
  assert.match(parsed.note, /untrusted/);
  assert.equal(account.messages.length, 5);
  assert.equal(account.messages[0].subject.length, 1000);
  assert.deepEqual(account.messages[0].fields_truncated, ['subject']);
  assert.equal(account.next_offset, 5);
  assert.equal(account.truncated, true);
  assert.ok(!output.content[0].text.includes('hidden body'));
});

test('oversized provenance is rejected without silent truncation', () => {
  const data = calendarData();
  data.events[0].id = 'x'.repeat(900001);
  const output = handleDailyBriefing({ sources: ['calendar'] }, { readCalendar: () => wrap(data) });
  assert.equal(output.isError, true);
  assert.match(result(output).error, /output budget/);
  assert.ok(output.content[0].text.length < 1000);
});
