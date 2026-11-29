import ExpoModulesCore
import Foundation

/// The app-private directory the cache database, drafts and attachment files
/// live in: under Application Support, so it is neither in
/// Documents nor visible in Files, and excluded from iCloud and computer
/// backups (`NSURLIsExcludedFromBackupKey`). Excluding the directory excludes
/// everything in it, including SQLite's -wal and -shm files.
public final class NoliStorageModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NoliStorage")

    /// Creates `name` under Application Support if needed, marks it excluded
    /// from backup (again on every call: a restore or migration can clear the
    /// flag) and returns its file URL.
    Function("prepareStorageDirectory") { (name: String) throws -> String in
      guard Self.isPlainName(name) else {
        throw InvalidStorageNameException(name)
      }
      let support = try FileManager.default.url(
        for: .applicationSupportDirectory,
        in: .userDomainMask,
        appropriateFor: nil,
        create: true
      )
      var directory = support.appendingPathComponent(name, isDirectory: true)
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try directory.setResourceValues(values)
      return directory.absoluteString
    }

    /// Whether the file or directory at `uri` is excluded from backup.
    Function("isExcludedFromBackup") { (uri: String) throws -> Bool in
      guard let url = URL(string: uri), url.isFileURL else {
        throw InvalidStorageNameException(uri)
      }
      return try url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup ?? false
    }
  }

  private static func isPlainName(_ name: String) -> Bool {
    !name.isEmpty && name.count <= 64
      && name.unicodeScalars.allSatisfy { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "-") }
  }
}

final class InvalidStorageNameException: GenericException<String> {
  override var reason: String {
    "'\(param)' is not a storage directory name or file URL"
  }
}
