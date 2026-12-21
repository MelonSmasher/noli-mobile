import ExpoModulesCore
import Foundation
import UIKit

/// The app-private directory the cache database, drafts and attachment files
/// live in: under Application Support, so it is neither in
/// Documents nor visible in Files, and excluded from iCloud and computer
/// backups (`NSURLIsExcludedFromBackupKey`). Excluding the directory excludes
/// everything in it, including SQLite's -wal and -shm files.
public final class NoliStorageModule: Module {
  /// The wipe runs off the JavaScript thread, one call at a time.
  private static let wipeQueue = DispatchQueue(label: "codes.noli.mobile.storage.wipe")

  private var protectedDataObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("NoliStorage")

    /// The device was unlocked: files and Keychain items it protects can be read now. The storage
    /// gate waits on this, not on the app's activation, before it touches anything.
    Events("protectedDataAvailable")

    OnStartObserving {
      self.protectedDataObserver = NotificationCenter.default.addObserver(
        forName: UIApplication.protectedDataDidBecomeAvailableNotification,
        object: nil,
        queue: nil
      ) { [weak self] _ in
        self?.sendEvent("protectedDataAvailable", [:])
      }
    }

    OnStopObserving {
      if let observer = self.protectedDataObserver {
        NotificationCenter.default.removeObserver(observer)
      }
      self.protectedDataObserver = nil
    }

    /// Whether protected data is readable now (false before the first unlock, and while the
    /// device is locked).
    AsyncFunction("isProtectedDataAvailable") { () -> Bool in
      UIApplication.shared.isProtectedDataAvailable
    }.runOnQueue(.main)

    /// The 0.1.x wipe (LegacyWipe.swift): "wiped" when it ran now, "already-done" when an earlier
    /// launch finished it. Throws when the marker cannot be read or a step fails; nothing of 0.2
    /// may open storage then.
    AsyncFunction("runLegacyWipe") { () throws -> String in
      // Every launch reads the marker; only a wipe needs the rest of the layout.
      if try LegacyWipe.isDone(marker: LegacyWipe.Layout.marker()) {
        return LegacyWipe.Outcome.alreadyDone.rawValue
      }
      return try Self.makeLegacyWipe().run().rawValue
    }.runOnQueue(Self.wipeQueue)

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

    /// The one directory for derived and temporary copies (section 9.3 of .noli-port/PORT-PLAN.md):
    /// `Caches/noli-cache`, excluded from backup, with file protection `complete` (new files inherit
    /// it, so they cannot be read while the device is locked). JavaScript purges it on launch and on
    /// going to the background.
    Function("preparePurgedCacheDirectory") { () throws -> String in
      try NoliPurgedCache.directory().absoluteString
    }

    /// Gives a file moved or copied into the purged cache directory its protection `complete`.
    Function("protectPurgedFile") { (uri: String) throws in
      guard let url = URL(string: uri), url.isFileURL else {
        throw InvalidStorageNameException(uri)
      }
      try NoliPurgedCache.protect(url)
    }

    /// Android clears its default WebView profile here; iOS WebViews keep nothing on disk.
    AsyncFunction("clearWebViewData") {}
    AsyncFunction("clearWebViewDataOnBackground") {}

    /// A PNG of an encoded image, scaled to fit `maxPixelSize`, made in memory.
    AsyncFunction("pngThumbnailAsync") { (base64: String, maxPixelSize: Int) throws -> String in
      try ImageThumbnail.png(base64: base64, maxPixelSize: maxPixelSize)
    }

    /// The backstop for files a writer puts where iCloud and computer backups would copy them
    /// (section 9.3 of .noli-port/PORT-PLAN.md): Documents and Application Support are excluded
    /// from backup and take `completeUntilFirstUserAuthentication`, the class the vault and the
    /// Mesh state use, so a write while the phone is locked still succeeds. Run on every launch:
    /// a restore or migration can clear either. Throws when a directory is not out of backups;
    /// returns the file-protection refusals, since that class is already iOS's default.
    Function("protectAppDirectories") { () throws -> [String] in
      // Each directory and each attribute is tried on its own, so one refusal leaves no other undone.
      var backupFailures: [String] = []
      var protectionFailures: [String] = []
      for kind in [FileManager.SearchPathDirectory.documentDirectory, .applicationSupportDirectory] {
        do {
          var directory = try FileManager.default.url(
            for: kind,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
          )
          do {
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try directory.setResourceValues(values)
          } catch {
            backupFailures.append("\(directory.lastPathComponent) backup exclusion: \(error.localizedDescription)")
          }
          do {
            try FileManager.default.setAttributes(
              [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
              ofItemAtPath: directory.path
            )
          } catch {
            protectionFailures.append("\(directory.lastPathComponent) file protection: \(error.localizedDescription)")
          }
        } catch {
          backupFailures.append("\(kind): \(error.localizedDescription)")
        }
      }
      if !backupFailures.isEmpty {
        throw DirectoryProtectionError(failures: backupFailures + protectionFailures)
      }
      return protectionFailures
    }

    /// The file protection class of the file or directory at `uri`, or nil where the volume has
    /// none (the simulator).
    Function("fileProtection") { (uri: String) throws -> String? in
      guard let url = URL(string: uri), url.isFileURL else {
        throw InvalidStorageNameException(uri)
      }
      let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
      return (attributes[.protectionKey] as? FileProtectionType)?.rawValue
    }

    /// The modification time (ms since the epoch) of the file or directory at `uri`, or nil when it
    /// can't be read. Unlike expo-file-system's `Directory.info()`, a directory isn't sized first.
    Function("modificationTime") { (uri: String) throws -> Double? in
      guard let url = URL(string: uri), url.isFileURL else {
        throw InvalidStorageNameException(uri)
      }
      return FileTimes.modificationTime(atPath: url.path)
    }

    /// Whether the file or directory at `uri` is excluded from backup.
    Function("isExcludedFromBackup") { (uri: String) throws -> Bool in
      guard let url = URL(string: uri), url.isFileURL else {
        throw InvalidStorageNameException(uri)
      }
      return try url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup ?? false
    }
  }

  private static func makeLegacyWipe() throws -> LegacyWipe {
    let wipe = LegacyWipe(layout: try .current())
    #if DEBUG
      // Debug builds only: launched with `-noliWipeStopAfter <n>`, the app is killed after n
      // deletions, so a test can check that the next launch finishes the wipe.
      let stopAfter = UserDefaults.standard.integer(forKey: "noliWipeStopAfter")
      if stopAfter > 0 {
        var deletions = 0
        wipe.beforeDelete = { _ in
          deletions += 1
          if deletions > stopAfter { kill(getpid(), SIGKILL) }
        }
      }
    #endif
    return wipe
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

struct DirectoryProtectionError: Error, LocalizedError {
  let failures: [String]
  var errorDescription: String? { failures.joined(separator: "; ") }
}
