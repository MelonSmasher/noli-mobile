import UIKit
import UniformTypeIdentifiers

/// Noli's share extension: copies what another app shares
/// (text, web links, images, files) into the App Group container, then opens
/// Noli at `<scheme>://share`, where the user reviews it and picks the
/// machine, project or thread it goes to. The extension never connects to the
/// network, never starts a mesh node and never sends anything: web links are
/// kept as text and not fetched.
///
/// Layout: `Shares-v2/.partial-<id>/` while writing, renamed to `Shares-v2/<id>/`
/// once its `manifest.json` is complete, so the app only ever reads whole
/// shares. `Shares-v2/` is Noli 0.2's queue: the first launch's wipe of what
/// 0.1.x left (`Shares/` among it) spares it, so a share made before that
/// launch survives. Files are written with Complete Until First User Authentication
/// protection. Replaces expo-sharing's template (plugins/withNoliShareExtension.cjs).
final class ShareIntoViewController: UIViewController {
  /// Larger files are listed as not copied; Noli's own limits are far smaller.
  private static let maxFileBytes = 32 * 1024 * 1024
  private static let maxItems = 16
  /// Text one item may carry, in UTF-16 code units; a longer item is listed as unreadable.
  private static let maxTextUnits = 1024 * 1024
  private static let protection = FileProtectionType.completeUntilFirstUserAuthentication
  /// The App Group container, which holds the queue of earlier shares. A sharing app names the
  /// file URL it offers and the extension reads it, so one naming a file in there is refused rather
  /// than copied into a new share. Internal so its tests can point it at a folder of their own.
  static var appGroupContainer: URL? = info("AppGroupId").flatMap {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0)
  }

  private var started = false

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !started else { return }
    started = true
    let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? [])
      .flatMap { $0.attachments ?? [] }
    Task { @MainActor in
      let saved = await Self.save(providers)
      if saved { openNoli() }
      extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }
  }

  // MARK: - Writing a share

  private static func info(_ key: String) -> String? {
    Bundle.main.object(forInfoDictionaryKey: key) as? String
  }

  /// Copies every provider into a new share; false when nothing could be written.
  private static func save(_ providers: [NSItemProvider]) async -> Bool {
    guard let container = appGroupContainer else { return false }
    let shares = container.appendingPathComponent("Shares-v2", isDirectory: true)
    let id = UUID().uuidString.lowercased()
    let partial = shares.appendingPathComponent(".partial-\(id)", isDirectory: true)
    do {
      try FileManager.default.createDirectory(
        at: partial, withIntermediateDirectories: true,
        attributes: [.protectionKey: protection])
      // Plaintext waiting for Noli never goes into a backup (the app's inbox isn't backed up either).
      try excludeFromBackup(shares)
      var items: [[String: Any]] = []
      for (index, provider) in providers.prefix(maxItems).enumerated() {
        if let item = await entry(provider, index: index, into: partial) { items.append(item) }
      }
      if providers.count > maxItems {
        // Listed, so Noli says how many were left out rather than losing them silently.
        items.append([
          "kind": "unreadable", "name": "\(providers.count - maxItems) more items", "reason": "too_many",
        ])
      }
      guard !items.isEmpty else {
        try? FileManager.default.removeItem(at: partial)
        return false
      }
      let manifest: [String: Any] = [
        "version": 1,
        "id": id,
        "createdMs": Int64(Date().timeIntervalSince1970 * 1000),
        "items": items
      ]
      let data = try JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys])
      try data.write(
        to: partial.appendingPathComponent("manifest.json"),
        options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      try FileManager.default.moveItem(at: partial, to: shares.appendingPathComponent(id))
      return true
    } catch {
      try? FileManager.default.removeItem(at: partial)
      return false
    }
  }

  private static func excludeFromBackup(_ directory: URL) throws {
    var url = directory
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try url.setResourceValues(values)
  }

  /// One shared item as a manifest entry, its file copied into `directory`. Internal for its tests
  /// (TestHost/project.yml).
  static func entry(_ provider: NSItemProvider, index: Int, into directory: URL) async -> [String: Any]? {
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    let isFile = types.contains { $0.conforms(to: .fileURL) }
    if !isFile, types.contains(where: { $0.conforms(to: .url) }) {
      let item = await loadItem(provider, .url)
      if let url = urlFrom(item, .url), !url.isFileURL {
        let link = url.absoluteString
        return link.utf16.count > maxTextUnits
          ? ["kind": "unreadable", "name": "Shared link", "reason": "too_long"]
          : ["kind": "url", "url": link]
      }
      // A link that isn't one (a string with no scheme or with spaces, a URL object with no scheme)
      // is still what the user shared: as text.
      // Never a file URL: what a file URL names is copied above or not at all, never its path.
      let schemeless = urlObject(item, .url).flatMap { $0.scheme == nil ? $0.relativeString : nil }
      let trimmed = ((item as? String) ?? schemeless)?.trimmingCharacters(in: .whitespacesAndNewlines)
      let text = trimmed.flatMap { URL(string: $0)?.isFileURL == true ? nil : $0 }
      if let text, !text.isEmpty {
        return text.utf16.count > maxTextUnits
          ? ["kind": "unreadable", "name": "Shared text", "reason": "too_long"]
          : ["kind": "text", "text": text]
      }
    }
    // A selection of text (Notes, Mail, a web page) also offers rich text or HTML; with plain text
    // itself on offer and no file behind it, it is shared as text, not as an .rtf or .html
    // attachment. A source file (which conforms to plain text) stays a file.
    let offersPlainText = types.contains { plainTextTypes.contains($0) }
    let richText: [UTType] = [.text, .rtfd, .flatRTFD, .webArchive]
    let fileType = types.first(where: { $0.conforms(to: .image) })
      ?? types.first(where: { type in
        type.conforms(to: .data) && !type.conforms(to: .url)
          && !(offersPlainText && !isFile && richText.contains(where: { type.conforms(to: $0) }))
      })
    if let type = fileType {
      return await copyFile(provider, type: type, index: index, into: directory)
    }
    if isFile, let url = await loadURL(provider, .fileURL), url.isFileURL {
      // Only a file URL on offer: copy the file it names, inside its security scope.
      let scoped = url.startAccessingSecurityScopedResource()
      defer { if scoped { url.stopAccessingSecurityScopedResource() } }
      let type = UTType(filenameExtension: url.pathExtension) ?? .data
      return copy(url, name: provider.suggestedName.map { Self.withExtension($0, of: url) } ?? url.lastPathComponent,
                  type: type, index: index, into: directory)
    }
    if let text = await loadText(provider, types), !text.isEmpty {
      // Longer text is listed as unreadable rather than failing the whole share; the app imports
      // the rest.
      if text.utf16.count > maxTextUnits {
        return ["kind": "unreadable", "name": "Shared text", "reason": "too_long"]
      }
      return ["kind": "text", "text": text]
    }
    // A provider that could not be loaded is listed, so Noli names it rather than losing it.
    return ["kind": "unreadable", "name": provider.suggestedName ?? "Shared item"]
  }

  /// A provider made from an object (`NSItemProvider(object:)`, as SwiftUI's ShareLink does) hands
  /// `loadItem` the object's data rather than the object, so the data is read back as one.
  private static func loadURL(_ provider: NSItemProvider, _ type: UTType) async -> URL? {
    urlFrom(await loadItem(provider, type), type)
  }

  /// A link has a scheme and no spaces: from iOS 17, URL(string:) also takes plain words as a
  /// relative URL, and "Note: buy milk" as one with the scheme "note".
  private static func urlFrom(_ item: NSSecureCoding?, _ type: UTType) -> URL? {
    let url: URL?
    switch item {
    case let text as String:
      let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
      url = trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) == nil ? URL(string: trimmed) : nil
    default: url = urlObject(item, type)
    }
    return url?.scheme == nil ? nil : url
  }

  /// The URL object a provider hands over, itself or as its data.
  private static func urlObject(_ item: NSSecureCoding?, _ type: UTType) -> URL? {
    switch item {
    case let value as URL: return value
    case let data as Data:
      return (try? NSURL.object(withItemProviderData: data, typeIdentifier: type.identifier)) as URL?
    default: return nil
    }
  }

  private static let plainTextTypes: [UTType] = [
    .utf8PlainText, .plainText, .utf16PlainText, .utf16ExternalPlainText,
  ]

  /// Plain text itself first, then the types that conform to it (source code, say), until one reads
  /// as non-empty text.
  private static func loadText(_ provider: NSItemProvider, _ types: [UTType]) async -> String? {
    let candidates = types.filter { plainTextTypes.contains($0) }
      + types.filter { !plainTextTypes.contains($0) && $0.conforms(to: .plainText) }
    for type in candidates {
      switch await loadItem(provider, type) {
      case let text as String where !text.isEmpty: return text
      case let data as Data:
        if let text = (try? NSString.object(withItemProviderData: data, typeIdentifier: type.identifier)) as String?
          ?? String(data: data, encoding: .utf8), !text.isEmpty
        {
          return text
        }
      default: continue
      }
    }
    return nil
  }

  private static func loadItem(_ provider: NSItemProvider, _ type: UTType) async -> NSSecureCoding? {
    await withCheckedContinuation { continuation in
      provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { item, _ in
        continuation.resume(returning: item)
      }
    }
  }

  /// Copies the provider's file inside the load callback (its URL is valid only there).
  private static func copyFile(
    _ provider: NSItemProvider, type: UTType, index: Int, into directory: URL
  ) async -> [String: Any]? {
    await withCheckedContinuation { continuation in
      _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
        guard let url else {
          continuation.resume(returning: ["kind": "unreadable", "name": provider.suggestedName ?? "File"])
          return
        }
        let name = provider.suggestedName.map { Self.withExtension($0, of: url) }
          ?? url.lastPathComponent
        continuation.resume(returning: copy(url, name: name, type: type, index: index, into: directory))
      }
    }
  }

  /// Copies one file into the share's folder; a folder or package (Pages, a folder from Files), a
  /// file in the App Group, or a file over the size limit, is listed as unreadable instead. The file
  /// is opened once and every check is made on what was opened, so a link the sharing app swaps
  /// meanwhile can't change what gets copied, and a link is never copied as a link.
  private static func copy(_ url: URL, name: String, type: UTType, index: Int, into directory: URL) -> [String: Any] {
    let unreadable: [String: Any] = ["kind": "unreadable", "name": name]
    let descriptor = Darwin.open(url.path, O_RDONLY | O_NONBLOCK)
    guard descriptor >= 0 else { return unreadable }
    let source = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
    var status = stat()
    guard fstat(descriptor, &status) == 0 else { return unreadable }
    if status.st_mode & S_IFMT == S_IFDIR {
      return ["kind": "unreadable", "name": name, "reason": "not_a_file"]
    }
    guard status.st_mode & S_IFMT == S_IFREG, let opened = openedPath(descriptor) else { return unreadable }
    if isInAppGroup(opened) {
      return ["kind": "unreadable", "name": name, "reason": "not_allowed"]
    }
    let size = Int(status.st_size)
    guard size <= maxFileBytes else {
      return ["kind": "unreadable", "name": name, "reason": "too_large"]
    }
    let ext = url.pathExtension.isEmpty ? "" : ".\(url.pathExtension.lowercased())"
    let file = "\(index)\(ext)"
    let target = directory.appendingPathComponent(file)
    do {
      guard FileManager.default.createFile(atPath: target.path, contents: nil, attributes: [.protectionKey: protection])
      else { return unreadable }
      let output = try FileHandle(forWritingTo: target)
      defer { try? output.close() }
      // Bounded by the limit while reading: a file the sharing app grows meanwhile stops there.
      var written = 0
      while true {
        let chunk = try autoreleasepool { try source.read(upToCount: 1 << 20) }
        guard let chunk, !chunk.isEmpty else { break }
        written += chunk.count
        guard written <= maxFileBytes else {
          try? FileManager.default.removeItem(at: target)
          return ["kind": "unreadable", "name": name, "reason": "too_large"]
        }
        try output.write(contentsOf: chunk)
      }
      let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? type.preferredMIMEType
      var item: [String: Any] = ["kind": "file", "file": file, "name": name, "bytes": written]
      if let mime { item["mimeType"] = mime }
      return item
    } catch {
      try? FileManager.default.removeItem(at: target)
      return unreadable
    }
  }

  /// The real path of the file `descriptor` has open, links and `..` resolved by the kernel.
  private static func openedPath(_ descriptor: Int32) -> URL? {
    var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
    guard fcntl(descriptor, F_GETPATH, &buffer) != -1 else { return nil }
    return URL(fileURLWithPath: String(cString: buffer))
  }

  /// Whether `url`, its links resolved, is the App Group container or inside it.
  private static func isInAppGroup(_ url: URL) -> Bool {
    guard let container = appGroupContainer?.resolvingSymlinksInPath().standardizedFileURL.path
    else { return false }
    let path = url.resolvingSymlinksInPath().standardizedFileURL.path
    return path == container || path.hasPrefix(container + "/")
  }

  /// `suggestedName` often lacks the extension the file has ("IMG_0001" for a HEIC photo).
  private static func withExtension(_ name: String, of url: URL) -> String {
    let ext = url.pathExtension
    guard !ext.isEmpty, (name as NSString).pathExtension.isEmpty else { return name }
    return "\(name).\(ext)"
  }

  // MARK: - Opening Noli

  /// Extensions can't call UIApplication.shared; the app is reached through the responder chain.
  private func openNoli() {
    guard let scheme = Self.info("MainTargetUrlScheme"),
      let url = URL(string: "\(scheme)://share")
    else { return }
    var responder: UIResponder? = self
    while let current = responder {
      if let application = current as? UIApplication {
        application.open(url, options: [:], completionHandler: nil)
        return
      }
      responder = current.next
    }
  }
}
