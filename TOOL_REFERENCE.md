# Tool reference

Tools are called through your MCP client. Arguments must be a JSON object, numbers listed below are integers, and unrecognized arguments are rejected. Mail, Calendar, and Photos search return JSON encoded as text for compatibility with older MCP clients; applications parsing the former prose output must update. Tool results can contain private information and may be sent by the client to its model provider. Tool execution errors are marked `isError`; invalid calls return JSON-RPC errors. Multi-account Mail can contain both successful results and account errors.

## read_mail

Reads unread or flagged inbox messages, with sender, subject, date and up to 200 characters of content. It does not change messages. Results are deduplicated by Mail's native message ID within each account and inbox, filtered, then sorted newest first within the scan (ID breaks ties). Mail scans up to 1,000 candidates per account before filtering, including duplicates across unread and flagged lists; if `scan_truncated` is true, results may omit matches, need not include the newest matching messages, and the omitted candidates cannot be paged through. The scan can be slow and time out; use a shorter `days_back` window. Dates are returned in Mail's local display format, not ISO 8601.

| Argument | Default | Allowed values |
| --- | --- | --- |
| `accounts` | Configured `mail.accounts` | Array of up to 20 nonempty account-name strings. An empty array also uses configured accounts. |
| `max_messages` | 10 | 1–100 per account |
| `days_back` | 30 | 1–3650 |
| `sender`, `subject` | No filter | Case-insensitive substring, up to 200 characters each |
| `offset` | 0 | 0–1000; applied independently per account |

Example arguments: `{"accounts":["Example Account"],"max_messages":1,"days_back":7}`. Account names must match Mail, which may use a label rather than an email address.

Each account has `messages`, `error`, `total_matches_in_scan`, `offset`, `next_offset`, `truncated`, and `scan_truncated`. Offsets paginate the current live mailbox, not a snapshot; messages changing between calls can shift pages. With `scan_truncated: true`, `next_offset: null` does not mean all matching messages were found.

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
