#!/usr/bin/env node
/**
 * local-apple-mcp — a locally running MCP server for Apple apps on macOS.
 *
 * Runs on your Mac using Apple frameworks and AppleScript, without API keys.
 * The MCP client may send results to a remote model provider; Apple services may
 * sync data or download iCloud assets when explicitly requested.
 *
 * Tools:
 *   read_mail       (read-only)   Apple Mail inbox search, including read mail
 *   read_mail_body  (read-only)   On-demand inbox message text
 *   read_calendar   (read-only)   Apple Calendar — events, recurrence-expanded
 *   search_photos   (read-only)   Photos library — metadata only, no image bytes
 *   view_photos     (read-only)   Photos library — exports downscaled JPEGs to a
 *                                  temp folder on disk (never written back to Photos)
 *   create_note     (create-only) Apple Notes — makes a NEW note; never edits,
 *                                  appends to, or deletes existing notes
 *
 * Personal settings (mail accounts, special dates, Notes folder names, excluded
 * calendars) live in config.json — see config.example.json. This source file
 * contains none of your data.
 */

const { execFileSync } = require("child_process");
const readline = require("readline");
const path = require("path");
const fs = require("fs");
const os = require("os");
const mailBody = require("./mail-body");
const dailyBriefing = require("./daily-briefing");

const CALENDAR_HELPER = path.join(__dirname, "calendar_helper");
const PHOTOS_HELPER = path.join(__dirname, "photos_helper");
const CONFIG_PATH = path.join(__dirname, "config.json");

// ── Config ─────────────────────────────────────────────────────────────────────

const DEFAULT_CONFIG = {
  mail: { accounts: [] },
  calendar: {
    excludedCalendars: [
      "Holidays in United States",
      "Siri Suggestions",
      "US Holidays",
      "Birthdays",
    ],
  },
  notes: { defaultFolder: "Claude Notes", scriptsFolder: "Claude Scripts" },
  specialDates: { birthdays: [], anniversaries: [], holidays: [] },
};

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
      return {
        mail: { ...DEFAULT_CONFIG.mail, ...(raw.mail || {}) },
        calendar: { ...DEFAULT_CONFIG.calendar, ...(raw.calendar || {}) },
        notes: { ...DEFAULT_CONFIG.notes, ...(raw.notes || {}) },
        specialDates: { ...DEFAULT_CONFIG.specialDates, ...(raw.specialDates || {}) },
      };
    }
  } catch (e) {
    // Bad JSON shouldn't take the server down — warn on stderr and use defaults.
    process.stderr.write(
      `[local-apple-mcp] Could not parse config.json (${e.message}); using defaults.\n`
    );
  }
  return DEFAULT_CONFIG;
}

const CONFIG = loadConfig();

// ── Helpers ──────────────────────────────────────────────────────────────────

function runOsascript(script, args = [], timeoutMs = 20000) {
  return execFileSync("osascript", ["-e", script, ...args.map(String)], {
    encoding: "utf8",
    timeout: timeoutMs,
  }).trim();
}

function helperError(error) {
  try {
    const detail = JSON.parse(String(error.stdout || ""));
    if (detail && typeof detail.error === "string") return detail.error;
  } catch { /* Fall back to the process error. */ }
  return error.message.split("\n")[0].slice(0, 200);
}

// ── Special dates (all driven by config.specialDates) ───────────────────────────

function getNthSunday(year, month, n) {
  let count = 0;
  for (let d = 1; d <= 31; d++) {
    const date = new Date(year, month - 1, d);
    if (date.getMonth() !== month - 1) break;
    if (date.getDay() === 0) {
      count++;
      if (count === n) return date;
    }
  }
  return null;
}

function getLaborDay(year) {
  // First Monday of September.
  for (let d = 1; d <= 30; d++) {
    const date = new Date(year, 8, d);
    if (date.getDay() === 1) return date;
  }
  return null;
}

// Supported holiday forms:
//   { name, month, day }            → fixed calendar date
//   { name, month, dynamic }        → computed; dynamic is one of:
//       "second_sunday", "third_sunday", "first_sunday_after_labor_day"
function getHolidayDate(holiday, year) {
  if (holiday.dynamic === "second_sunday")
    return getNthSunday(year, holiday.month, 2);
  if (holiday.dynamic === "third_sunday")
    return getNthSunday(year, holiday.month, 3);
  if (holiday.dynamic === "first_sunday_after_labor_day") {
    const labor = getLaborDay(year);
    if (!labor) return null;
    for (let i = 1; i <= 7; i++) {
      const d = new Date(labor);
      d.setDate(labor.getDate() + i);
      if (d.getDay() === 0) return d;
    }
    return null;
  }
  if (typeof holiday.day === "number") {
    return new Date(year, holiday.month - 1, holiday.day);
  }
  return null;
}

function checkUpcomingSpecialDates(daysAhead = 14) {
  const { birthdays = [], anniversaries = [], holidays = [] } = CONFIG.specialDates;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const alerts = [];

  const pushIfWithinWindow = (date, label) => {
    if (!date) return false;
    date.setHours(0, 0, 0, 0);
    const diff = Math.round((date - today) / 86400000);
    if (diff >= 0 && diff <= daysAhead) {
      alerts.push(`${label} in ${diff} day${diff === 1 ? "" : "s"}`);
      return true;
    }
    return false;
  };

  for (const b of birthdays) {
    for (const yearOffset of [0, 1]) {
      const year = today.getFullYear() + yearOffset;
      if (pushIfWithinWindow(
        new Date(year, b.month - 1, b.day),
        `🎂 Birthday: ${b.name} (${b.month}/${b.day})`
      )) break;
    }
  }

  for (const a of anniversaries) {
    for (const yearOffset of [0, 1]) {
      const year = today.getFullYear() + yearOffset;
      const label = a.year
        ? `💍 Anniversary: ${a.name} — ${year - a.year} year${year - a.year === 1 ? "" : "s"}`
        : `💍 Anniversary: ${a.name}`;
      if (pushIfWithinWindow(new Date(year, a.month - 1, a.day), label)) break;
    }
  }

  for (const h of holidays) {
    for (const yearOffset of [0, 1]) {
      const year = today.getFullYear() + yearOffset;
      const hday = getHolidayDate(h, year);
      if (!hday) continue;
      if (pushIfWithinWindow(hday, `📅 ${h.name}: ${hday.toDateString()}`)) break;
    }
  }

  return alerts;
}

// ── MCP Tools ─────────────────────────────────────────────────────────────────

const TOOLS = [
  mailBody.tool,
  dailyBriefing.dailyBriefingTool,
  {
    name: "read_mail",
    description:
      "Search Apple Mail inboxes, defaulting to unread or flagged messages from the last 30 days. Set scope to all and all_dates true to search all messages. Each call scans 100 inbox entries per account by default (adjustable to 1–1000) and sorts matches newest first within that slice. Use next_offset for more matches in the slice, then next_scan_cursor to advance through the inbox. Positions can shift as mail changes; ordering is not global. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        max_messages: {
          type: "number",
          description: "Max emails to return per account (default 10)",
        },
        accounts: {
          type: "array",
          maxItems: 20,
          items: { type: "string" },
          description:
            "Specific Apple Mail account names to check. Defaults to config.json mail.accounts if omitted.",
        },
        days_back: {
          type: "number",
          description:
            "Only consider mail received in the last N days (default 30). Keeps queries fast on large inboxes.",
        },
        sender: { type: "string", maxLength: 200, description: "Optional case-insensitive sender substring." },
        subject: { type: "string", maxLength: 200, description: "Optional case-insensitive subject substring." },
        offset: { type: "integer", description: "Zero-based offset applied separately to each account (default 0)." },
        scan_cursor: { type: "integer", description: "Zero-based raw inbox position for the next scan slice, per account (default 0)." },
        scan_limit: { type: "integer", description: "Inbox entries to scan per account and call (default 100, maximum 1000); lower this if Mail times out." },
        scope: { type: "string", enum: ["unread_flagged", "all"], description: "Message selection (default unread_flagged)." },
        all_dates: { type: "boolean", description: "Search all dates instead of the days_back window (default false)." },
        include_previews: { type: "boolean", description: "Fetch previews for returned messages (default false). May load message bodies from the provider." },
      },
    },
  },
  {
    name: "read_calendar",
    description:
      "Read calendar events from Apple Calendar via EventKit (recurring events are properly expanded). Excludes the calendars listed in config.json (calendar.excludedCalendars). Reminders are not included (events only). Also returns alerts for upcoming birthdays, anniversaries, and holidays configured in config.json (specialDates) within 14 days.",
    inputSchema: {
      type: "object",
      properties: {
        days_ahead: {
          type: "number",
          description: "Days from the start of today (default 7, max 30)",
        },
        today_only: {
          type: "boolean",
          description: "If true, return only today's events.",
        },
      },
    },
  },
  {
    name: "search_photos",
    description:
      "Search the macOS Photos library by metadata only (no image data returned). Returns identifiers, filenames, favorites, dimensions, creation dates, and GPS when present. Filter by album, date, favorites, or filename; there is no GPS filter. Use view_photos to see selected images. Set list_albums to discover albums. The keyword argument matches filenames, not scene labels or tags.",
    inputSchema: {
      type: "object",
      properties: {
        album: {
          type: "string",
          description: "Exact album title to search within. Omit to search the whole library.",
        },
        favorites_only: {
          type: "boolean",
          description: "Only return photos marked Favorite.",
        },
        days_back: {
          type: "number",
          description: "Only photos created in the last N days.",
        },
        keyword: {
          type: "string",
          description: "Case-insensitive match against the photo's filename only (NOT scene labels or tags).",
        },
        limit: {
          type: "number",
          description: "Max results (default 50, max 200).",
        },
        list_albums: {
          type: "boolean",
          description: "If true, ignore other filters and return the list of albums with photo counts.",
        },
        offset: { type: "integer", description: "Zero-based offset after filtering (default 0, max 10000)." },
      },
    },
  },
  {
    name: "view_photos",
    description:
      "Export a shortlist of photos as downscaled JPEGs. iCloud downloads are disabled unless allow_icloud_download is true. Temporary copies are removed after the call. Request 3-4 ids per call.",
    inputSchema: {
      type: "object",
      properties: {
        ids: {
          type: "array",
          items: { type: "string" },
          description: "Photo ids from search_photos. Request 3-4 at a time. Required.",
        },
        max_dim: {
          type: "number",
          description: "Longest-edge pixel cap (default 640).",
        },
        allow_icloud_download: {
          type: "boolean",
          description: "Allow PhotoKit to download iCloud-only photos (default false).",
        },
      },
      required: ["ids"],
    },
  },
  {
    name: "create_note",
    description:
      "Create a NEW note in Apple Notes. CREATE-ONLY: never edits, appends to, or deletes existing notes. Writes into a folder (default from config.json notes.defaultFolder), creating that folder if it does not exist. Two modes: (1) plain text (default) — newlines are preserved as line breaks. (2) markdown:true — renders light Markdown (#/##/### headings, **bold**, *italic*, '-'/'1.' lists, '---' dividers) as native Notes formatting; use this for longer formatted documents. Title/body are passed to osascript as argv to avoid quote/apostrophe escaping problems.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Note title (also rendered as the first bold line of the note)." },
        body: { type: "string", description: "Note body. Plain text by default (newlines preserved). If markdown:true, treated as light Markdown." },
        folder: { type: "string", description: "Notes folder to create the note in. Defaults to config.json notes.defaultFolder. Created if missing." },
        markdown: { type: "boolean", description: "If true, render the body as light Markdown into native Notes formatting. Default false (plain text, newlines preserved)." }
      },
      required: ["title", "body"]
    }
  },
];

// Validate at runtime: tool schemas are hints to clients, not a security boundary.
const INTEGER_LIMITS = {
  read_mail: { max_messages: [1, 100], days_back: [1, 3650], offset: [0, 1000], scan_cursor: [0, 2147482647], scan_limit: [1, 1000] },
  read_calendar: { days_ahead: [1, 30] },
  search_photos: { days_back: [1, 36500], limit: [1, 200], offset: [0, 10000] },
  view_photos: { max_dim: [64, 2048] },
};

for (const tool of TOOLS) {
  for (const [key, [minimum, maximum]] of Object.entries(INTEGER_LIMITS[tool.name] || {})) {
    Object.assign(tool.inputSchema.properties[key], { type: "integer", minimum, maximum });
  }
}

function validateArguments(name, args) {
  const tool = TOOLS.find((item) => item.name === name);
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  if (args === undefined) args = {};
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Arguments must be an object");
  for (const required of tool.inputSchema.required || []) {
    if (!(required in args)) throw new Error(`Missing required argument: ${required}`);
  }
  for (const [key, value] of Object.entries(args)) {
    const schema = tool.inputSchema.properties[key];
    if (!schema) throw new Error(`Unknown argument: ${key}`);
    if (schema.type === "array") {
      if (!Array.isArray(value) || value.length > 100 || value.some((v) => typeof v !== "string" || !v.length || v.includes("\0")))
        throw new Error(`${key} must be an array of at most 100 nonempty strings without NUL`);
      if (key === "ids" && (!value.length || value.some((v) => v.startsWith("--"))))
        throw new Error("ids must contain photo identifiers, not flags");
    } else if ((schema.type === "integer" ? typeof value !== "number" : typeof value !== schema.type) || (schema.type === "string" && value.includes("\0"))) {
      throw new Error(`Invalid ${key}: expected ${schema.type} without NUL`);
    }
    const bounds = INTEGER_LIMITS[name]?.[key];
    if (bounds && (!Number.isInteger(value) || value < bounds[0] || value > bounds[1]))
      throw new Error(`${key} must be an integer between ${bounds[0]} and ${bounds[1]}`);
    if (name === "read_mail" && typeof value === "string" && schema.maxLength !== undefined && value.length > schema.maxLength)
      throw new Error(`${key} must be at most ${schema.maxLength} characters`);
    if (name === "read_mail" && schema.enum && !schema.enum.includes(value))
      throw new Error(`${key} must be one of the supported values`);
  }
  return args;
}

// ── Tool Handlers ─────────────────────────────────────────────────────────────

function handleReadMail({ max_messages = 10, accounts, days_back = 30, offset = 0, sender = '', subject = '', scan_cursor = 0, scan_limit = 100, scope = 'unread_flagged', all_dates = false, include_previews = false } = {}) {
  const targetAccounts = accounts && accounts.length ? accounts : CONFIG.mail.accounts;
  if (!Array.isArray(targetAccounts) || targetAccounts.some((a) => typeof a !== 'string' || !a.length || a.includes('\0'))) {
    throw new Error('Configured mail accounts must be nonempty strings without NUL');
  }
  if (targetAccounts.length > 20) throw new Error('At most 20 mail accounts may be checked per call');
  if (!targetAccounts.length) {
    return { isError: true, content: [{ type: 'text', text: 'No mail accounts configured. Add account names to config.json under mail.accounts.' }] };
  }

  // Fixed script; account and numeric values are passed as argv. Each text field
  // is base64 encoded by Foundation to preserve tabs, newlines and Unicode.
  const script = `use framework "Foundation"
use scripting additions
on encodeText(inputText)
  set nsText to current application's NSString's stringWithString:(inputText as text)
  set bytes to nsText's dataUsingEncoding:(current application's NSUTF8StringEncoding)
  return (bytes's base64EncodedStringWithOptions:0) as text
end encodeText
on run argv
  set acctName to item 1 of argv
  set daysBack to (item 2 of argv) as integer
  set scopeName to "unread_flagged"
  set allDates to false
  set scanCursor to 0
  set scanLimit to 100
  if (count of argv) ≥ 7 then
    set scopeName to item 4 of argv
    set allDates to (item 5 of argv is "true")
    set scanCursor to (item 6 of argv) as integer
    set scanLimit to (item 7 of argv) as integer
  end if
  tell application "Mail"
    launch
    set acct to account acctName
    set inboxRef to mailbox "INBOX" of acct
    set referenceDate to current date
    set cutoffDate to referenceDate - (daysBack * days)
    set output to ""
    set inboxCount to count messages of inboxRef
    set scanEnd to scanCursor + scanLimit
    if scanEnd > inboxCount then set scanEnd to inboxCount
    if scanCursor < inboxCount then
      repeat with messageIndex from (scanCursor + 1) to scanEnd
        set m to message messageIndex of inboxRef
        set msgDate to date received of m
        set msgRead to read status of m
        set msgFlagged to flagged status of m
        if (allDates or msgDate > cutoffDate) and (scopeName is "all" or msgRead is false or msgFlagged is true) then
          set msgId to id of m as text
          set msgSender to sender of m as text
          set msgSubject to subject of m as text
          set msgTime to (msgDate - referenceDate) as integer
          set output to output & (my encodeText(msgId)) & tab & (my encodeText(msgSender)) & tab & (my encodeText(msgSubject)) & tab & (my encodeText(msgDate as text)) & tab & msgTime & tab & (msgRead as text) & tab & (msgFlagged as text) & linefeed
        end if
      end repeat
    end if
    if scanEnd < inboxCount then set output to output & "#SCAN_TRUNCATED" & linefeed
    return output
  end tell
end run`;

  // A second call fetches bodies only for the selected page. Message IDs are
  // passed as argv and resolved in the same account and inbox as the scan.
  const previewScript = `use framework "Foundation"
use scripting additions
on encodeText(inputText)
  set nsText to current application's NSString's stringWithString:(inputText as text)
  set bytes to nsText's dataUsingEncoding:(current application's NSUTF8StringEncoding)
  return (bytes's base64EncodedStringWithOptions:0) as text
end encodeText
on run argv
  set acctName to item 1 of argv
  set requestedIds to rest of argv
  set output to ""
  tell application "Mail"
    set inboxRef to mailbox "INBOX" of account acctName
    repeat with requestedId in requestedIds
      set idText to requestedId as text
      try
        set msgId to idText as integer
        set m to message id msgId of inboxRef
        set preview to content of m as text
        if (count of preview) > 200 then set preview to (text 1 thru 200 of preview) & "..."
        set output to output & (my encodeText(idText)) & tab & "x" & (my encodeText(preview)) & linefeed
      on error
        set output to output & (my encodeText(idText)) & tab & "E" & linefeed
      end try
    end repeat
  end tell
  return output
end run`;

  const results = [];
  let failed = 0;
  const deadline = Date.now() + 60000;
  const timeRemaining = () => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const error = new Error('Mail request deadline reached');
      error.code = 'ETIMEDOUT';
      throw error;
    }
    return Math.min(20000, remaining);
  };
  for (const account of targetAccounts) {
    try {
      const args = [account, days_back, max_messages];
      if (scan_cursor !== 0 || scan_limit !== 100 || scope !== 'unread_flagged' || all_dates) args.push(scope, String(all_dates), scan_cursor, scan_limit);
      const raw = runOsascript(script, args, timeRemaining());
      const unique = new Map();
      let scanTruncated = false;
      for (const line of raw ? raw.split('\n') : []) {
        if (line === '#SCAN_TRUNCATED') { scanTruncated = true; continue; }
        const fields = line.split('\t');
        if (fields.length !== 7 || !/^-?\d+$/.test(fields[4]) || !['true', 'false'].includes(fields[5]) || !['true', 'false'].includes(fields[6])) {
          throw new Error('Unexpected Mail output');
        }
        const decode = (field) => Buffer.from(field, 'base64').toString('utf8');
        const message = { id: decode(fields[0]), sender: decode(fields[1]), subject: decode(fields[2]), date: decode(fields[3]), unread: fields[5] === 'false', flagged: fields[6] === 'true', sort_time: Number(fields[4]) };
        if (!/^\d+$/.test(message.id) || !Number.isSafeInteger(message.sort_time)) throw new Error('Unexpected Mail output');
        const previous = unique.get(message.id);
        if (previous) {
          previous.unread ||= message.unread;
          previous.flagged ||= message.flagged;
        } else unique.set(message.id, message);
      }
      const senderQuery = sender.toLowerCase();
      const subjectQuery = subject.toLowerCase();
      const filtered = [...unique.values()].filter((m) => m.sender.toLowerCase().includes(senderQuery) && m.subject.toLowerCase().includes(subjectQuery));
      filtered.sort((a, b) => b.sort_time - a.sort_time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const messages = filtered.slice(offset, offset + max_messages).map(({ sort_time, ...message }) => message);
      const nextOffset = offset + messages.length < filtered.length ? offset + messages.length : null;
      let previewError = null;
      if (include_previews && messages.length) {
        try {
          const previewRaw = runOsascript(previewScript, [account, ...messages.map((message) => message.id)], timeRemaining());
          const previews = new Map();
          for (const line of previewRaw ? previewRaw.split('\n') : []) {
            const fields = line.split('\t');
            if (fields.length !== 2 || (fields[1] !== 'E' && !fields[1].startsWith('x'))) throw new Error('Unexpected Mail output');
            const id = Buffer.from(fields[0], 'base64').toString('utf8');
            if (previews.has(id) || !messages.some((message) => message.id === id)) throw new Error('Unexpected Mail output');
            previews.set(id, fields[1] === 'E' ? null : Buffer.from(fields[1].slice(1), 'base64').toString('utf8'));
          }
          for (const message of messages) {
            message.preview = previews.get(message.id) ?? null;
            if (message.preview === null) previewError = 'Some previews could not be read; messages may have moved or become unavailable.';
          }
        } catch {
          for (const message of messages) message.preview = null;
          previewError = 'Unable to read selected message previews; check Mail access or try again.';
        }
      }
      if (previewError) failed++;
      results.push({ account, messages, total_matches_in_scan: filtered.length, offset, truncated: nextOffset !== null || scanTruncated, next_offset: nextOffset, scan_cursor, scan_limit, next_scan_cursor: scanTruncated ? scan_cursor + scan_limit : null, scan_truncated: scanTruncated, error: previewError });
    } catch (error) {
      failed++;
      const reason = error.code === 'ETIMEDOUT' ? 'Mail request timed out; try a shorter date window.'
        : error.code === 'ENOENT' ? 'osascript is unavailable; run on macOS.'
        : error.message === 'Unexpected Mail output' ? 'Mail returned unexpected data.'
        : 'Unable to read this account; check Mail access and account name.';
      results.push({ account, messages: [], total_matches_in_scan: null, offset, truncated: false, next_offset: null, scan_cursor, scan_limit, next_scan_cursor: null, scan_truncated: null, error: reason });
    }
  }
  return {
    isError: failed > 0,
    content: [{ type: 'text', text: JSON.stringify({ scope, days_back: all_dates ? null : days_back, accounts: results, pagination: 'Per account, follow next_offset within this scan first, then next_scan_cursor with offset 0. Keep the same filters and scan_limit. Results are sorted only within each scan. Cursors are live inbox positions: mailbox changes can cause skips or repeats.' }) }],
  };
}

function handleReadCalendar({ days_ahead = 7, today_only = false } = {}) {
  const excluded = CONFIG.calendar.excludedCalendars || [];
  const daysToFetch = today_only ? 1 : days_ahead;

  // Spawn the Swift EventKit helper. It correctly expands recurring events
  // (which AppleScript cannot) and returns JSON.
  const helperArgs = today_only ? ["--today"] : ["--days", String(daysToFetch)];

  let events = [];
  let error = null;
  let failed = false;
  try {
    const stdout = execFileSync(CALENDAR_HELPER, helperArgs, {
      encoding: "utf8",
      timeout: 30000,
    });
    const parsed = JSON.parse(stdout);

    if (parsed && parsed.error) {
      failed = true;
      error = `Unable to read calendar: ${parsed.error}`;
    } else if (Array.isArray(parsed) && parsed.every((event) => event && typeof event.id === "string")) {
      events = parsed.filter((e) => !excluded.includes(e.calendar)).map(({ id, calendar, title, start_iso, end_iso, start_human, end_human, all_day, is_recurring, location }) => ({ id, calendar, title, start_iso, end_iso, start_human, end_human, all_day, is_recurring, location }));
      events.sort((a, b) => String(a.start_iso).localeCompare(String(b.start_iso)));
    } else {
      failed = true;
      error = "Unable to read calendar: unexpected helper output. Rebuild with ./build.sh and retry.";
    }
  } catch (e) {
    failed = true;
    error = `Unable to read calendar (helper failed): ${helperError(e)}`;
  }

  const specialAlerts = checkUpcomingSpecialDates(14);
  return {
    isError: failed,
    content: [
      {
        type: "text",
        text: JSON.stringify({ days: daysToFetch, window: "From local start of today; end is exclusive", excluded_calendars: excluded, events, special_dates_next_14_days: specialAlerts, error }),
      },
    ],
  };
}

// ── Photo Handlers ─────────────────────────────────────────────────────────────

function handleSearchPhotos({
  album,
  favorites_only,
  days_back,
  keyword,
  limit = 50,
  offset = 0,
  list_albums = false,
} = {}) {
  const helperArgs = list_albums ? ["--list-albums"] : ["--search"];
  if (!list_albums) {
    if (album) helperArgs.push("--album", album);
    if (favorites_only) helperArgs.push("--favorites");
    if (typeof days_back === "number") helperArgs.push("--days", String(days_back));
    if (keyword) helperArgs.push("--keyword", keyword);
    helperArgs.push("--limit", String(Math.min(limit, 200)));
    helperArgs.push("--offset", String(offset));
  }

  let text;
  let failed = false;
  try {
    const stdout = execFileSync(PHOTOS_HELPER, helperArgs, {
      encoding: "utf8",
      timeout: 60000,
    });
    const parsed = JSON.parse(stdout);

    if (parsed && parsed.error) {
      failed = true;
      text = `Unable to read Photos: ${parsed.error}`;
    } else if (list_albums && Array.isArray(parsed)) {
      text = JSON.stringify({ albums: parsed });
    } else if (!list_albums && parsed && Array.isArray(parsed.items) && typeof parsed.has_more === "boolean" && typeof parsed.scan_truncated === "boolean" && parsed.offset === offset && (parsed.next_offset === null || (Number.isInteger(parsed.next_offset) && parsed.next_offset > offset && parsed.next_offset <= 10000))) {
      text = JSON.stringify({ ...parsed, pagination: "Offsets apply after filters; results may shift when the library changes. A null next_offset with has_more means the 10000 offset limit was reached. If scan_truncated is true, more matches may exist." });
    } else {
      failed = true;
      text = "Unexpected helper output. Rebuild the Photos helper with ./build.sh and retry.";
    }
  } catch (e) {
    failed = true;
    text = `Unable to read Photos (helper failed): ${helperError(e)}`;
  }

  return { isError: failed, content: [{ type: "text", text }] };
}

function handleViewPhotos({ ids, max_dim = 640, allow_icloud_download = false } = {}) {
  if (!ids || !ids.length) {
    return { content: [{ type: "text", text: "No photo ids provided." }] };
  }
  let tempDir;

  // The client caps a single tool result near 1MB. base64 inflates bytes ~33%,
  // so we budget against the encoded size and stop before we blow the ceiling.
  const SIZE_BUDGET = 900 * 1024; // ~900KB of base64, leaving headroom for JSON.

  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "local-apple-mcp-"));
    const helperArgs = ["--export", "--ids", ...ids, "--max-dim", String(max_dim), "--out", tempDir];
    if (allow_icloud_download) helperArgs.push("--allow-icloud-download");
    const stdout = execFileSync(PHOTOS_HELPER, helperArgs, {
      encoding: "utf8",
      timeout: 120000,
    });
    const parsed = JSON.parse(stdout);

    if (parsed && parsed.error) {
      return { isError: true, content: [{ type: "text", text: `Export failed: ${parsed.error}` }] };
    }

    const content = [];
    let used = 0;
    const skipped = [];
    let failed = false;

    for (const item of parsed) {
      if (item.ok && item.path) {
        try {
          const b64 = fs.readFileSync(item.path).toString("base64");
          if (used + b64.length > SIZE_BUDGET) {
            // Out of room in this result — defer to a follow-up call.
            skipped.push(item.id);
            continue;
          }
          used += b64.length;
          content.push({ type: "text", text: `Photo id: ${item.id}` });
          content.push({ type: "image", data: b64, mimeType: "image/jpeg" });
        } catch {
          failed = true;
          content.push({
            type: "text",
            text: `Could not read exported file for ${item.id}`,
          });
        }
      } else {
        failed = true;
        content.push({ type: "text", text: `Export failed for ${item.id}${item.error ? `: ${item.error}` : ""}` });
      }
    }

    if (skipped.length) {
      content.push({
        type: "text",
        text:
          `## Note\n${skipped.length} photo(s) were not included to stay under the 1MB result cap. ` +
          `Call view_photos again with just these ids to see them:\n${skipped.join("\n")}`,
      });
    }
    if (!content.length) {
      failed = true;
      content.push({ type: "text", text: "No photos could be exported." });
    }
    return { isError: failed, content };
  } catch (e) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `Export failed: ${helperError(e)}`,
        },
      ],
    };
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

// ── Note Handler (write tool — create-only) ─────────────────────────────────────

function htmlEscape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Light inline Markdown → HTML. Input MUST already be HTML-escaped (none of the
// tokens below collide with the escaped &amp;/&lt;/&gt; sequences). Bold is
// processed before italic so '**x**' is not mis-parsed as nested italics.
function mdInline(s) {
  return s
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\*(.+?)\*/g, "<i>$1</i>")
    .replace(/`(.+?)`/g, "<tt>$1</tt>");
}

// Light block-level Markdown → HTML for Apple Notes. Supports #/##/### headings,
// unordered (-, *) and ordered (1.) lists, '---' dividers, inline bold/italic/code,
// and blank-line spacing. Anything else passes through as a plain line. Apple Notes
// honors only a small HTML subset, so this stays deliberately light.
function markdownToHtml(body) {
  const lines = String(body).split("\n");
  const out = [];
  let listType = null; // "ul" | "ol" | null

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  for (const raw of lines) {
    const heading = raw.match(/^(#{1,3})\s+(.*)$/);
    const bullet = raw.match(/^\s*[-*]\s+(.*)$/);
    const ordered = raw.match(/^\s*\d+\.\s+(.*)$/);
    const divider = /^\s*([-*_])\1{2,}\s*$/.test(raw);

    if (heading) {
      closeList();
      const tag = heading[1].length === 1 ? "h1" : heading[1].length === 2 ? "h2" : "h3";
      out.push(`<${tag}>${mdInline(htmlEscape(heading[2]))}</${tag}>`);
    } else if (divider) {
      // Apple Notes silently drops <hr>, so render a visible em-dash rule instead.
      closeList();
      out.push("<div>————————————————</div>");
    } else if (bullet) {
      if (listType !== "ul") {
        closeList();
        out.push("<ul>");
        listType = "ul";
      }
      out.push(`<li>${mdInline(htmlEscape(bullet[1]))}</li>`);
    } else if (ordered) {
      if (listType !== "ol") {
        closeList();
        out.push("<ol>");
        listType = "ol";
      }
      out.push(`<li>${mdInline(htmlEscape(ordered[1]))}</li>`);
    } else if (raw.trim() === "") {
      closeList();
      out.push("<div><br></div>");
    } else {
      closeList();
      out.push(`<div>${mdInline(htmlEscape(raw))}</div>`);
    }
  }
  closeList();
  return out.join("");
}

function handleCreateNote({ title, body, folder, markdown } = {}) {
  if (!title || !body) {
    return { isError: true, content: [{ type: "text", text: "create_note requires both 'title' and 'body'." }] };
  }
  const folderName = folder || CONFIG.notes.defaultFolder;
  const bodyHtml = markdown
    ? markdownToHtml(body)
    : htmlEscape(body).split("\n").map((l) => `<div>${l.length ? l : "<br>"}</div>`).join("");
  const htmlBody = `<div><b>${htmlEscape(title)}</b></div>` + bodyHtml;

  // argv-based AppleScript: item 1 = HTML body, item 2 = folder name.
  // Uses the default Notes account. If your notes live under a specific account
  // (e.g. "iCloud"), wrap the make/exists lines in: tell account "iCloud" ... end tell
  const script = `on run argv
  set noteHTML to item 1 of argv
  set folderName to item 2 of argv
  tell application "Notes"
    if not (exists folder folderName) then
      make new folder with properties {name:folderName}
    end if
    make new note at folder folderName with properties {body:noteHTML}
  end tell
  return "ok"
end run`;

  try {
    execFileSync("osascript", ["-e", script, htmlBody, folderName], {
      encoding: "utf8",
      timeout: 20000,
    });
    return { content: [{ type: "text", text: `Created note "${title}" in Notes folder "${folderName}".` }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: `Failed to create note: ${e.message.split("\n")[0]}` }] };
  }
}

// ── MCP Protocol ──────────────────────────────────────────────────────────────

const rl = readline.createInterface({
  input: process.stdin,
  terminal: false,
});

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

rl.on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }

  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string" || (Object.prototype.hasOwnProperty.call(msg, "id") && typeof msg.id !== "string" && !(typeof msg.id === "number" && Number.isInteger(msg.id)))) {
    send({ jsonrpc: "2.0", id: (msg && typeof msg === "object" && !Array.isArray(msg) && (typeof msg.id === "string" || (typeof msg.id === "number" && Number.isInteger(msg.id)))) ? msg.id : null, error: { code: -32600, message: "Invalid Request" } });
    return;
  }
  const { id, method, params } = msg;
  // Notifications have no id and must never receive a response.
  if (!Object.prototype.hasOwnProperty.call(msg, "id")) return;

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: {
          name: "local-apple-mcp",
          version: "1.0.0",
        },
      },
    });
  } else if (method === "ping") {
    send({ jsonrpc: "2.0", id, result: {} });
  } else if (method === "tools/list") {
    send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  } else if (method === "tools/call") {
    try {
      if (!params || typeof params !== "object" || Array.isArray(params) || typeof params.name !== "string") {
        throw new Error("tools/call requires params with a tool name");
      }
      const { name, arguments: args } = params;
      let result;
      validateArguments(name, args);
      if (name === "read_mail") result = handleReadMail(args);
      else if (name === "daily_briefing") result = dailyBriefing.handleDailyBriefing(args, { readMail: handleReadMail, readCalendar: handleReadCalendar });
      else if (name === "read_mail_body") result = mailBody.handle(args);
      else if (name === "read_calendar") result = handleReadCalendar(args);
      else if (name === "search_photos") result = handleSearchPhotos(args);
      else if (name === "view_photos") result = handleViewPhotos(args);
      else if (name === "create_note") result = handleCreateNote(args);
      else
        result = {
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
        };
      send({ jsonrpc: "2.0", id, result });
    } catch (e) {
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: e.message },
      });
    }
  } else if (method === "notifications/initialized") {
    // no-op
  } else {
    send({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
});
