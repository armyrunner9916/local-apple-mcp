#!/usr/bin/env node
/**
 * local-apple-mcp — a locally running MCP server for Apple apps on macOS.
 *
 * Runs on your Mac using Apple frameworks and AppleScript, without API keys.
 * The MCP client may send results to a remote model provider; Apple services may
 * sync data or download iCloud assets when explicitly requested.
 *
 * Tools:
 *   read_mail       (read-only)   Apple Mail — unread + flagged messages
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
  {
    name: "read_mail",
    description:
      "Read unread and flagged emails from Apple Mail. Returns sender, subject, date, and a short preview. Read-only — never sends, deletes, or modifies anything. Which accounts are checked comes from config.json (mail.accounts) unless you pass specific accounts.",
    inputSchema: {
      type: "object",
      properties: {
        max_messages: {
          type: "number",
          description: "Max emails to return per account (default 10)",
        },
        accounts: {
          type: "array",
          items: { type: "string" },
          description:
            "Specific Apple Mail account names to check. Defaults to config.json mail.accounts if omitted.",
        },
        days_back: {
          type: "number",
          description:
            "Only consider mail received in the last N days (default 30). Keeps queries fast on large inboxes.",
        },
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
          description: "How many days ahead to look (default 7, max 7)",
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
      "Search the macOS Photos library by metadata ONLY (no image data returned). Returns JSON: id, filename, favorite, dimensions, orientation, creation date, and GPS when present. Read-only. Use this FIRST to narrow candidates cheaply, then pass the best ids to view_photos to actually see them. To discover album names, set list_albums true. NOTE: PhotoKit does not expose Apple's on-device scene labels or user keyword tags via public query, so the 'keyword' arg matches the FILENAME only. Real subject/scene matching is done by the model viewing the shortlist via view_photos; pre-filter on album, location (GPS), date, and favorites.",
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
  read_mail: { max_messages: [1, 100], days_back: [1, 3650] },
  read_calendar: { days_ahead: [1, 7] },
  search_photos: { days_back: [1, 36500], limit: [1, 200] },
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
  }
  return args;
}

// ── Tool Handlers ─────────────────────────────────────────────────────────────

function handleReadMail({ max_messages = 10, accounts, days_back = 30 } = {}) {
  const targetAccounts =
    accounts && accounts.length ? accounts : CONFIG.mail.accounts;

  if (!Array.isArray(targetAccounts) || targetAccounts.some((a) => typeof a !== "string" || !a.length || a.includes("\0"))) {
    throw new Error("Configured mail accounts must be nonempty strings without NUL");
  }

  if (!targetAccounts || targetAccounts.length === 0) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text:
            "No mail accounts configured. Copy config.example.json to config.json and add " +
            "your Apple Mail account names under mail.accounts. The name must match exactly " +
            "what Apple Mail shows in Settings → Accounts (e.g. \"Google\" or \"you@gmail.com\").",
        },
      ],
    };
  }

  const results = [];
  let failed = 0;

  for (const account of targetAccounts) {
    const script = `
on run argv
  set acctName to item 1 of argv
  set daysBack to (item 2 of argv) as integer
  set maxMessages to (item 3 of argv) as integer
tell application "Mail"
  launch
  set output to ""
  set acct to account acctName
  set inboxRef to mailbox "INBOX" of acct
  set cutoffDate to (current date) - (daysBack * days)
  set unreadMessages to (messages of inboxRef whose read status is false and date received > cutoffDate)
  set flaggedMessages to (messages of inboxRef whose flagged status is true and date received > cutoffDate)
  set allMessages to unreadMessages & flaggedMessages
  set msgCount to 0
  repeat with m in allMessages
    if msgCount >= maxMessages then exit repeat
    set msgCount to msgCount + 1
    set msgSender to sender of m
    set msgSubject to subject of m
    set msgDate to date received of m as string
    set msgRead to read status of m
    set msgFlagged to flagged status of m
    set preview to (content of m)
    if (count of preview) > 200 then
      set preview to (text 1 thru 200 of preview) & "..."
    end if
    set output to output & "---" & linefeed
    set output to output & "ACCOUNT: " & acctName & linefeed
    set output to output & "FROM: " & msgSender & linefeed
    set output to output & "SUBJECT: " & msgSubject & linefeed
    set output to output & "DATE: " & msgDate & linefeed
    set output to output & "UNREAD: " & (not msgRead) & linefeed
    set output to output & "FLAGGED: " & msgFlagged & linefeed
    set output to output & "PREVIEW: " & preview & linefeed
  end repeat
  if output is "" then
    return "Account " & acctName & ": no unread or flagged messages in the last " & daysBack & " days."
  end if
  return output
end tell
end run`;

    try {
      const result = runOsascript(script, [account, days_back, max_messages], 20000);
      if (result) results.push(result);
    } catch (e) {
      failed++;
      results.push(`Account ${account}: Unable to read (${e.message.split("\n")[0]})`);
    }
  }

  const output =
    results.join("\n\n") || "No unread or flagged messages found.";

  return {
    isError: failed > 0,
    content: [
      {
        type: "text",
        text:
          `## Mail Summary\n` +
          `Checked accounts: ${targetAccounts.join(", ")}\n` +
          `Window: last ${days_back} days\n\n` +
          `${output}\n\n` +
          `## Action Required\n` +
          `Review messages marked UNREAD: true or FLAGGED: true and flag any needing a response.`,
      },
    ],
  };
}

function handleReadCalendar({ days_ahead = 7, today_only = false } = {}) {
  const excluded = CONFIG.calendar.excludedCalendars || [];
  const daysToFetch = today_only ? 1 : Math.min(days_ahead, 7);

  // Spawn the Swift EventKit helper. It correctly expands recurring events
  // (which AppleScript cannot) and returns JSON.
  const helperArgs = today_only ? ["--today"] : ["--days", String(daysToFetch)];

  let calendarOutput = "";
  let failed = false;
  try {
    const stdout = execFileSync(CALENDAR_HELPER, helperArgs, {
      encoding: "utf8",
      timeout: 30000,
    });
    const parsed = JSON.parse(stdout);

    if (parsed && parsed.error) {
      failed = true;
      calendarOutput = `Unable to read calendar: ${parsed.error}`;
    } else if (Array.isArray(parsed)) {
      const filtered = parsed.filter((e) => !excluded.includes(e.calendar));

      if (filtered.length === 0) {
        calendarOutput = "No events found.";
      } else {
        // Sort by start time so the day reads chronologically.
        filtered.sort((a, b) => (a.start_iso < b.start_iso ? -1 : 1));

        calendarOutput = filtered
          .map((e) => {
            const lines = [
              "---",
              `CALENDAR: ${e.calendar}`,
              `TITLE: ${e.title}`,
              `START: ${e.start_human}`,
              `END: ${e.end_human}`,
              `ALL DAY: ${e.all_day}`,
            ];
            if (e.is_recurring) lines.push("RECURRING: true");
            if (e.location) {
              lines.push(`LOCATION: ${e.location.replace(/\n/g, ", ")}`);
            }
            return lines.join("\n");
          })
          .join("\n");
      }
    } else {
      failed = true;
      calendarOutput = "Unable to read calendar: unexpected helper output";
    }
  } catch (e) {
    failed = true;
    calendarOutput = `Unable to read calendar (helper failed): ${helperError(e)}`;
  }

  const specialAlerts = checkUpcomingSpecialDates(14);
  const alertsSection =
    specialAlerts.length > 0
      ? `## Upcoming Personal Dates (next 14 days)\n${specialAlerts.join("\n")}`
      : "## Upcoming Personal Dates\nNothing in the next 14 days.";

  const scope = today_only ? "today only" : `next ${daysToFetch} days`;
  const excludedNote = excluded.length ? excluded.join(", ") : "(none)";

  return {
    isError: failed,
    content: [
      {
        type: "text",
        text:
          `## Calendar Events (${scope})\n` +
          `Excluded: ${excludedNote}\n\n` +
          `${calendarOutput || "No events found."}\n\n` +
          `${alertsSection}`,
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
  list_albums = false,
} = {}) {
  const helperArgs = list_albums ? ["--list-albums"] : ["--search"];
  if (!list_albums) {
    if (album) helperArgs.push("--album", album);
    if (favorites_only) helperArgs.push("--favorites");
    if (typeof days_back === "number") helperArgs.push("--days", String(days_back));
    if (keyword) helperArgs.push("--keyword", keyword);
    helperArgs.push("--limit", String(Math.min(limit, 200)));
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
    } else if (list_albums) {
      text =
        `## Photo Albums\n` +
        parsed
          .map((a) => `- ${a.title} — ${a.count} photo${a.count === 1 ? "" : "s"}`)
          .join("\n");
    } else if (Array.isArray(parsed)) {
      text =
        parsed.length === 0
          ? "No photos matched those filters."
          : `## Photo Search Results (${parsed.length})\n` +
            `These are METADATA ONLY. Pick the best 4-8 ids and call view_photos to see them.\n\n` +
            parsed
              .map(
                (p) =>
                  `- id: ${p.id}\n  file: ${p.filename} | ${p.orientation} ${p.width}x${p.height}` +
                  `${p.favorite ? " | ★fav" : ""}` +
                  `${p.created_human ? `\n  taken: ${p.created_human}` : ""}` +
                  `${p.lat ? `\n  gps: ${p.lat}, ${p.lon}` : ""}`
              )
              .join("\n");
    } else {
      failed = true;
      text = "Unexpected helper output.";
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
