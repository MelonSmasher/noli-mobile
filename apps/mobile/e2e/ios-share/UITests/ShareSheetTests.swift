import XCTest

/// Shares each kind of content from the host app through the system share sheet, picks Noli in it,
/// and checks what arrives. It runs on a phone whose Noli holds someone's threads and drafts, so it
/// acts only on content it can prove is this run's (README.md, "On a phone with someone's data"):
///
/// - **Before sharing**, Noli is relaunched and must hold at Home: a pending share, a draft or an
///   alert stops the test before it shares anything.
/// - **Every name and text** this run shares carries its token (`noli-uitest-<token>`).
/// - **The share** goes into a new-task draft in Noli's remembered project, which must be
///   `NOLI_SHARE_PROJECT`; the test never picks a project itself. It checks the draft's project and
///   that the draft holds exactly this test's text and attachments before touching anything, then
///   clears exactly those and checks the draft is empty. Anything else fails the test, untouched.
/// - **Alerts** are answered only when they name this run's token; any other fails the test.
/// - **Teardown** acts only on this test's own share, and fails if it cannot clear it.
///
/// Settings come from the runner's environment (`TEST_RUNNER_<name>`, set by the run scripts):
/// `NOLI_APP_BUNDLE_ID`, `NOLI_SHARE_TARGET`, `NOLI_SHARE_PROJECT`, `NOLI_SHARE_RELAUNCH`,
/// `NOLI_SHARE_KEEP` and `NOLI_SHARE_SCREENSHOTS`, as described in README.md.
final class ShareSheetTests: XCTestCase {
  /// This run's token; the host app writes `noli-uitest-<token>` into every name and text.
  private static let token = "u" + UUID().uuidString.prefix(8).lowercased()
  private static var tag: String { "noli-uitest-\(token)" }
  /// An inline attachment's place in the composer's text.
  private static let attachmentCharacter: Character = "\u{FFFC}"

  private var settings: [String: String] { ProcessInfo.processInfo.environment }
  private lazy var noli = XCUIApplication(
    bundleIdentifier: settings["NOLI_APP_BUNDLE_ID"] ?? "codes.noli.mobile.preview"
  )
  private var targetName: String { settings["NOLI_SHARE_TARGET"] ?? "Noli Preview" }
  private var project: String? { settings["NOLI_SHARE_PROJECT"].flatMap { $0.isEmpty ? nil : $0 } }
  private var relaunch: Bool { settings["NOLI_SHARE_RELAUNCH"] != "0" }
  private var keep: Bool { settings["NOLI_SHARE_KEEP"] == "1" }
  private var screenshots: Bool { settings["NOLI_SHARE_SCREENSHOTS"] == "1" }

  /// What this test shared, until it is cleared.
  private struct Shared {
    /// The composer text it should produce, if any.
    let text: String?
    /// Images, shown in the attachment strip with a "Remove <name>" button.
    let images: [String]
    /// Other files, shown inline in the composer as a chip named after the file.
    let files: [String]
  }

  private var shared: Shared?

  override func setUpWithError() throws {
    continueAfterFailure = false
    shared = nil
    try startFromHome()
  }

  override func tearDownWithError() throws {
    guard shared != nil, project != nil, !keep else { return }
    // This test's share may still be in Noli: clear it if it is provably this test's, else fail.
    noli.activate()
    answerOwnAlerts()
    if shared != nil, arrivedInDraft() == true {
      clearOwnDraft()
    }
    if shared != nil {
      XCTFail("Could not clear this test's share (\(Self.tag)) from Noli; it may still hold it")
    }
    goHome()
  }

  // MARK: - Cases

  func test01Link() {
    share("link", Shared(text: "https://example.com/\(Self.tag)", images: [], files: []))
    checkAndClear()
  }

  func test02PlainText() {
    share("text", Shared(text: "Plain text from \(Self.tag)", images: [], files: []))
    checkAndClear()
  }

  /// Notes offers rich text beside plain text; it arrives as text, not as an .rtf file.
  func test03RichText() {
    share("richText", Shared(text: "Rich text from \(Self.tag)", images: [], files: []))
    checkAndClear()
  }

  func test04Screenshot() {
    share("screenshot", Shared(text: nil, images: ["\(Self.tag)-screenshot.png"], files: []))
    checkAndClear()
  }

  /// The camera's format arrives converted: a JPEG with the same name.
  func test05HeicPhoto() {
    share("heic", Shared(text: nil, images: ["\(Self.tag)-photo.jpg"], files: []))
    checkAndClear()
  }

  func test06Pdf() {
    share("pdf", Shared(text: nil, images: [], files: ["\(Self.tag)-document.pdf"]))
    checkAndClear()
  }

  /// A folder is left out by the extension, and a share of nothing else is reported, not opened.
  func test07Folder() {
    share("folder", Shared(text: nil, images: [], files: []))
    let alert = noli.alerts["Could not import shared content"]
    XCTAssertTrue(alert.waitForExistence(timeout: 45), "No alert for a share holding only a folder")
    XCTAssertTrue(names(alert, "\(Self.tag)-folder"), "The alert does not name this run's folder")
    capture("folder reported")
    alert.buttons["Dismiss"].tap()
    // Nothing was imported: the share went with the alert.
    shared = nil
    goHome()
  }

  func test08TwoImages() {
    share(
      "twoImages",
      Shared(text: nil, images: ["\(Self.tag)-first.png", "\(Self.tag)-second.png"], files: [])
    )
    checkAndClear()
  }

  /// The same link shared twice arrives twice: two shares, not one.
  func test09SameLinkTwice() throws {
    for round in 0..<2 {
      if round > 0 { try startFromHome() }
      share("link", Shared(text: "https://example.com/\(Self.tag)", images: [], files: []))
      checkAndClear()
    }
  }

  // MARK: - Steps

  /// Brings Noli to Home with nothing pending, then sends it to the background. Fails before anything
  /// is shared when that cannot be shown.
  private func startFromHome() throws {
    if relaunch {
      // A pending share, or a parked one that fails again, shows as soon as Noli starts.
      noli.terminate()
      noli.launch()
    } else {
      noli.activate()
    }
    XCTAssertTrue(
      noli.buttons["workspace-tab-threads"].waitForExistence(timeout: 60),
      "Noli did not reach Home; nothing was shared"
    )
    let settled = Date().addingTimeInterval(8)
    while Date() < settled {
      guard atHome() else {
        XCTFail("Noli showed something other than Home (a pending share, a draft or an alert); nothing was shared")
        return
      }
      RunLoop.current.run(until: Date().addingTimeInterval(0.5))
    }
    XCUIDevice.shared.press(.home)
  }

  /// Home, with no screen or alert over it.
  private func atHome() -> Bool {
    noli.buttons["workspace-tab-threads"].exists
      && !noli.buttons["BackButton"].exists
      && noli.alerts.count == 0
      && !noli.staticTexts["Start a task"].exists
      && !noli.staticTexts["Choose project"].exists
      && !projectControl().exists
  }

  /// Opens the share sheet in the host app for `shareCase`, picks Noli, and waits for it.
  private func share(_ shareCase: String, _ expected: Shared) {
    let host = XCUIApplication()
    host.launchArguments = ["-shareCase", shareCase, "-shareToken", Self.token]
    host.launch()
    pickNoli(in: host)
    shared = expected
    XCTAssertTrue(
      noli.wait(for: .runningForeground, timeout: 45),
      "\(targetName) did not come to the foreground after the share"
    )
  }

  /// Taps Noli among the share sheet's apps: in its row, scrolling the row, or through "More".
  private func pickNoli(in host: XCUIApplication) {
    let named = { (label: String) in
      host.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }
    let target = named(targetName)
    let more = named("More")
    XCTAssertTrue(
      waitUntil(timeout: 20) { target.exists || more.exists },
      "The share sheet did not open, or shows neither \(targetName) nor More"
    )
    let rows = host.collectionViews.allElementsBoundByIndex + host.scrollViews.allElementsBoundByIndex
    for row in rows where !target.isHittable {
      for _ in 0..<6 where !target.isHittable {
        row.swipeLeft()
      }
    }
    if target.isHittable {
      target.tap()
      return
    }
    for row in rows where !more.isHittable {
      for _ in 0..<6 where !more.isHittable {
        row.swipeLeft()
      }
    }
    XCTAssertTrue(more.isHittable, "\(targetName) is not in the share sheet, and More cannot be reached")
    more.tap()
    let listed = named(targetName)
    XCTAssertTrue(listed.waitForExistence(timeout: 10), "\(targetName) is not among the share sheet's apps")
    listed.tap()
  }

  /// Where the share opened: true for a new-task draft, false for the project picker, nil for neither.
  private func arrivedInDraft() -> Bool? {
    let picker = noli.staticTexts.matching(
      NSPredicate(format: "label == 'Start a task' OR label == 'Choose project'")
    ).firstMatch
    guard waitUntil(timeout: 45, { self.projectControl().exists || picker.exists }) else { return nil }
    return projectControl().exists
  }

  /// Checks that the share opened a draft in `NOLI_SHARE_PROJECT` holding exactly what this test
  /// shared, then clears it.
  private func checkAndClear() {
    let inDraft = arrivedInDraft()
    capture("share opened")
    guard let project else {
      // A simulator with no machine: the share opened the picker, and stays pending there.
      XCTAssertEqual(inDraft, false, "The share did not open Noli's project picker")
      shared = nil
      goHome()
      return
    }
    XCTAssertEqual(
      inDraft, true,
      "The share did not open a draft: make \"\(project)\" Noli's remembered project (open a New task in it once)"
    )
    clearOwnDraft()
    goHome()
  }

  /// Clears this test's share from the draft, only when the draft is in `NOLI_SHARE_PROJECT` and holds
  /// exactly this test's text and attachments; then checks the draft is empty.
  private func clearOwnDraft() {
    guard let expected = shared, let project else { return }
    let label = projectControl().label
    guard label == "Project: \(project)" else {
      XCTFail("The share went to \"\(label)\", not \"Project: \(project)\"; left untouched")
      return
    }
    let ready = waitUntil(timeout: 45) { self.holdsExactly(expected) }
    XCTAssertTrue(ready, "The draft does not hold exactly this test's share: \(describeDraft())")
    capture("imported")
    if keep {
      shared = nil
      return
    }
    for name in expected.images {
      removeButton(name).tap()
      XCTAssertTrue(waitUntil(timeout: 10) { !self.removeButton(name).exists }, "Could not remove \(name)")
    }
    for name in expected.files {
      removeInlineFile(name)
    }
    if expected.text != nil {
      selectAllAndDelete()
    }
    XCTAssertTrue(waitUntil(timeout: 10) { self.draftIsEmpty() }, "The draft is not empty after clearing: \(describeDraft())")
    capture("cleared")
    shared = nil
  }

  /// The draft holds this test's text and attachments, and nothing else.
  private func holdsExactly(_ expected: Shared) -> Bool {
    let value = composerValue()
    let text = value.filter { $0 != Self.attachmentCharacter }
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let inlineCount = value.filter { $0 == Self.attachmentCharacter }.count
    return text == (expected.text ?? "")
      && inlineCount == expected.files.count
      && expected.files.allSatisfy { inlineFile($0).exists }
      && expected.images.allSatisfy { removeButton($0).exists }
      && stripRemoveButtons().count == expected.images.count
  }

  private func draftIsEmpty() -> Bool {
    let value = composerValue()
    let field = composerField()
    let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return (text.isEmpty || text == field.placeholderValue) && stripRemoveButtons().isEmpty
  }

  /// A file chip opens the attachment's screen; its File actions menu removes it from the draft.
  private func removeInlineFile(_ name: String) {
    inlineFile(name).tap()
    let menu = noli.buttons["File actions"].firstMatch
    XCTAssertTrue(menu.waitForExistence(timeout: 15), "No File actions for \(name)")
    menu.tap()
    let remove = noli.descendants(matching: .any)
      .matching(NSPredicate(format: "label == 'Remove from draft'")).firstMatch
    XCTAssertTrue(remove.waitForExistence(timeout: 10), "No \"Remove from draft\" for \(name)")
    remove.tap()
    XCTAssertTrue(
      waitUntil(timeout: 15) { self.projectControl().exists && !self.inlineFile(name).exists },
      "Could not remove \(name) from the draft"
    )
  }

  /// Selects the whole composer, which holds only this test's text, and deletes the selection.
  private func selectAllAndDelete() {
    let field = composerField()
    field.press(forDuration: 1.2)
    let selectAll = noli.descendants(matching: .any)
      .matching(NSPredicate(format: "label == 'Select All'")).firstMatch
    guard selectAll.waitForExistence(timeout: 5) else {
      XCTFail("No Select All in the composer; its text is left")
      return
    }
    selectAll.tap()
    field.typeText(XCUIKeyboardKey.delete.rawValue)
  }

  /// Answers alerts that name this run's token, and only those; any other alert fails the test.
  private func answerOwnAlerts() {
    while let alert = noli.alerts.allElementsBoundByIndex.first {
      guard names(alert, Self.tag) else {
        XCTFail("An alert that is not this test's is open; left untouched")
        return
      }
      let reported = alert.label == "Could not import shared content"
      if alert.buttons["Discard share"].exists {
        alert.buttons["Discard share"].tap()
      } else if alert.buttons["Dismiss"].exists {
        alert.buttons["Dismiss"].tap()
      } else if alert.buttons["OK"].exists {
        alert.buttons["OK"].tap()
      } else {
        XCTFail("This test's alert has no button the test knows; left open")
        return
      }
      if reported { shared = nil }
    }
  }

  /// Backs out of new-task screens to Home and sends Noli to the background.
  private func goHome() {
    if noli.state == .runningForeground {
      let back = noli.buttons["BackButton"].firstMatch
      for _ in 0..<4 where back.exists && back.isHittable {
        back.tap()
        _ = back.waitForExistence(timeout: 1)
      }
    }
    XCUIDevice.shared.press(.home)
  }

  // MARK: - Elements

  /// The draft's project control, labelled "Project: <name>".
  private func projectControl() -> XCUIElement {
    noli.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Project: '")).firstMatch
  }

  private func composerField() -> XCUIElement {
    noli.textViews.firstMatch
  }

  private func composerValue() -> String {
    let field = composerField()
    return field.exists ? (field.value as? String) ?? "" : ""
  }

  private func removeButton(_ name: String) -> XCUIElement {
    noli.buttons.matching(NSPredicate(format: "label == %@", "Remove \(name)")).firstMatch
  }

  /// The attachment strip's remove buttons.
  private func stripRemoveButtons() -> [XCUIElement] {
    noli.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '")).allElementsBoundByIndex
  }

  private func inlineFile(_ name: String) -> XCUIElement {
    noli.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).firstMatch
  }

  private func names(_ alert: XCUIElement, _ text: String) -> Bool {
    alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.exists
  }

  private func describeDraft() -> String {
    let removes = stripRemoveButtons().map(\.label)
    return "text \(String(reflecting: composerValue())), strip \(removes)"
  }

  private func waitUntil(timeout: TimeInterval = 20, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      if condition() { return true }
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
    }
    return condition()
  }

  /// Off unless `NOLI_SHARE_SCREENSHOTS=1`; only ever of Noli, never the share sheet.
  private func capture(_ name: String) {
    guard screenshots else { return }
    let attachment = XCTAttachment(screenshot: noli.screenshot())
    attachment.name = "\(name) (\(Self.tag))"
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}
