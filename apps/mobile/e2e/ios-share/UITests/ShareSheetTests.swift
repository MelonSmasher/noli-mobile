import XCTest

/// Shares each kind of content from the host app through the system share sheet, picks Noli in it,
/// and checks what arrives.
///
/// Each test:
/// 1. Checks Noli's "Start a task" screen and the subtitle that says what the share holds.
/// 2. With `NOLI_SHARE_PROJECT` set, picks that project. The share is then imported into its
///    new-task composer, where the test checks the text and attachments.
/// 3. Clears the composer and backs out to Home, so the run leaves nothing behind.
///
/// Settings come from the runner's environment, set as `TEST_RUNNER_<name>=…` on the xcodebuild
/// line:
/// - `NOLI_APP_BUNDLE_ID`: the Noli build under test. Default `codes.noli.mobile.preview`.
/// - `NOLI_SHARE_TARGET`: its name in the share sheet. Default "Noli Preview".
/// - `NOLI_SHARE_PROJECT`: the project to import into. Nothing is sent from it, and it is left as
///   it was. Without this setting, each test stops after its first check and leaves the share
///   pending. Use that only on a simulator, one test at a time.
/// - `NOLI_SHARE_KEEP=1`: keep the imported attachments, for a look at the app's sealed files
///   after a single test.
final class ShareSheetTests: XCTestCase {
  /// Ties this run's shares together; the host app writes it into every link, text and image.
  private static let token = "uitest-" + UUID().uuidString.prefix(8).lowercased()

  private var settings: [String: String] { ProcessInfo.processInfo.environment }
  private lazy var noli = XCUIApplication(
    bundleIdentifier: settings["NOLI_APP_BUNDLE_ID"] ?? "codes.noli.mobile.preview"
  )
  private var targetName: String { settings["NOLI_SHARE_TARGET"] ?? "Noli Preview" }
  private var project: String? { settings["NOLI_SHARE_PROJECT"].flatMap { $0.isEmpty ? nil : $0 } }
  private var keep: Bool { settings["NOLI_SHARE_KEEP"] == "1" }

  override func setUpWithError() throws {
    continueAfterFailure = false
    // A share arriving while a new-task draft is open goes into that draft: start from Home.
    leaveNoliAtHome()
  }

  override func tearDownWithError() throws {
    // Pass or fail, Noli is left as the test found it: no share of this run pending, no alert up.
    clearPendingShares()
  }

  // MARK: - Cases

  func test01Link() {
    share("link")
    expectStartATask("Choose a project for what you shared")
    importIntoProject(text: "example.com/noli-share-uitest/\(Self.token)", attachments: [])
  }

  func test02PlainText() {
    share("text")
    expectStartATask("Choose a project for what you shared")
    importIntoProject(text: "Noli share harness plain text \(Self.token)", attachments: [])
  }

  /// Notes offers rich text beside plain text; it arrives as text, not as an .rtf file.
  func test03RichText() {
    share("richText")
    expectStartATask("Choose a project for what you shared")
    importIntoProject(text: "Rich text from the share harness \(Self.token)", attachments: [])
  }

  func test04Screenshot() {
    share("screenshot")
    expectStartATask("Choose a project for the image you shared")
    importIntoProject(text: nil, attachments: ["noli-uitest-screenshot"])
  }

  /// The camera's format arrives converted: a JPEG with the same name.
  func test05HeicPhoto() {
    share("heic")
    expectStartATask("Choose a project for the image you shared")
    importIntoProject(text: nil, attachments: ["noli-uitest-photo.jpg"])
  }

  func test06Pdf() {
    share("pdf")
    expectStartATask("Choose a project for the file you shared")
    importIntoProject(text: nil, attachments: ["noli-uitest-document.pdf"])
  }

  /// A folder is left out by the extension, and a share of nothing else is reported, not opened.
  func test07Folder() {
    share("folder")
    let alert = noli.alerts["Could not import shared content"]
    XCTAssertTrue(alert.waitForExistence(timeout: 30), "No alert for a share holding only a folder")
    XCTAssertTrue(
      alert.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "noli-uitest-folder")).firstMatch.exists,
      "The alert does not name the folder"
    )
    attachScreenshot("folder reported")
    alert.buttons["Dismiss"].tap()
  }

  func test08TwoImages() {
    share("twoImages")
    expectStartATask("Choose a project for the 2 images you shared")
    importIntoProject(text: nil, attachments: ["noli-uitest-first", "noli-uitest-second"])
  }

  /// The same link shared twice arrives twice: two shares, not one.
  func test09SameLinkTwice() {
    for _ in 0..<2 {
      share("link")
      expectStartATask("Choose a project for what you shared")
      importIntoProject(text: "example.com/noli-share-uitest/\(Self.token)", attachments: [])
    }
  }

  // MARK: - Steps

  /// Opens the share sheet in the host app for `shareCase`, picks Noli, and waits for it.
  private func share(_ shareCase: String) {
    let host = XCUIApplication()
    host.launchArguments = ["-shareCase", shareCase, "-shareToken", Self.token]
    host.launch()
    pickNoli(in: host)
    XCTAssertTrue(
      noli.wait(for: .runningForeground, timeout: 45),
      "\(targetName) did not come to the foreground after the share"
    )
  }

  /// Taps Noli in the share sheet's row of apps, scrolling the row, or through "More".
  private func pickNoli(in host: XCUIApplication) {
    let isTarget = NSPredicate(format: "label == %@", targetName)
    let cell = host.cells.matching(isTarget).firstMatch
    XCTAssertTrue(host.cells.firstMatch.waitForExistence(timeout: 20), "The share sheet did not open")
    attachScreenshot("share sheet", of: host)
    if cell.waitForExistence(timeout: 5) {
      let row = host.collectionViews.containing(isTarget).firstMatch
      for _ in 0..<8 where !cell.isHittable {
        row.swipeLeft()
      }
      if cell.isHittable {
        cell.tap()
        return
      }
    }
    let more = host.cells["More"]
    XCTAssertTrue(more.waitForExistence(timeout: 5), "\(targetName) is not in the share sheet")
    more.tap()
    let listed = host.staticTexts[targetName].firstMatch
    XCTAssertTrue(listed.waitForExistence(timeout: 10), "\(targetName) is not among the share sheet's apps")
    listed.tap()
  }

  /// The share opened Noli's project picker. Paired with a machine it is "Start a task", with a
  /// subtitle saying what arrived; with no machine (a simulator) it is the plain picker.
  private func expectStartATask(_ subtitle: String) {
    let start = noli.staticTexts["Start a task"]
    let unpairedPicker = noli.staticTexts["Choose project"]
    let opened = waitUntil(timeout: 45) { start.exists || (self.project == nil && unpairedPicker.exists) }
    attachScreenshot("share opened")
    XCTAssertTrue(opened, "No \"Start a task\" screen")
    if start.exists {
      XCTAssertTrue(noli.staticTexts[subtitle].waitForExistence(timeout: 10), "Expected \"\(subtitle)\"")
    }
  }

  /// Picks the project, waits for the share's text and attachments in its composer, then clears them.
  private func importIntoProject(text: String?, attachments: [String]) {
    guard let project else {
      leaveNoliAtHome()
      return
    }
    let row = noli.buttons[project].firstMatch
    XCTAssertTrue(row.waitForExistence(timeout: 20), "No project named \"\(project)\" to import into")
    row.tap()
    for name in attachments {
      XCTAssertTrue(removeButton(name).waitForExistence(timeout: 45), "No attachment \(name) in the composer")
    }
    if let text {
      let composer = composerText()
      XCTAssertTrue(composer.waitForExistence(timeout: 45), "No composer")
      XCTAssertTrue(
        waitUntil { (composer.value as? String)?.contains(text) == true },
        "The composer does not hold \"\(text)\": \(String(describing: composer.value))"
      )
    }
    if attachments.isEmpty {
      XCTAssertFalse(removeButton("noli-uitest").exists, "An attachment arrived where only text was shared")
    }
    attachScreenshot("imported")
    if !keep { clearComposer() }
  }

  /// Removes this run's attachments and text from the composer, then closes Noli.
  private func clearComposer() {
    var removed = 0
    while removeButton("noli-uitest").firstMatch.exists, removed < 12 {
      removeButton("noli-uitest").firstMatch.tap()
      removed += 1
    }
    let composer = composerText()
    if composer.exists, let value = composer.value as? String, value.contains(Self.token) {
      composer.tap()
      composer.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: value.count + 8))
    }
    attachScreenshot("cleared")
    // Give the cleared draft a moment to be saved.
    _ = waitUntil(timeout: 2) { false }
    leaveNoliAtHome()
  }

  /// Backs Noli out of any open screen to Home and sends it to the background, without closing it
  /// (a development build would lose its JavaScript).
  private func leaveNoliAtHome() {
    guard noli.state == .runningForeground || noli.state == .runningBackground else { return }
    noli.activate()
    let back = noli.buttons["BackButton"].firstMatch
    for _ in 0..<6 where back.waitForExistence(timeout: 2) && back.isHittable {
      back.tap()
    }
    XCUIDevice.shared.press(.home)
  }

  /// Imports and clears, or discards, any share of this run still pending; dismisses alerts.
  private func clearPendingShares() {
    guard noli.state == .runningForeground || noli.state == .runningBackground else { return }
    noli.activate()
    for _ in 0..<6 {
      if let alert = noli.alerts.allElementsBoundByIndex.first {
        let ownShare = alert.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "noli-uitest")).firstMatch.exists
        if ownShare, alert.buttons["Discard share"].exists {
          alert.buttons["Discard share"].tap()
        } else if alert.buttons["Dismiss"].exists {
          alert.buttons["Dismiss"].tap()
        } else {
          alert.buttons.firstMatch.tap()
        }
        continue
      }
      if let project, noli.staticTexts["Start a task"].waitForExistence(timeout: 3) {
        let row = noli.buttons[project].firstMatch
        guard row.waitForExistence(timeout: 10) else { break }
        row.tap()
        _ = waitUntil(timeout: 20) { self.removeButton("noli-uitest").exists || self.composerHoldsToken() }
        clearComposer()
        noli.activate()
        continue
      }
      if removeButton("noli-uitest").firstMatch.exists || composerHoldsToken() {
        clearComposer()
        noli.activate()
        continue
      }
      break
    }
    leaveNoliAtHome()
  }

  // MARK: - Helpers

  private func removeButton(_ name: String) -> XCUIElement {
    noli.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Remove \(name)")).firstMatch
  }

  private func composerText() -> XCUIElement {
    noli.textViews.firstMatch
  }

  private func composerHoldsToken() -> Bool {
    let composer = composerText()
    return composer.exists && (composer.value as? String)?.contains(Self.token) == true
  }

  private func waitUntil(timeout: TimeInterval = 20, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      if condition() { return true }
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
    }
    return condition()
  }

  private func attachScreenshot(_ name: String, of app: XCUIApplication? = nil) {
    let attachment = XCTAttachment(screenshot: (app ?? noli).screenshot())
    attachment.name = "\(name) (\(Self.token))"
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}
