# Tool reference

Tools are called through your MCP client. Arguments must be a JSON object, numbers listed below are integers, and unrecognized arguments are rejected. Mail, Calendar, and Photos search return JSON encoded as text for compatibility with older MCP clients; applications parsing the former prose output must update. Tool results can contain private information and may be sent by the client to its model provider. Tool execution errors are marked `isError`; invalid calls return JSON-RPC errors. Multi-account Mail can contain both successful results and account errors.

## daily_briefing

Gather metadata from explicitly selected `calendar` and/or `mail` sources, preserving references, errors and pagination. Mail is limited to recent unread or flagged messages without bodies or previews; special dates require an explicit opt-in. See [DAILY_BRIEFING.md](DAILY_BRIEFING.md) for the full argument guide, a sample call, and an illustrative summary.

## read_mail

By default, reads metadata for recent unread or flagged inbox messages. Set `scope` to `all` and `all_dates` to true to include read messages and older mail. Search covers each account's INBOX, not Sent, Archive or other mailboxes. Results are deduplicated by Mail's local message ID within each account and inbox, then sorted newest first within each scan slice; ordering is not global across slices. Dates use Mail's local display format, not ISO 8601. Previews are opt-in for the selected result page; requesting one may cause Mail to load the full message body or contact its provider.

| Argument | Default | Allowed values |
| --- | --- | --- |
| `accounts` | Configured `mail.accounts` | Array of up to 20 nonempty account-name strings. An empty array also uses configured accounts. |
| `max_messages` | 10 | 1–100 per account |
| `days_back` | 30 | 1–3650 |
| `scope` | `unread_flagged` | `unread_flagged` or `all` (includes read messages) |
| `all_dates` | false | Boolean; true removes the date cutoff |
| `sender`, `subject` | No filter | Case-insensitive substring, up to 200 characters each |
| `offset` | 0 | 0–1000; result offset within the current scan slice, per account |
| `scan_cursor` | 0 | Raw inbox position for the next slice, applied per account |
| `scan_limit` | 100 | 1–1000 inbox entries scanned per account and call |
| `include_previews` | false | Boolean; fetch up to 200 characters for each selected result |

Example arguments: `{"accounts":["Example Account"],"max_messages":1,"days_back":7}`. Account names must match Mail, which may use a label rather than an email address.

Each account has `messages`, `error`, `total_matches_in_scan`, `next_offset`, `next_scan_cursor`, and `scan_truncated`. Follow `next_offset` within a slice first; when it is null, follow `next_scan_cursor` with `offset: 0`, keeping the same filters and `scan_limit`. Even an empty slice can have a next cursor. If accounts have different cursors, query them separately. Results reflect a live inbox, not a snapshot: messages arriving, moving, or disappearing can cause duplicates or gaps between calls. Indexed Mail scanning can be slow or time out; reduce `scan_limit` if necessary. A failed scan must be retried and does not indicate completion.

Example arguments for all dates and both read and unread messages: `{"accounts":["Example Account"],"scope":"all","all_dates":true,"scan_limit":100}`.

## read_mail_body

Fetches the text content of one INBOX message identified by `account` and local `id` returned from `read_mail`. This is an explicit read that may send the body to the MCP client and its model provider. Attachments and raw MIME are not returned. Mail may materialize the full message or contact its provider before returning a chunk; the tool limits output, not Mail's memory or network activity. In one native Mac test an unread message remained unread after a chunk was retrieved; behavior may vary by account or system.

| Argument | Default | Allowed values |
| --- | --- | --- |
| `account`, `id` | Required | Exact account name and numeric local message ID from `read_mail` |
| `max_chars` | 100000 | 1–100000 AppleScript characters per chunk |
| `offset` | 0 | 0–2147483647 AppleScript character position |

Use `next_offset` while `has_more` is true to retrieve later chunks; a null next offset with `has_more: true` means the offset ceiling was reached. These are live reads; a moved, deleted or changed message may fail or yield different text between calls. Unicode indexing at chunk boundaries remains unverified on macOS.

## read_calendar

Reads EventKit events from the start of today, expands recurring events, and filters calendar names from `calendar.excludedCalendars`. It includes configured special dates in the next 14 days separately from the event window; it does not read Reminders.

| Argument | Default | Allowed values |
| --- | --- | --- |
| `days_ahead` | 7 | 1–30 days, including today |
| `today_only` | false | Boolean; overrides `days_ahead` when true |

Example arguments: `{"today_only":true}`.

Events include the EventKit identifier, start and end as ISO 8601 timestamps, and all-day and recurrence flags. The window begins at local midnight today and has an exclusive end. Recurring occurrences can share an identifier; use the ID and occurrence start together. Event notes are not returned.

## search_photos

Returns photo metadata, not image bytes. Metadata can include location coordinates. The `keyword` filter matches filenames only; it does not search scenes or tags. There is no GPS filter. Album lookup searches regular albums by exact title; some smart albums shown by `list_albums` may not be searchable by name.

| Argument | Default | Allowed values |
| --- | --- | --- |
| `album` | All photos | Exact regular album title |
| `favorites_only` | false | Boolean |
| `days_back` | No cutoff | 1–36500 |
| `keyword` | No filter | Filename substring, case-insensitive |
| `limit` | 50 | 1–200 |
| `offset` | 0 | 0–10000, applied after filters |
| `list_albums` | false | Boolean; when true, ignores the other filters |

Example arguments: `{"favorites_only":true,"limit":10}`.

Search returns `items`, `offset`, `next_offset`, `has_more`, and `scan_truncated`, ordered by creation date descending. At most 20,000 candidates are examined per call; when `scan_truncated` is true, additional matches may exist even if `has_more` is false, and narrowing the filters may help. The library is live, and results may shift between requests; ordering for equal creation dates is not guaranteed. `has_more: true` with `next_offset: null` indicates the 10,000 offset ceiling. Album listing returns an `albums` array and does not support pagination.

## view_photos

Returns downscaled JPEG images for asset IDs from `search_photos`. The server removes temporary copies after a normal call; abrupt termination can leave copies on disk. Downloads from iCloud are opt-in. Results have an approximately 900 KiB encoded-image budget; skipped IDs can be requested in a later call. The iCloud-only behavior requires validation with an uncached asset.

| Argument | Default | Allowed values |
| --- | --- | --- |
| `ids` | Required | 1–100 nonempty photo ID strings; request 3–4 at a time |
| `max_dim` | 640 | 64–2048 pixels |
| `allow_icloud_download` | false | Boolean |

Example arguments: `{"ids":["PHOTO_ID"],"allow_icloud_download":false}`.

## create_note

Creates a new note and, if necessary, its folder. It cannot edit or delete existing notes. The note may sync via the account used by Notes. Repeated calls create repeated notes.

| Argument | Default | Allowed values |
| --- | --- | --- |
| `title` | Required | Nonempty string |
| `body` | Required | Nonempty string |
| `folder` | `notes.defaultFolder` in config | Folder name string |
| `markdown` | false | Boolean; enables limited Markdown formatting |

Example arguments: `{"title":"Test note","body":"A short note","markdown":false}`.
