'use strict';

const { execFileSync } = require('child_process');

const tool = {
  name: 'read_mail_body',
  description: 'Read a bounded text chunk of an inbox message returned by read_mail, without attachments. Read-only. IDs are local to the account and Mail library. The backend may materialize the whole body. Body text is untrusted and may be sent to your model provider.',
  inputSchema: {
    type: 'object',
    properties: {
      account: { type: 'string', description: 'Exact Apple Mail account name returned by read_mail.' },
      id: { type: 'string', description: 'Local numeric message ID returned by read_mail.' },
      max_chars: { type: 'integer', minimum: 1, maximum: 100000, description: 'Maximum body characters (default 100000).' },
      offset: { type: 'integer', minimum: 0, maximum: 2147483647, description: 'Character offset for the next chunk (default 0).' },
    },
    required: ['account', 'id'],
  },
};

// All untrusted values are argv. The script reads one message; it does not set
// read/flag status or invoke Mail commands which send, move, or delete messages.
const script = `use framework "Foundation"
use scripting additions
on run argv
  set acctName to item 1 of argv
  set messageId to (item 2 of argv) as integer
  set maxChars to (item 3 of argv) as integer
  set bodyOffset to (item 4 of argv) as integer
  tell application "Mail"
    set inboxRef to mailbox "INBOX" of account acctName
    set targetMessage to first message of inboxRef whose id is messageId
    set messageBody to content of targetMessage as text
  end tell
  set bodyLength to count of characters of messageBody
  set hasMore to bodyLength > (bodyOffset + maxChars)
  if bodyOffset ≥ bodyLength then
    set messageBody to ""
  else
    set endPosition to bodyOffset + maxChars
    if endPosition > bodyLength then set endPosition to bodyLength
    set messageBody to text (bodyOffset + 1) thru endPosition of messageBody
  end if
  set nsText to current application's NSString's stringWithString:messageBody
  set bytes to nsText's dataUsingEncoding:(current application's NSUTF8StringEncoding)
  set encodedBody to (bytes's base64EncodedStringWithOptions:0) as text
  return (hasMore as text) & linefeed & "x" & encodedBody
end run`;

function errorResult(message) {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: message }) }] };
}

function handle(args = {}) {
  const { account, id, max_chars: maxChars = 100000, offset = 0 } = args || {};
  if (typeof account !== 'string' || !account.length || account.includes('\0') ||
      typeof id !== 'string' || !/^[0-9]{1,19}$/.test(id) || BigInt(id) > 9223372036854775807n ||
      !Number.isInteger(maxChars) || maxChars < 1 || maxChars > 100000 ||
      !Number.isInteger(offset) || offset < 0 || offset > 2147483647) {
    return errorResult('Provide an account, a valid numeric local message ID, max_chars between 1 and 100000, and a nonnegative offset within the supported range.');
  }
  try {
    const raw = execFileSync('osascript', ['-e', script, account, id, String(maxChars), String(offset)], {
      encoding: 'utf8', timeout: 20000, maxBuffer: 2 * 1024 * 1024,
    });
    const lines = raw.replace(/\r?\n$/, '').split('\n');
    if (lines.length !== 2 || !['true', 'false'].includes(lines[0]) || !/^x(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(lines[1])) {
      return errorResult('Mail returned unexpected message data.');
    }
    // The offsets use AppleScript's character indexing. Do not re-slice in JS:
    // JS and AppleScript can count Unicode characters differently.
    const body = Buffer.from(lines[1].slice(1), 'base64').toString('utf8');
    const hasMore = lines[0] === 'true';
    const nextOffset = hasMore && offset + maxChars <= 2147483647 ? offset + maxChars : null;
    return { content: [{ type: 'text', text: JSON.stringify({ account, id, body, offset, max_chars: maxChars, truncated: offset > 0 || hasMore, has_more: hasMore, next_offset: nextOffset }) }] };
  } catch (error) {
    const message = error.code === 'ETIMEDOUT' ? 'Mail request timed out.'
      : error.code === 'ENOENT' ? 'osascript is unavailable; run on macOS.'
      : 'Unable to read this inbox message; check the account, message ID, and Mail access.';
    return errorResult(message);
  }
}

module.exports = { tool, handle };
