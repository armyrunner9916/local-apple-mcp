// calendar_helper.swift
// Compile: swiftc -O calendar_helper.swift -o calendar_helper
// Usage:
//   ./calendar_helper --today
//   ./calendar_helper --days 7
// Output: JSON array of events, expanded for recurrences.

import EventKit
import Foundation

let store = EKEventStore()

// ── Permission ───────────────────────────────────────────────────────────────
let semaphore = DispatchSemaphore(value: 0)
var granted = false
var permError: Error?

if #available(macOS 14.0, *) {
    store.requestFullAccessToEvents { ok, error in
        granted = ok
        permError = error
        semaphore.signal()
    }
} else {
    store.requestAccess(to: .event) { ok, error in
        granted = ok
        permError = error
        semaphore.signal()
    }
}
semaphore.wait()

if !granted {
    let msg = permError?.localizedDescription ?? "Calendar access denied"
    let err = ["error": msg]
    if let data = try? JSONSerialization.data(withJSONObject: err) {
        FileHandle.standardOutput.write(data)
    }
    exit(1)
}

// ── Args ─────────────────────────────────────────────────────────────────────
var days = 7
var todayOnly = false

let args = CommandLine.arguments
for (i, arg) in args.enumerated() {
    if arg == "--days", i + 1 < args.count, let n = Int(args[i + 1]) {
        days = max(1, min(n, 30))
    } else if arg == "--today" {
        todayOnly = true
    }
}

// ── Date window (start of today → start of today + N days) ───────────────────
let cal = Calendar.current
let now = Date()
let startOfToday = cal.startOfDay(for: now)
let span = todayOnly ? 1 : days
guard let endDate = cal.date(byAdding: .day, value: span, to: startOfToday) else {
    print("{\"error\":\"Failed to compute end date\"}")
    exit(1)
}

// ── Query (EventKit expands recurrences automatically) ───────────────────────
let calendars = store.calendars(for: .event)
let predicate = store.predicateForEvents(
    withStart: startOfToday,
    end: endDate,
    calendars: calendars
)
let events = store.events(matching: predicate)

// ── Serialize ────────────────────────────────────────────────────────────────
let isoFormatter = ISO8601DateFormatter()
isoFormatter.formatOptions = [.withInternetDateTime]

let humanFormatter = DateFormatter()
humanFormatter.dateFormat = "EEEE, MMMM d, yyyy 'at' h:mm:ss a"
humanFormatter.locale = Locale(identifier: "en_US")

var output: [[String: Any]] = []
for event in events {
    output.append([
        "id":          event.eventIdentifier ?? "",
        "calendar":     event.calendar?.title ?? "",
        "title":        event.title ?? "(untitled)",
        "start_iso":    isoFormatter.string(from: event.startDate),
        "end_iso":      isoFormatter.string(from: event.endDate),
        "start_human":  humanFormatter.string(from: event.startDate),
        "end_human":    humanFormatter.string(from: event.endDate),
        "all_day":      event.isAllDay,
        "location":     event.location ?? "",
        "is_recurring": event.hasRecurrenceRules
    ])
}

if let data = try? JSONSerialization.data(
    withJSONObject: output,
    options: [.prettyPrinted, .sortedKeys]
) {
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
} else {
    print("[]")
}
