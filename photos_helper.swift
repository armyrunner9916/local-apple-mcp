// photos_helper.swift
// Compile: swiftc -O photos_helper.swift -o photos_helper
// Read-only access to the macOS Photos library via PhotoKit.
//
// Usage:
//   ./photos_helper --list-albums
//   ./photos_helper --search --album "Maui 2025" --limit 50
//   ./photos_helper --search --favorites --days 90 --limit 50 --offset 50
//   ./photos_helper --search --keyword "beach" --limit 50
//   ./photos_helper --export --ids <id1> <id2> ... --max-dim 640 --out /tmp/reelriff_photos
//
// --search  → JSON object with photo metadata and pagination (NO image bytes).
// --export  → writes downscaled JPEGs for specific ids; prints JSON of file paths.
//             Use ONLY on the final shortlist so vision tokens stay bounded.

import Foundation
import Photos
import AppKit
import CoreLocation

// ── Permission (mirrors calendar_helper's semaphore gate) ────────────────────
//
// READ-ONLY GUARANTEE: this program never writes to the Photos library. It only
// fetches metadata (--list-albums, --search) and exports downscaled JPEG copies
// to a temp folder on disk (--export). No PhotoKit mutating API is ever called
// (no PHAssetChangeRequest, no creation, deletion, or edit of any asset).
//
// So why request .readWrite instead of a read-only level? Apple's PhotoKit only
// offers two access levels: .addOnly ("Add Photos Only") and .readWrite
// ("Full Access"). There is NO read-only tier. To read anything at all, you must
// request Full Access — macOS just has no narrower permission to grant. The
// access level is what Apple exposes; the behavior above is read-only.
func requestAccess() -> Bool {
    let semaphore = DispatchSemaphore(value: 0)
    var granted = false
    if #available(macOS 11.0, *) {
        PHPhotoLibrary.requestAuthorization(for: .readWrite) { status in
            granted = (status == .authorized || status == .limited)
            semaphore.signal()
        }
    } else {
        PHPhotoLibrary.requestAuthorization { status in
            granted = (status == .authorized)
            semaphore.signal()
        }
    }
    semaphore.wait()
    return granted
}

func fail(_ msg: String) -> Never {
    let err = ["error": msg]
    if let data = try? JSONSerialization.data(withJSONObject: err) {
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    }
    exit(1)
}

guard requestAccess() else {
    fail("Photos access denied. Grant Photos (or Full Disk Access) to the process running the MCP server in System Settings → Privacy & Security.")
}

// ── Args ─────────────────────────────────────────────────────────────────────
let args = CommandLine.arguments
func flag(_ name: String) -> Bool { args.contains(name) }
func value(_ name: String) -> String? {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    return args[i + 1]
}
func values(_ name: String) -> [String] {
    guard let i = args.firstIndex(of: name) else { return [] }
    var out: [String] = []
    var j = i + 1
    while j < args.count, !args[j].hasPrefix("--") { out.append(args[j]); j += 1 }
    return out
}

let isoFormatter = ISO8601DateFormatter()
isoFormatter.formatOptions = [.withInternetDateTime]
let humanFormatter = DateFormatter()
humanFormatter.dateFormat = "EEEE, MMMM d, yyyy 'at' h:mm a"
humanFormatter.locale = Locale(identifier: "en_US")

// ── --list-albums ─────────────────────────────────────────────────────────────
if flag("--list-albums") {
    var out: [[String: Any]] = []
    let collections = PHAssetCollection.fetchAssetCollections(
        with: .album, subtype: .any, options: nil)
    collections.enumerateObjects { coll, _, _ in
        let count = PHAsset.fetchAssets(in: coll, options: nil).count
        out.append([
            "id":    coll.localIdentifier,
            "title": coll.localizedTitle ?? "(untitled)",
            "count": count
        ])
    }
    // Also include the smart "Favorites" album for convenience.
    let smart = PHAssetCollection.fetchAssetCollections(
        with: .smartAlbum, subtype: .smartAlbumFavorites, options: nil)
    smart.enumerateObjects { coll, _, _ in
        let count = PHAsset.fetchAssets(in: coll, options: nil).count
        out.append([
            "id":    coll.localIdentifier,
            "title": (coll.localizedTitle ?? "Favorites") + " (smart)",
            "count": count
        ])
    }
    out.sort { ($0["title"] as! String) < ($1["title"] as! String) }
    let data = try! JSONSerialization.data(
        withJSONObject: out, options: [.prettyPrinted, .sortedKeys])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    exit(0)
}

// ── --search ──────────────────────────────────────────────────────────────────
if flag("--search") {
    let limit = max(1, min(Int(value("--limit") ?? "50") ?? 50, 200))
    let offset: Int
    if flag("--offset") {
        guard let rawOffset = value("--offset"), let parsedOffset = Int(rawOffset),
              (0...10000).contains(parsedOffset) else {
            fail("--offset must be an integer from 0 to 10000")
        }
        offset = parsedOffset
    } else {
        offset = 0
    }
    let fetch = PHFetchOptions()
    fetch.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]

    var predicates: [NSPredicate] = []
    // Photos only (skip video).
    predicates.append(NSPredicate(format: "mediaType == %d", PHAssetMediaType.image.rawValue))
    if flag("--favorites") {
        predicates.append(NSPredicate(format: "favorite == YES"))
    }
    if let daysStr = value("--days"), let days = Int(daysStr) {
        let cutoff = Calendar.current.date(byAdding: .day, value: -days, to: Date())!
        predicates.append(NSPredicate(format: "creationDate > %@", cutoff as NSDate))
    }
    fetch.predicate = NSCompoundPredicate(andPredicateWithSubpredicates: predicates)

    // Resolve source: an album, or the whole library.
    var assetsResult: PHFetchResult<PHAsset>
    if let albumName = value("--album") {
        let collOpts = PHFetchOptions()
        collOpts.predicate = NSPredicate(format: "localizedTitle == %@", albumName)
        let colls = PHAssetCollection.fetchAssetCollections(
            with: .album, subtype: .any, options: collOpts)
        guard colls.count > 0, let coll = colls.firstObject else {
            fail("Album not found: \(albumName)")
        }
        assetsResult = PHAsset.fetchAssets(in: coll, options: fetch)
    } else {
        assetsResult = PHAsset.fetchAssets(with: fetch)
    }

    let keywordFilter = value("--keyword")?.lowercased()
    var out: [[String: Any]] = []
    var matched = 0
    var hasMore = false
    var examined = 0
    var scanTruncated = false

    assetsResult.enumerateObjects { asset, _, stop in
        if examined >= 20000 {
            scanTruncated = true
            stop.pointee = true
            return
        }
        examined += 1
        // Pull resource filename (useful context for Claude).
        let resources = PHAssetResource.assetResources(for: asset)
        let filename = resources.first?.originalFilename ?? ""

        // Keyword/caption matching: PHAsset doesn't expose user keywords via a
        // clean public predicate, so we match against filename + album context.
        // If no keyword filter, everything passes.
        if let kw = keywordFilter {
            let hay = filename.lowercased()
            if !hay.contains(kw) { return }
        }

        // Offset applies after all filters, including the filename filter above.
        if matched < offset {
            matched += 1
            return
        }
        if out.count == limit {
            hasMore = true
            stop.pointee = true
            return
        }

        var entry: [String: Any] = [
            "id":            asset.localIdentifier,
            "filename":      filename,
            "favorite":      asset.isFavorite,
            "width":         asset.pixelWidth,
            "height":        asset.pixelHeight,
            "orientation":   asset.pixelWidth >= asset.pixelHeight ? "landscape" : "portrait"
        ]
        if let created = asset.creationDate {
            entry["created_iso"]   = isoFormatter.string(from: created)
            entry["created_human"] = humanFormatter.string(from: created)
        }
        if let loc = asset.location {
            entry["lat"] = loc.coordinate.latitude
            entry["lon"] = loc.coordinate.longitude
        }
        out.append(entry)
    }

    let nextOffset = offset + out.count
    let output: [String: Any] = [
        "items": out,
        "offset": offset,
        "next_offset": hasMore && nextOffset <= 10000 ? nextOffset as Any : NSNull(),
        "has_more": hasMore,
        "scan_truncated": scanTruncated
    ]
    let data = try! JSONSerialization.data(
        withJSONObject: output, options: [.prettyPrinted, .sortedKeys])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    exit(0)
}

// ── --export ──────────────────────────────────────────────────────────────────
if flag("--export") {
    let ids = values("--ids")
    guard !ids.isEmpty else { fail("No --ids provided for export") }
    let maxDim = CGFloat(Int(value("--max-dim") ?? "640") ?? 640)
    let outDir = value("--out") ?? NSTemporaryDirectory() + "reelriff_photos"
    try? FileManager.default.createDirectory(
        atPath: outDir, withIntermediateDirectories: true)

    let fetchResult = PHAsset.fetchAssets(
        withLocalIdentifiers: ids, options: nil)

    let manager = PHImageManager.default()
    let opts = PHImageRequestOptions()
    opts.isSynchronous = true
    opts.deliveryMode = .highQualityFormat
    opts.isNetworkAccessAllowed = flag("--allow-icloud-download")
    opts.resizeMode = .exact

    var out: [[String: Any]] = []
    fetchResult.enumerateObjects { asset, _, _ in
        let target = CGSize(width: maxDim, height: maxDim) // aspect-fit, capped
        var savedPath = ""
        var exportError = "Could not export photo."
        manager.requestImage(
            for: asset, targetSize: target,
            contentMode: .aspectFit, options: opts
        ) { image, info in
            if !opts.isNetworkAccessAllowed, (info?[PHImageResultIsInCloudKey] as? Bool) == true {
                exportError = "Photo is in iCloud. Set allow_icloud_download to true to download it."
            }
            guard let image = image,
                  let tiff = image.tiffRepresentation,
                  let rep = NSBitmapImageRep(data: tiff),
                  let jpeg = rep.representation(
                    using: .jpeg, properties: [.compressionFactor: 0.7])
            else { return }
            let safe = asset.localIdentifier
                .replacingOccurrences(of: "/", with: "_")
                .replacingOccurrences(of: ":", with: "_")
            let p = "\(outDir)/\(safe).jpg"
            do {
                try jpeg.write(to: URL(fileURLWithPath: p), options: .atomic)
                savedPath = p
            } catch {
                savedPath = ""
            }
        }
        out.append([
            "id":   asset.localIdentifier,
            "path": savedPath,
            "ok":   !savedPath.isEmpty,
            "error": savedPath.isEmpty ? exportError : ""
        ])
    }

    let data = try! JSONSerialization.data(
        withJSONObject: out, options: [.prettyPrinted, .sortedKeys])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    exit(0)
}

fail("No mode specified. Use --list-albums, --search, or --export.")
