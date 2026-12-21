import XCTest

@testable import NoliStorage

/// The launch sweep's time for tmp's entries: a file's or a folder's own, without walking a folder.
final class FileTimesTests: XCTestCase {
  private var root: URL!

  override func setUpWithError() throws {
    root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    try? FileManager.default.removeItem(at: root)
  }

  func testReadsAFilesAndAFoldersOwnTime() throws {
    let past = Date(timeIntervalSince1970: 1_700_000_000.250)
    let file = root.appendingPathComponent("x.png")
    try Data([1, 2, 3]).write(to: file)
    let folder = root.appendingPathComponent("app-Inbox", isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try Data(count: 1024).write(to: folder.appendingPathComponent("a.pdf"))
    for url in [file, folder] {
      try FileManager.default.setAttributes([.modificationDate: past], ofItemAtPath: url.path)
      XCTAssertEqual(FileTimes.modificationTime(atPath: url.path), 1_700_000_000_250)
    }
  }

  func testAnItemThatIsGoneHasNoTime() {
    XCTAssertNil(FileTimes.modificationTime(atPath: root.appendingPathComponent("gone").path))
  }
}
