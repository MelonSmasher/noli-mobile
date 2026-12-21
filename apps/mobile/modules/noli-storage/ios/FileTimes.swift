import Foundation

/// File and directory times, read from the item's own attributes: a directory isn't walked.
enum FileTimes {
  /// Milliseconds since the epoch, or nil when the item is gone or can't be read.
  static func modificationTime(atPath path: String) -> Double? {
    let attributes = try? FileManager.default.attributesOfItem(atPath: path)
    guard let date = attributes?[.modificationDate] as? Date else { return nil }
    return (date.timeIntervalSince1970 * 1000).rounded(.down)
  }
}
