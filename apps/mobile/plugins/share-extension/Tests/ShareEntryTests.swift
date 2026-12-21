import UniformTypeIdentifiers
import XCTest

@testable import NoliShareExtension

/// What the share extension makes of each item another app shares (`entry`), over item providers
/// registered the way sharing apps register them.
final class ShareEntryTests: XCTestCase {
  private var root: URL!
  private var share: URL!
  private let manager = FileManager.default

  override func setUpWithError() throws {
    root = manager.temporaryDirectory.appendingPathComponent("share-entry-\(UUID().uuidString)")
    share = root.appendingPathComponent("share", isDirectory: true)
    try manager.createDirectory(at: share, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    ShareIntoViewController.appGroupContainer = nil
    try? manager.removeItem(at: root)
  }

  // MARK: - Providers

  /// A file in another app's Documents folder.
  private func document(_ name: String, bytes: Int) throws -> URL {
    let url = root.appendingPathComponent("Documents", isDirectory: true).appendingPathComponent(name)
    try manager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data((0..<bytes).map { UInt8($0 % 251) }).write(to: url)
    return url
  }

  /// Offers the file's URL (`public.file-url`), as Files and document apps do.
  private func registerFileURL(_ url: URL, on provider: NSItemProvider) {
    provider.registerItem(forTypeIdentifier: UTType.fileURL.identifier) { completion, _, _ in
      completion?(url as NSURL, nil)
    }
  }

  /// Offers the file itself under its real type.
  private func registerFile(_ url: URL, as type: UTType, on provider: NSItemProvider) {
    provider.registerFileRepresentation(forTypeIdentifier: type.identifier, fileOptions: [], visibility: .all) {
      completion in
      completion(url, false, nil)
      return nil
    }
  }

  private func entry(_ provider: NSItemProvider, index: Int = 0) async -> [String: Any] {
    let item = await ShareIntoViewController.entry(provider, index: index, into: share)
    return item ?? [:]
  }

  private func copied(_ item: [String: Any]) throws -> Data {
    let file = try XCTUnwrap(item["file"] as? String)
    return try Data(contentsOf: share.appendingPathComponent(file))
  }

  // MARK: - Tests

  func testAFileInsideTheAppGroupIsRefusedNotCopied() async throws {
    // The queue of earlier shares, as a sharing app could name it.
    let group = root.appendingPathComponent("Group", isDirectory: true)
    ShareIntoViewController.appGroupContainer = group
    let earlier = group.appendingPathComponent("Shares-v2/earlier/0.pdf")
    try manager.createDirectory(at: earlier.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(repeating: 7, count: 64).write(to: earlier)
    // The same file named through a link outside the container is refused too.
    let link = root.appendingPathComponent("link.pdf")
    try manager.createSymbolicLink(at: link, withDestinationURL: earlier)

    // Only a file URL makes the extension read the path itself. A file representation is read by
    // the sharing app's own process, which can't open Noli's App Group.
    for url in [earlier, link] {
      let provider = NSItemProvider()
      registerFileURL(url, on: provider)

      let item = await entry(provider)

      XCTAssertEqual(item["kind"] as? String, "unreadable", "\(url.lastPathComponent)")
      XCTAssertEqual(item["reason"] as? String, "not_allowed")
      XCTAssertEqual(try manager.contentsOfDirectory(atPath: share.path), [])
    }
  }

  func testAFileReachedThroughALinkedFolderOrDotDotIsRefused() async throws {
    let group = root.appendingPathComponent("Group", isDirectory: true)
    ShareIntoViewController.appGroupContainer = group
    let earlier = group.appendingPathComponent("Shares-v2/earlier/0.pdf")
    try manager.createDirectory(at: earlier.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(repeating: 7, count: 64).write(to: earlier)
    // A folder outside that links into the container, and a `..` taken after that link.
    let linked = root.appendingPathComponent("linked", isDirectory: true)
    try manager.createSymbolicLink(at: linked, withDestinationURL: group.appendingPathComponent("Shares-v2/earlier"))
    let viaFolder = linked.appendingPathComponent("0.pdf")
    let viaDotDot = URL(fileURLWithPath: linked.path + "/../earlier/0.pdf")

    for url in [viaFolder, viaDotDot] {
      let provider = NSItemProvider()
      registerFileURL(url, on: provider)

      let item = await entry(provider)

      XCTAssertEqual(item["reason"] as? String, "not_allowed", url.path)
      XCTAssertEqual(try manager.contentsOfDirectory(atPath: share.path), [])
    }
  }

  func testALinkToAFileIsCopiedAsTheFileNotAsALink() async throws {
    let url = try document("real.txt", bytes: 40)
    let link = root.appendingPathComponent("link.txt")
    try manager.createSymbolicLink(at: link, withDestinationURL: url)
    let provider = NSItemProvider()
    registerFileURL(link, on: provider)

    let item = await entry(provider)

    let file = try XCTUnwrap(item["file"] as? String)
    let copiedURL = share.appendingPathComponent(file)
    XCTAssertNil(try? manager.destinationOfSymbolicLink(atPath: copiedURL.path))
    XCTAssertEqual(try Data(contentsOf: copiedURL), try Data(contentsOf: url))
  }

  func testAFileURLOfferedOnlyAsAURLIsNotText() async throws {
    let url = try document("notes.txt", bytes: 10)
    let provider = NSItemProvider()
    provider.registerItem(forTypeIdentifier: UTType.url.identifier) { completion, _, _ in
      completion?(url as NSURL, nil)
    }

    let item = await entry(provider)

    XCTAssertNotEqual(item["kind"] as? String, "text", "\(item)")
    // Nor handed over as a string.
    let asString = NSItemProvider(item: url.absoluteString as NSString, typeIdentifier: UTType.url.identifier)
    let fromString = await entry(asString)
    XCTAssertNotEqual(fromString["kind"] as? String, "text", "\(fromString)")
  }

  func testAFileBesideTheAppGroupIsStillCopied() async throws {
    ShareIntoViewController.appGroupContainer = root.appendingPathComponent("Group", isDirectory: true)
    // A sibling whose name starts like the container's.
    let url = root.appendingPathComponent("Group-other/notes.pdf")
    try manager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(repeating: 1, count: 32).write(to: url)
    let provider = NSItemProvider()
    registerFileURL(url, on: provider)

    let item = await entry(provider)

    XCTAssertEqual(item["kind"] as? String, "file")
    XCTAssertEqual(try copied(item), try Data(contentsOf: url))
  }

  func testAFileOfferedOnlyAsAFileURLIsCopiedWithItsNameSizeAndType() async throws {
    let url = try document("notes.sqlite", bytes: 4096)
    let provider = NSItemProvider()
    registerFileURL(url, on: provider)
    provider.suggestedName = "notes"

    let item = await entry(provider, index: 3)

    XCTAssertEqual(item["kind"] as? String, "file")
    XCTAssertEqual(item["file"] as? String, "3.sqlite")
    XCTAssertEqual(item["name"] as? String, "notes.sqlite")
    XCTAssertEqual(item["bytes"] as? Int, 4096)
    XCTAssertEqual(item["mimeType"] as? String, UTType(filenameExtension: "sqlite")?.preferredMIMEType)
    XCTAssertEqual(try copied(item), try Data(contentsOf: url))
  }

  func testAFileURLRegisteredBeforeTheRealTypeCopiesTheFileNotTheURL() async throws {
    let url = try document("report.pdf", bytes: 2048)
    let provider = NSItemProvider()
    registerFileURL(url, on: provider)
    registerFile(url, as: .pdf, on: provider)
    XCTAssertEqual(provider.registeredTypeIdentifiers.first, UTType.fileURL.identifier)

    let item = await entry(provider)

    XCTAssertEqual(item["kind"] as? String, "file")
    XCTAssertEqual(item["name"] as? String, "report.pdf")
    XCTAssertEqual(item["bytes"] as? Int, 2048)
    XCTAssertEqual(item["mimeType"] as? String, "application/pdf")
    XCTAssertEqual(try copied(item), try Data(contentsOf: url))
  }

  func testAnImageIsCopiedWithTheExtensionItsNameLacks() async throws {
    let url = try document("IMG_0001.png", bytes: 512)
    let provider = NSItemProvider()
    registerFile(url, as: .png, on: provider)
    provider.suggestedName = "IMG_0001"

    let item = await entry(provider, index: 1)

    XCTAssertEqual(item["kind"] as? String, "file")
    XCTAssertEqual(item["file"] as? String, "1.png")
    XCTAssertEqual(item["name"] as? String, "IMG_0001.png")
    XCTAssertEqual(item["bytes"] as? Int, 512)
    XCTAssertEqual(item["mimeType"] as? String, "image/png")
    XCTAssertEqual(try copied(item), try Data(contentsOf: url))
  }

  /// Made from the object (ShareLink, `NSItemProvider(object:)`), whose `loadItem` hands over data,
  /// registered as an item, whose `loadItem` hands over the object, and as a string.
  func testAWebURLIsKeptAsALink() async throws {
    let link = try XCTUnwrap(URL(string: "https://example.com/post?id=7"))
    let registered = NSItemProvider()
    registered.registerItem(forTypeIdentifier: UTType.url.identifier) { completion, _, _ in
      completion?(link as NSURL, nil)
    }
    let asString = NSItemProvider(item: link.absoluteString as NSString, typeIdentifier: UTType.url.identifier)

    // A string registered as an item comes back as the string, so it takes the string branch.
    let loaded = await withCheckedContinuation { continuation in
      asString.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
        continuation.resume(returning: item is String)
      }
    }
    XCTAssertTrue(loaded)

    for provider in [NSItemProvider(object: link as NSURL), registered, asString] {
      let item = await entry(provider)

      XCTAssertEqual(item["kind"] as? String, "url", "\(provider.registeredTypeIdentifiers)")
      XCTAssertEqual(item["url"] as? String, "https://example.com/post?id=7")
    }
    XCTAssertEqual(try manager.contentsOfDirectory(atPath: share.path), [])
  }

  func testTextIsSharedAsText() async throws {
    let text = "Ship the fix tonight 🚀"
    let registered = NSItemProvider(item: text as NSString, typeIdentifier: UTType.plainText.identifier)

    // A source file offered first, then its text: the text is read, not the file's type.
    let source = NSItemProvider()
    source.registerItem(forTypeIdentifier: UTType.swiftSource.identifier) { completion, _, _ in
      completion?(URL(fileURLWithPath: "/nonexistent/Main.swift") as NSURL, nil)
    }
    source.registerItem(forTypeIdentifier: UTType.utf8PlainText.identifier) { completion, _, _ in
      completion?(text as NSString, nil)
    }

    for provider in [NSItemProvider(object: text as NSString), registered, source] {
      let item = await entry(provider)

      XCTAssertEqual(item["kind"] as? String, "text", "\(provider.registeredTypeIdentifiers)")
      XCTAssertEqual(item["text"] as? String, text)
    }
    XCTAssertEqual(try manager.contentsOfDirectory(atPath: share.path), [])
  }

  func testAFileURLMadeFromTheObjectIsCopied() async throws {
    let url = try document("export.csv", bytes: 300)
    let provider = NSItemProvider(object: url as NSURL)
    // Only URL types, so the file comes through the file URL, which `loadItem` hands over as data.
    // The exact list is iOS's current behaviour for NSURL; the test pins it so a change shows.
    XCTAssertEqual(provider.registeredTypeIdentifiers, [UTType.fileURL.identifier, UTType.url.identifier])

    let item = await entry(provider)

    XCTAssertEqual(item["kind"] as? String, "file", "\(provider.registeredTypeIdentifiers)")
    XCTAssertEqual(item["name"] as? String, "export.csv")
    XCTAssertEqual(item["bytes"] as? Int, 300)
    XCTAssertEqual(try copied(item), try Data(contentsOf: url))
  }

  func testALinkStringThatIsNoURLIsKeptAsText() async throws {
    let provider = NSItemProvider(item: "  see the notes on page 3  " as NSString, typeIdentifier: UTType.url.identifier)

    let item = await entry(provider)

    XCTAssertEqual(item["kind"] as? String, "text")
    XCTAssertEqual(item["text"] as? String, "see the notes on page 3")
  }

  func testALinkStringWithSpacesInsideIsText() async throws {
    // From iOS 17 this parses as a URL with the scheme "note".
    let provider = NSItemProvider(item: "Note: buy milk" as NSString, typeIdentifier: UTType.url.identifier)

    let item = await entry(provider)

    XCTAssertEqual(item["kind"] as? String, "text")
    XCTAssertEqual(item["text"] as? String, "Note: buy milk")
  }

  func testAURLObjectWithNoSchemeIsText() async throws {
    let relative = try XCTUnwrap(URL(string: "docs/readme"))
    let provider = NSItemProvider()
    provider.registerItem(forTypeIdentifier: UTType.url.identifier) { completion, _, _ in
      completion?(relative as NSURL, nil)
    }

    let item = await entry(provider)

    XCTAssertEqual(item["kind"] as? String, "text")
    XCTAssertEqual(item["text"] as? String, "docs/readme")
  }

  func testAnOversizedLinkIsListedTooLong() async throws {
    let link = "https://example.com/" + String(repeating: "a", count: 1024 * 1024)
    let provider = NSItemProvider(item: link as NSString, typeIdentifier: UTType.url.identifier)

    let item = await entry(provider)

    XCTAssertEqual(item["kind"] as? String, "unreadable")
    XCTAssertEqual(item["reason"] as? String, "too_long")
  }

  func testTextOfferedOnlyAsExternalUTF16IsRead() async throws {
    let text = "Only in UTF-16"
    let provider = NSItemProvider()
    provider.registerDataRepresentation(forTypeIdentifier: UTType.utf16ExternalPlainText.identifier, visibility: .all) {
      completion in
      completion(text.data(using: .utf16), nil)
      return nil
    }

    let item = await entry(provider)

    XCTAssertEqual(item["kind"] as? String, "text", "\(provider.registeredTypeIdentifiers)")
    XCTAssertEqual(item["text"] as? String, text)
  }

  func testALinkStringWithSurroundingSpaceIsALink() async throws {
    let provider = NSItemProvider(item: " https://example.com/a \n" as NSString, typeIdentifier: UTType.url.identifier)

    let item = await entry(provider)

    XCTAssertEqual(item["kind"] as? String, "url")
    XCTAssertEqual(item["url"] as? String, "https://example.com/a")
  }

  func testAnEmptyFirstTextIsPassedForTheNext() async throws {
    let provider = NSItemProvider()
    provider.registerItem(forTypeIdentifier: UTType.utf8PlainText.identifier) { completion, _, _ in
      completion?("" as NSString, nil)
    }
    provider.registerItem(forTypeIdentifier: UTType.plainText.identifier) { completion, _, _ in
      completion?("the second" as NSString, nil)
    }

    let item = await entry(provider)

    XCTAssertEqual(item["kind"] as? String, "text")
    XCTAssertEqual(item["text"] as? String, "the second")
  }

  func testASourceFileOfferedAsItsTypeIsCopiedAsAFile() async throws {
    let url = try document("Main.swift", bytes: 120)
    let provider = NSItemProvider()
    registerFile(url, as: .swiftSource, on: provider)

    let item = await entry(provider)

    XCTAssertEqual(item["kind"] as? String, "file", "\(provider.registeredTypeIdentifiers)")
    XCTAssertEqual(try copied(item), try Data(contentsOf: url))
  }

  /// A selection from Notes, Mail or a web page: rich forms with the plain text beside them.
  func testARichTextSelectionIsSharedAsText() async throws {
    let provider = NSItemProvider()
    for (type, value) in [
      (UTType.rtf, "{\\rtf1 Hello}"), (UTType.html, "<b>Hello</b>"), (UTType.utf8PlainText, "Hello"),
    ] {
      provider.registerItem(forTypeIdentifier: type.identifier) { completion, _, _ in
        completion?(value as NSString, nil)
      }
    }

    let item = await entry(provider)

    XCTAssertEqual(item["kind"] as? String, "text", "\(provider.registeredTypeIdentifiers)")
    XCTAssertEqual(item["text"] as? String, "Hello")
    XCTAssertEqual(try manager.contentsOfDirectory(atPath: share.path), [])
  }
}
