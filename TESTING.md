# Testing

## Automated checks

Run these from the repository root with Node.js 18 or newer:

```sh
npm test
npm run check
```

Tests use temporary fixtures and mocked Apple services. They do not need personal accounts, trigger macOS permission prompts, or establish that Apple integrations work. GitHub Actions also builds the Swift helpers on macOS; a hosted build cannot verify access to a personal Mail account or Photos library.

## Opt-in checks on macOS

Use a test Mac account and data you are comfortable exposing to your MCP client and its model provider. Start the client locally on the Mac; a remote environment cannot access its Apple apps. Permissions are associated with the processes macOS identifies, which can differ between Terminal and a desktop client. Run:

```sh
./build.sh
npm test
npm run check
```

Then connect the client to this checkout's `server.js` and exercise the following. Allow the relevant macOS prompts when appropriate. Avoid posting email contents, photos, account names or asset identifiers in public logs.

1. **Mail:** With a known recent test message and an exact Mail account name, call `read_mail` with `max_messages: 1` and `days_back: 30`. Check that the expected account and message are returned, and that the message's read and flagged states have not changed. Also try a nonexistent account and verify it reports an error. The tool can return account errors as text, so inspect the result rather than relying only on the client showing that the call completed.
2. **Calendar:** Call `read_calendar` for today and compare the result with a test calendar, including a recurring event if available. Confirm excluded calendars are omitted. Don't share event details in logs.
3. **Photos:** Call `search_photos` and `view_photos` on a local test image. Confirm an image is returned and no new `local-apple-mcp-*` directory remains in the system temporary directory after the call. If available, repeat with an uncached iCloud-only image: with `allow_icloud_download: false`, confirm it is not downloaded and a helpful error is returned; with `true`, confirm the download and image. Cached thumbnails can succeed without a download and do not verify the iCloud-only case. Abrupt termination may leave temporary files.
4. **Notes (writes data):** Only if you explicitly choose to test the write tool, use a disposable test folder and call `create_note` with a clearly marked test note. Verify its contents in Notes. The server may create the folder, and Notes may sync it to your account. Remove the test data yourself afterward if desired.
5. Where practical, check denied permissions and missing helpers. Note the client and the process named in System Settings; permissions and prompting can vary. Do not reset privacy settings globally just to run this test.

Record the macOS and Node versions, client, pass/fail/untested status and sanitized errors for each relevant check. A successful build or mock test is not a substitute for these checks.
