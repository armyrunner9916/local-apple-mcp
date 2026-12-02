# local-apple-mcp

A **locally running [MCP](https://modelcontextprotocol.io) server** that lets Claude — or another MCP client — work with your Apple apps on macOS: read across multiple Mail accounts, check your Calendar, find and view Photos, and drop finished notes into Apple Notes.

The server runs locally and has no server-side cloud service, API keys, or third-party dependencies. It accesses Apple's frameworks and apps on your Mac. **Tool results are sent to your MCP client, which may send them to a remote AI provider**; check your client's settings and privacy policy. Apple apps may also sync data with your configured accounts.

Built for people who juggle **multiple email accounts** and want an assistant that can read their **native Apple Mail / Calendar / Photos** to help plan a day, without connecting those apps to a separate hosted integration service.

## Why local?

The server runs on your Mac as a small set of Node files and two Swift helpers, under your own macOS user account and permissions. Your client and model provider may still process the returned data, as described above.

- **Read-only by default.** Mail, Calendar, and Photos tools read data. The one write tool (`create_note`) is *create-only* — it makes a new note and can't edit, append to, or delete anything.
- **No secrets.** There's nothing to configure but your own account names and dates, which live in a gitignored `config.json`.
- **Auditable.** Readable Node and Swift source, with zero npm dependencies.

## Tools

| Tool | Access | What it does |
| --- | --- | --- |
| `daily_briefing` | read-only | Gather bounded Calendar and/or Mail metadata with explicit source selection and references. |
| `read_mail` | read-only | Search inboxes including read messages and older mail; filter and page through bounded scans. Defaults to recent unread or flagged messages. |
| `read_mail_body` | read-only | Retrieve an inbox message's text body in bounded chunks on request. |
| `read_calendar` | read-only | Upcoming events via EventKit, with recurring events correctly expanded. Also surfaces configured birthdays/anniversaries/holidays within 14 days. |
| `search_photos` | read-only | Search by album, favorites, date or filename; return paginated metadata (including GPS when present), no image bytes. |
| `view_photos` | read-only | Export a shortlist of specific photos as downscaled JPEGs (to a temp folder) and return them as viewable images. |
| `create_note` | **create-only** | Make a **new** Apple Note (plain text or light Markdown). Never edits or deletes existing notes. |

See [TOOL_REFERENCE.md](TOOL_REFERENCE.md) for arguments, defaults, limits, and example calls.

For a walkthrough and an example summary using fictional data, see [DAILY_BRIEFING.md](DAILY_BRIEFING.md).

For a record of the December 2026 improvements, see [CHANGE_NOTES.txt](CHANGE_NOTES.txt).

## Requirements

- **macOS 14 (Sonoma) or later** — the Calendar helper uses the modern EventKit full-access API.
- **Node.js 18+** — `node --version` to check. No packages to install.
- **Xcode Command Line Tools** — provides the `swiftc` compiler used by `build.sh`. Install with `xcode-select --install`.
- An MCP client, e.g. **Codex CLI**, **Claude Desktop**, or **Claude Code**.

## Quick start

Run these commands in Terminal on the Mac that has your Apple apps and data:

```bash
git clone https://github.com/armyrunner9916/local-apple-mcp.git
cd local-apple-mcp

./build.sh
cp config.example.json config.json
npm run doctor
```

There is no `npm install` — the server has no dependencies. Edit `config.json`: replace the example accounts with the exact names from Mail settings and remove or change the sample personal dates. Then [connect your client](#wiring-it-into-your-mcp-client). If you only need Calendar or Photos, an empty `mail.accounts` array is fine.

After connecting, restart the client or start a new session and try: **“What is on my calendar today?”** Allow the Calendar access prompt if macOS shows one. You should see today's events or a message that none were found. For Mail, try asking for unread messages after configuring your account names. `npm run doctor` checks the local setup; see [Troubleshooting](#troubleshooting) if a check or tool fails.

The doctor checks the operating system, Node version, helper files, and configuration without running Apple apps, reading Apple data, or requesting permissions. It exits with status 1 for failed checks; warnings do not cause failure. It cannot verify macOS version, TCC permissions, account access, or client connectivity. Test those from the client you plan to use.

## Configuration

All of your personal settings live in `config.json` (which is gitignored, so it never gets committed). Copy `config.example.json` and edit:

```json
{
  "mail": {
    "accounts": ["you@gmail.com", "you@work.com"]
  },
  "calendar": {
    "excludedCalendars": ["Holidays in United States", "Siri Suggestions", "Birthdays"]
  },
  "notes": {
    "defaultFolder": "Claude Notes",
    "scriptsFolder": "Claude Scripts"
  },
  "specialDates": {
    "birthdays": [{ "name": "Alex Doe", "month": 3, "day": 14 }],
    "anniversaries": [{ "name": "Wedding Anniversary", "month": 6, "day": 8, "year": 2020 }],
    "holidays": [
      { "name": "Mother's Day", "month": 5, "dynamic": "second_sunday" },
      { "name": "New Year's Day", "month": 1, "day": 1 }
    ]
  }
}
```

**Field notes:**

- `mail.accounts` — must match **exactly** what Apple Mail shows in **Settings → Accounts** (e.g. `"Google"`, or the address). If a name is wrong, that account is skipped with an error. Leave the array empty and `read_mail` will just tell you to configure it.
- `calendar.excludedCalendars` — calendar titles to hide (holiday/suggestion noise). Anything not listed is included.
- `notes.defaultFolder` — where `create_note` puts notes when no folder is passed. Created automatically if it doesn't exist.
- `specialDates.holidays` — each holiday is either a **fixed date** (`month` + `day`) or **computed** via `dynamic`, which supports: `"second_sunday"`, `"third_sunday"`, `"first_sunday_after_labor_day"`.

If `config.json` is missing, the server still runs on sensible defaults (Mail simply reports that no accounts are configured).

## Granting macOS permissions

macOS controls access through Privacy & Security (TCC). It may attribute a request to the launching app, Terminal, a helper, or another process depending on how the client starts the server. A permission that works in Terminal does not necessarily apply to a desktop client. Run the tool from the client you intend to use, allow any relevant prompt, and check the process actually listed in **System Settings → Privacy & Security**.

| Tool | Access to grant when prompted | Where to check |
| --- | --- | --- |
| `read_mail`, `read_mail_body` | Automation to control Mail | Privacy & Security → Automation |
| `read_calendar` | Full calendar access | Privacy & Security → Calendars |
| `search_photos`, `view_photos` | Photos access | Privacy & Security → Photos |
| `create_note` | Automation to control Notes | Privacy & Security → Automation |

Mail uses AppleScript; Full Disk Access is not a blanket prerequisite for these tools. macOS may prompt only when a tool first requests access. If permission was denied, change the entry macOS shows in the relevant settings panel, fully quit and reopen the client, and retry. Photos settings generally list apps after they request access; there may be no control to manually add a client. See [Troubleshooting](#troubleshooting) if no prompt or entry appears.

### Why Photos asks for "Full Access" even though this is read-only

Apple's PhotoKit exposes only **two** permission levels: *"Add Photos Only"* and *"Full Access"* (read/write). **There is no read-only tier.** To read photo metadata or export a thumbnail at all, an app is required to request Full Access — there simply is no narrower permission to ask for.

This server never writes to your Photos library. `search_photos` reads metadata; `view_photos` exports downscaled copies to a private temporary folder, then removes it after the call. An abrupt termination may leave copies behind in your system temporary directory. No asset is created, edited, or deleted (see [`photos_helper.swift`](photos_helper.swift)). iCloud-only photos are not downloaded by default; `view_photos` can opt in with `allow_icloud_download: true`. The permission label is Apple's; the behavior is read-only.

## Wiring it into your MCP client

### Codex CLI

In Terminal on your Mac, from the repository directory:

```bash
codex mcp add local-apple -- "$(command -v node)" "$PWD/server.js"
codex mcp list
```

Start a new Codex CLI session and ask for today's calendar. The command records absolute paths; if you move the checkout or Node installation, update the server registration. The Terminal-launched CLI path has been exercised; a desktop app may be attributed different macOS permissions, particularly for Photos. Confirm access from the specific client you plan to use.

### Claude Desktop

Edit your `claude_desktop_config.json`:

- macOS path: `~/Library/Application Support/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "local-apple": {
      "command": "node",
      "args": ["/absolute/path/to/local-apple-mcp/server.js"]
    }
  }
}
```

Use the **absolute** path to `server.js`. Restart Claude Desktop, and the tools appear.

### Claude Code

```bash
claude mcp add local-apple -- node /absolute/path/to/local-apple-mcp/server.js
```

## Troubleshooting

- **Client cannot start the server / `node` not found:** use an absolute Node path (`command -v node` in Terminal) and the absolute path to `server.js` in your client configuration. A desktop app's PATH may differ from Terminal's. Restart the client after changing its configuration.
- **Helper missing or cannot be run:** run `./build.sh` on the Mac and check for errors. Install the Xcode Command Line Tools with `xcode-select --install` if `swiftc` is missing. Run `npm run doctor` for local setup checks.
- **Mail account not found:** confirm the account name exactly matches Mail → Settings → Accounts, and that it appears in `config.json`. Check the Automation setting for the app macOS identifies. An empty account list means there is nothing to query.
- **Calendar or Photos access denied:** invoke the tool from the intended client, check the entry macOS identifies under Privacy & Security, and reopen the client after changing access. A Terminal grant may not apply to a desktop app. If Photos does not list the client, run a Photos tool to request access; macOS may not provide a manual add button. If no prompt or entry appears, check the client and system logs for the responsible process rather than granting unrelated permissions.
- **Photo is only in iCloud:** downloads are off by default. Passing `allow_icloud_download: true` to `view_photos` permits PhotoKit to download an unavailable asset, which can use the network. A cached local rendition may still be available with downloads disabled. The behavior with a confirmed uncached iCloud-only asset remains unverified.
- **No events or photos appear:** check that the right account/library is signed in and available on this Mac, that excluded calendars or search filters are not hiding the result, and that the relevant permission was granted. See [TESTING.md](TESTING.md) for an opt-in native integration checklist.

## Security model

Data flows from Apple apps to this local server, then to your MCP client, which may send it to a model provider. `view_photos` uses temporary files, and Apple services may sync or download data as described below.

- **Transport is stdio.** The server exchanges data with the client that launched it. The client may transmit returned mail, events, photo metadata, images, or notes to a model provider; local execution does not prevent that. PhotoKit may download iCloud-only photos if explicitly enabled, and Apple apps can sync through their configured accounts.
- **Read-only, except one create-only write.** Mail, Calendar and Photos tools contain no commands to modify their libraries. One native Mac test found that an unread message remained unread after a body chunk was retrieved; behavior may differ across accounts or macOS versions. `create_note` can only *add* a new note.
- **Runs as you.** It has exactly the access your macOS user + the granted TCC permissions allow — nothing more.
- **Configuration** can contain personal data and is gitignored. It is not encrypted. Photo exports are temporary local files; `create_note` writes to Notes and may sync through the account used by Notes.
- **Untrusted content:** email and event text can contain instructions intended to manipulate an assistant. Review tool use and approvals in your client, and limit access to other tools where appropriate.

## Limitations

- **macOS only.** It depends on Apple frameworks and AppleScript.
- **Mail reading uses AppleScript**, which requires the Mail app and can be slow on very large inboxes (tune `days_back`). Account names must match exactly.
- **Bounded scans.** Mail scans up to 1,000 inbox entries per account per call (100 by default) and provides a cursor for the next slice. Photo search examines at most 20,000 candidates per request. Live data can shift between pages. See [TOOL_REFERENCE.md](TOOL_REFERENCE.md).
- **Photo scene/keyword search is filename-only.** PhotoKit doesn't expose Apple's on-device scene labels via a public query, so `keyword` matches filenames. For real subject matching, let the model *look* at a shortlist via `view_photos`.
- **`create_note` can't dedupe.** Because it can't read existing notes, every call makes a new note — it never detects duplicates.
- **First-run permission prompts** can be finicky; see the permissions section.

## Testing

Run `npm test` and `npm run check` for automated checks. See [TESTING.md](TESTING.md) for the macOS integration checklist and what the automated tests do and do not verify.

## Project layout

```
local-apple-mcp/
├── server.js               # the MCP server (Node, no dependencies)
├── mail-body.js            # on-demand inbox message text retrieval
├── daily-briefing.js       # explicitly selected Calendar/Mail briefing data
├── DAILY_BRIEFING.md       # example briefing workflow
├── doctor.js               # non-interactive setup checks
├── TOOL_REFERENCE.md       # tool arguments and limits
├── TESTING.md              # automated and opt-in macOS checks
├── config.example.json     # copy to config.json and fill in
├── calendar_helper.swift   # EventKit helper (build with ./build.sh)
├── photos_helper.swift     # PhotoKit helper (build with ./build.sh)
├── build.sh                # compiles both Swift helpers
├── package.json
├── .gitignore
├── LICENSE                 # MIT
└── README.md
```

## More from Armyrunner Studios

Built by [Armyrunner Studios](https://armyrunner-studios.com). Stop by to see the other apps I've shipped.

## License

MIT — see [LICENSE](LICENSE).
