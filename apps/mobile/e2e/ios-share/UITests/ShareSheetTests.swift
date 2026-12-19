import XCTest

/// Shares each kind of content from the host app through the system share sheet, picks Noli in it,
/// and checks what arrives. Run it only against a test installation of Noli whose data is
/// disposable (`NOLI_SHARE_TEST_INSTALL=1`): launching Noli imports any pending share, and a share
/// lands in the remembered project's draft, as the app is meant to. Even so, it acts only on content
/// it can prove is this test's (README.md):
///
/// - **Before sharing**, Noli is relaunched (in English) and must hold at Home with nothing pending,
///   and a New task must open in `NOLI_SHARE_PROJECT`, Noli's remembered project. Otherwise the test
///   fails before it shares anything.
/// - **Every name and text** a test shares carries its tag (`noli-uitest-<run>-<test>`).
/// - **The share's draft** must be in `NOLI_SHARE_PROJECT` and hold exactly this test's text and
///   attachments before anything is cleared; afterwards it must be empty. Anything else fails the
///   test and is left untouched. Failure messages give counts, never text or names.
/// - **Alerts** are answered only by title, with this test's tag and the expected buttons.
/// - **Teardown** acts only on this test's own share, and fails if it cannot clear it.
///
/// Settings come from the runner's environment (`TEST_RUNNER_<name>`, set by the run scripts):
/// `NOLI_SHARE_TEST_INSTALL`, `NOLI_APP_BUNDLE_ID`, `NOLI_SHARE_TARGET`, `NOLI_SHARE_PROJECT`,
/// `NOLI_SHARE_RELAUNCH`, `NOLI_SHARE_KEEP` and `NOLI_SHARE_SCREENSHOTS`, as described in README.md.
final class ShareSheetTests: XCTestCase {
  /// This run's token; each test adds its own name to it.
  private static let runToken = "u" + UUID().uuidString.prefix(8).lowercased()
  /// An inline attachment's place in the composer's text.
  private static let attachmentCharacter: Character = "\u{FFFC}"
  private static let projectControlID = "new-task-project"

  private var settings: [String: String] { ProcessInfo.processInfo.environment }
  private lazy var noli = XCUIApplication(
    bundleIdentifier: settings["NOLI_APP_BUNDLE_ID"] ?? "codes.noli.mobile.preview"
  )
  private var targetName: String { settings["NOLI_SHARE_TARGET"] ?? "Noli Preview" }
  private var project: String? { settings["NOLI_SHARE_PROJECT"].flatMap { $0.isEmpty ? nil : $0 } }
  private var relaunch: Bool { settings["NOLI_SHARE_RELAUNCH"] != "0" }
  private var keep: Bool { settings["NOLI_SHARE_KEEP"] == "1" }
  private var screenshots: Bool { settings["NOLI_SHARE_SCREENSHOTS"] == "1" }

  /// This test's token and tag, for example `u1a2b3c4d-t05` and `noli-uitest-u1a2b3c4d-t05`.
  private var testToken = ""
  private var tag: String { "noli-uitest-\(testToken)" }

  /// What this test shared, until it is cleared.
  private struct Shared {
    /// The composer text it should produce, if any.
    let text: String?
    /// Images, shown in the focused composer's strip with a "Remove <name>" button.
    let images: [String]
    /// Other files, shown inline in the composer's text as a chip named after the file.
    let files: [String]
  }

  private var shared: Shared?

  override func setUpWithError() throws {
    continueAfterFailure = false
    executionTimeAllowance = 600
    shared = nil
    guard settings["NOLI_SHARE_TEST_INSTALL"] == "1" else {
      throw refused("Set NOLI_SHARE_TEST_INSTALL=1: run this only against a disposable test install of Noli")
    }
    guard (settings["NOLI_APP_BUNDLE_ID"] ?? "codes.noli.mobile.preview") != "codes.noli.mobile" else {
      throw refused("The store build of Noli holds someone's real data; use a preview or development build")
    }
    guard project == nil || relaunch else {
      // A running Noli can hold a share dismissed earlier, which New chat would then import.
      throw refused("NOLI_SHARE_RELAUNCH=0 is only for a test without NOLI_SHARE_PROJECT")
    }
    testToken = Self.runToken + "-" + shortName()
    try startFromHome()
  }

  override func tearDownWithError() throws {
    guard shared != nil, project != nil, !keep else { return }
    // This test's share may still be in Noli: clear it if it is provably this test's, else fail.
    noli.activate()
    answerOwnAlerts(expectingFolderRejection: false)
    if shared != nil, arrivedInDraft() == true {
      clearOwnDraft()
    }
    if shared != nil {
      XCTFail("Could not clear this test's share from Noli; it may still hold it")
    }
    goHome()
  }

  // MARK: - Cases

  func test01Link() {
    share("link", Shared(text: "https://example.com/\(tag)", images: [], files: []))
    checkAndClear()
  }

  func test02PlainText() {
    share("text", Shared(text: "Plain text from \(tag)", images: [], files: []))
    checkAndClear()
  }

  /// Notes offers rich text beside plain text; it arrives as text, not as an .rtf file.
  func test03RichText() {
    share("richText", Shared(text: "Rich text from \(tag)", images: [], files: []))
    checkAndClear()
  }

  func test04Screenshot() {
    share("screenshot", Shared(text: nil, images: ["\(tag)-screenshot.png"], files: []))
    checkAndClear()
  }

  /// The camera's format arrives converted: a JPEG with the same name.
  func test05HeicPhoto() {
    share("heic", Shared(text: nil, images: ["\(tag)-photo.jpg"], files: []))
    checkAndClear()
  }

  func test06Pdf() {
    share("pdf", Shared(text: nil, images: [], files: ["\(tag)-document.pdf"]))
    checkAndClear()
  }

  /// A folder is left out by the extension, and a share of nothing else is reported, not opened.
  func test07Folder() {
    share("folder", Shared(text: nil, images: [], files: []))
    let alert = noli.alerts["Could not import shared content"]
    XCTAssertTrue(alert.waitForExistence(timeout: 45), "No alert for a share holding only a folder")
    answerOwnAlerts(expectingFolderRejection: true)
    XCTAssertNil(shared, "The folder's alert was not this test's rejection")
    goHome()
  }

  func test08TwoImages() {
    share("twoImages", Shared(text: nil, images: ["\(tag)-first.png", "\(tag)-second.png"], files: []))
    checkAndClear()
  }

  /// The same link shared twice arrives twice: two shares, two drafts.
  func test09SameLinkTwice() throws {
    for round in 0..<2 {
      if round > 0 { try startFromHome() }
      share("link", Shared(text: "https://example.com/\(tag)", images: [], files: []))
      checkAndClear()
    }
  }

  // MARK: - Steps

  /// Brings Noli to Home with nothing pending, and checks a New task opens in `NOLI_SHARE_PROJECT`;
  /// then sends Noli to the background. Fails before anything is shared when that cannot be shown.
  private func startFromHome() throws {
    if relaunch {
      // Anything pending (a share, a queued one, a parked one that fails again) shows on launch.
      noli.terminate()
      noli.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
      noli.launch()
    } else {
      noli.activate()
    }
    try holdAtHome()
    if let project {
      // A share lands in the remembered project: it must be the test's before anything is shared.
      let newTask = noli.buttons["New chat"].firstMatch
      XCTAssertTrue(newTask.waitForExistence(timeout: 10), "No New chat on Home; nothing was shared")
      newTask.tap()
      let control = noli.descendants(matching: .any)[Self.projectControlID].firstMatch
      let noProject = noli.descendants(matching: .any)
        .matching(NSPredicate(format: "label == 'No project'")).firstMatch
      let picker = noli.staticTexts.matching(
        NSPredicate(format: "label == 'Start a task' OR label == 'Choose project'")
      ).firstMatch
      _ = waitUntil(timeout: 20) { control.exists || noProject.exists || picker.exists }
      XCTAssertFalse(
        picker.exists,
        "New chat opened the project picker: Noli has no remembered project; nothing was shared (\(describeNewTask()))"
      )
      XCTAssertFalse(
        noProject.exists && !control.exists,
        "New chat started without a project: make \"\(project)\" Noli's remembered project; nothing was shared (\(describeNewTask()))"
      )
      XCTAssertTrue(
        control.exists,
        "New chat did not open in a project; nothing was shared (\(describeNewTask()))"
      )
      XCTAssertTrue(
        isProject(control, project),
        "New task opens in another project, not \"\(project)\"; nothing was shared"
      )
      // A share published meanwhile would go into this draft: it must stay empty, or the test
      // stops here and leaves it on screen.
      let settled = Date().addingTimeInterval(2)
      while Date() < settled {
        XCTAssertTrue(newTaskIsEmpty(), "Something arrived in the New task; left on screen, nothing was shared")
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
      }
      let back = noli.buttons["BackButton"].firstMatch
      XCTAssertTrue(back.waitForExistence(timeout: 5), "Could not leave the New task; nothing was shared")
      back.tap()
      try holdAtHome()
    }
    XCUIDevice.shared.press(.home)
  }

  private func holdAtHome() throws {
    XCTAssertTrue(
      noli.buttons["workspace-tab-threads"].waitForExistence(timeout: 60),
      "Noli did not reach Home; nothing was shared"
    )
    let settled = Date().addingTimeInterval(8)
    while Date() < settled {
      XCTAssertTrue(atHome(), "Noli showed something other than Home (a share, a draft or an alert); nothing was shared")
      RunLoop.current.run(until: Date().addingTimeInterval(0.5))
    }
  }

  /// Home, with no screen, draft or alert over it or beside it.
  private func atHome() -> Bool {
    noli.buttons["workspace-tab-threads"].exists
      && !noli.buttons["BackButton"].exists
      && noli.alerts.count == 0
      && !noli.staticTexts["Start a task"].exists
      && !noli.staticTexts["Choose project"].exists
      && !noli.descendants(matching: .any)[Self.projectControlID].exists
      && !noli.descendants(matching: .any)["new-task-hero"].exists
      && noli.textViews.count == 0
  }

  /// Opens the share sheet in the host app for `shareCase`, picks Noli, and waits for it.
  private func share(_ shareCase: String, _ expected: Shared) {
    let host = XCUIApplication()
    host.launchArguments = ["-shareCase", shareCase, "-shareToken", testToken]
    host.launch()
    pickNoli(in: host)
    shared = expected
    XCTAssertTrue(
      noli.wait(for: .runningForeground, timeout: 45),
      "\(targetName) did not come to the foreground after the share"
    )
  }

  /// Where the share sheet's elements may live: the host app that presents it, or (iOS 26 can
  /// draw the sheet out of process) the system's share sheet.
  private func shareSheetOwners(_ host: XCUIApplication) -> [XCUIApplication] {
    [host, XCUIApplication(bundleIdentifier: "com.apple.sharesheet")]
  }

  /// Running, in the foreground or background: an app that isn't installed reads as unknown.
  private func isRunning(_ app: XCUIApplication) -> Bool {
    [.runningForeground, .runningBackground, .runningBackgroundSuspended].contains(app.state)
  }

  /// An on-screen, hittable element labelled exactly `label`: a cell, a button, another element, or
  /// (in More's list of apps) a text.
  private func onScreen(_ label: String, in owners: [XCUIApplication]) -> XCUIElement? {
    let exact = NSPredicate(format: "label == %@", label)
    for owner in owners where isRunning(owner) {
      for query in [owner.cells, owner.buttons, owner.otherElements, owner.staticTexts] {
        if let element = query.matching(exact).allElementsBoundByIndex.first(where: { $0.isHittable }) {
          return element
        }
      }
    }
    return nil
  }

  /// Taps Noli in the share sheet's row of apps, scrolling only that row, or through its More.
  private func pickNoli(in host: XCUIApplication) {
    let owners = shareSheetOwners(host)
    guard waitUntil(timeout: 20, { self.onScreen(self.targetName, in: owners) != nil || self.onScreen("More", in: owners) != nil }) else {
      XCTFail("The share sheet did not open, or has no row of apps (\(describeShareSheet(owners)))")
      return
    }
    if let target = onScreen(targetName, in: owners) {
      target.tap()
      return
    }
    // The apps row scrolls sideways: swipe only rows on screen that hold Noli or More.
    let holds = NSPredicate(format: "label == %@ OR label == 'More'", targetName)
    let rows = owners.filter { isRunning($0) }.flatMap {
      $0.collectionViews.containing(holds).allElementsBoundByIndex
        + $0.scrollViews.containing(holds).allElementsBoundByIndex
    }
      .filter { $0.exists && !$0.frame.isEmpty && $0.isHittable }
    for row in rows {
      for _ in 0..<8 {
        if let target = onScreen(targetName, in: owners) {
          target.tap()
          return
        }
        dragLeft(row)
      }
    }
    guard let more = onScreen("More", in: owners) else {
      XCTFail("\(targetName) is not in the share sheet's apps, and More cannot be reached (\(describeShareSheet(owners)))")
      return
    }
    more.tap()
    guard waitUntil(timeout: 10, { self.onScreen(self.targetName, in: owners) != nil }) else {
      XCTFail("\(targetName) is not among the share sheet's apps (\(describeShareSheet(owners)))")
      return
    }
    onScreen(targetName, in: owners)?.tap()
  }

  /// Scrolls a row sideways by dragging across its frame: a swipe on the element itself can refuse
  /// a row whose visible frame XCTest reads as empty (the sheet's out-of-process views).
  private func dragLeft(_ row: XCUIElement) {
    let start = row.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5))
    let end = row.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.5))
    start.press(forDuration: 0.05, thenDragTo: end)
  }

  /// What the share sheet shows, for a failure: only elements whose labels name Noli or the sheet's
  /// own controls (never people or contacts), with each owner's state and the sheet's containers.
  private func describeShareSheet(_ owners: [XCUIApplication]) -> String {
    let words = [targetName, "Noli", "More", "Edit", "Options", "Copy", "AirDrop"]
    let named = NSCompoundPredicate(orPredicateWithSubpredicates: words.map {
      NSPredicate(format: "label CONTAINS[c] %@", $0)
    })
    // Named by position, not `identifier`, which queries an app that may not be running.
    return zip(["host", "share sheet"], owners).map { name, owner in
      guard isRunning(owner) else { return "\(name): not running" }
      let elements = owner.descendants(matching: .any).matching(named).allElementsBoundByIndex.prefix(30)
        .map { "\(typeName($0.elementType)) \"\($0.label)\"\($0.isHittable ? " hittable" : "")" }
      return "\(name): state \(owner.state.rawValue), "
        + "sheets \(owner.sheets.count), ActivityListView \(owner.otherElements["ActivityListView"].exists), "
        + "[\(elements.joined(separator: "; "))]"
    }.joined(separator: " | ")
  }

  private func typeName(_ type: XCUIElement.ElementType) -> String {
    switch type {
    case .button: "button"
    case .cell: "cell"
    case .other: "other"
    case .staticText: "text"
    case .image: "image"
    case .collectionView: "collection"
    case .scrollView: "scroll"
    case .sheet: "sheet"
    case .navigationBar: "navbar"
    default: "type\(type.rawValue)"
    }
  }

  /// Where the share opened: true for a new-task draft, false for the project picker, nil for neither.
  private func arrivedInDraft() -> Bool? {
    let control = noli.descendants(matching: .any)[Self.projectControlID].firstMatch
    let picker = noli.staticTexts.matching(
      NSPredicate(format: "label == 'Start a task' OR label == 'Choose project'")
    ).firstMatch
    guard waitUntil(timeout: 45, { control.exists || picker.exists }) else { return nil }
    return control.exists
  }

  /// Checks that the share opened a draft in `NOLI_SHARE_PROJECT` holding exactly what this test
  /// shared, then clears it.
  private func checkAndClear() {
    let inDraft = arrivedInDraft()
    guard project != nil else {
      // A simulator with no machine: the share opened the picker, and stays pending there.
      XCTAssertEqual(inDraft, false, "The share did not open Noli's project picker")
      shared = nil
      goHome()
      return
    }
    XCTAssertEqual(inDraft, true, "The share did not open a draft in the remembered project")
    clearOwnDraft()
    goHome()
  }

  /// Clears this test's share from the draft, only when the draft is in `NOLI_SHARE_PROJECT` and
  /// holds exactly this test's text and attachments; then checks the draft is empty.
  private func clearOwnDraft() {
    guard let expected = shared, let project else { return }
    let control = noli.descendants(matching: .any)[Self.projectControlID].firstMatch
    guard control.exists, isProject(control, project) else {
      XCTFail("The share went to a project other than NOLI_SHARE_PROJECT; left untouched")
      return
    }
    // The strip with its remove buttons shows only while the composer is focused.
    let field = composerField()
    XCTAssertTrue(field.waitForExistence(timeout: 20), "No composer in the share's draft")
    field.tap()
    let ready = waitUntil(timeout: 45) { self.holdsExactly(expected) }
    XCTAssertTrue(ready, "The draft does not hold exactly this test's share (\(describeDraft()))")
    capture("imported")
    if keep {
      shared = nil
      return
    }
    for name in expected.images {
      removeButton(name).tap()
      XCTAssertTrue(waitUntil(timeout: 10) { !self.removeButton(name).exists }, "Could not remove an image")
    }
    if expected.text != nil || !expected.files.isEmpty {
      // The composer holds only this test's text and file chips: select it all and delete it.
      selectAllAndDelete(Shared(text: expected.text, images: [], files: expected.files), in: project)
    }
    XCTAssertTrue(
      waitUntil(timeout: 10) { self.draftIsEmpty(expected) },
      "The draft is not empty after clearing (\(describeDraft()))"
    )
    capture("cleared")
    shared = nil
  }

  /// The draft holds this test's text and attachments, and nothing else.
  private func holdsExactly(_ expected: Shared) -> Bool {
    let field = composerField()
    guard field.exists else { return false }
    return composerValue() == Self.composerText(expected)
      && expected.files.allSatisfy { inlineFile($0).exists }
      && expected.images.allSatisfy { removeButton($0).exists }
      && stripRemoveButtons().count == expected.images.count
  }

  /// The composer's text a share produces: its text, then each file as a chip followed by a space
  /// (the share merge in use-composer-drafts.ts writes a file reference, then a space).
  private static func composerText(_ expected: Shared) -> String {
    var text = expected.text ?? ""
    for _ in expected.files {
      if !text.isEmpty, !(text.last?.isWhitespace ?? false) { text += " " }
      text += String(attachmentCharacter) + " "
    }
    return text
  }

  private func draftIsEmpty(_ expected: Shared) -> Bool {
    composerField().exists
      && newTaskIsEmpty()
      && expected.files.allSatisfy { !inlineFile($0).exists }
  }

  /// The composer holds no text, file chip or image.
  private func newTaskIsEmpty() -> Bool {
    let value = composerValue()
    return (value.isEmpty || value == composerField().placeholderValue)
      && stripRemoveButtons().isEmpty
  }

  /// The composer's text; an empty one may report no value.
  private func composerValue() -> String {
    (composerField().value as? String) ?? ""
  }

  /// Selects the whole composer and deletes the selection, checking again just before the delete
  /// that the draft still holds exactly this test's content: another share can merge in meanwhile.
  private func selectAllAndDelete(_ remaining: Shared, in project: String) {
    let field = composerField()
    field.press(forDuration: 1.2)
    let selectAll = noli.descendants(matching: .any)
      .matching(NSPredicate(format: "label == 'Select All'")).firstMatch
    guard selectAll.waitForExistence(timeout: 5) else {
      XCTFail("No Select All in the composer; its content is left")
      return
    }
    selectAll.tap()
    let control = noli.descendants(matching: .any)[Self.projectControlID].firstMatch
    guard control.exists, isProject(control, project), holdsExactly(remaining) else {
      XCTFail("The draft changed before its content was deleted; left untouched (\(describeDraft()))")
      return
    }
    field.typeText(XCUIKeyboardKey.delete.rawValue)
  }

  /// Answers this test's alerts by title, tag and buttons, at most three; any other fails the test.
  private func answerOwnAlerts(expectingFolderRejection: Bool) {
    for _ in 0..<3 {
      guard let alert = noli.alerts.allElementsBoundByIndex.first else { return }
      let buttons = Set(alert.buttons.allElementsBoundByIndex.map(\.label))
      guard names(alert, tag) else {
        XCTFail("An alert that is not this test's is open; left untouched")
        return
      }
      switch alert.label {
      case "Could not import shared content" where buttons.isSubset(of: ["Dismiss", "Retry", "Discard share"]):
        if expectingFolderRejection {
          // A share of nothing usable is deleted by Noli; only a kept share offers Discard.
          guard !buttons.contains("Discard share"), names(alert, "\(tag)-folder") else {
            XCTFail("The alert is not this test's folder rejection; left open")
            return
          }
          capture("folder reported")
          alert.buttons["Dismiss"].tap()
        } else if buttons.contains("Discard share") {
          alert.buttons["Discard share"].tap()
        } else {
          alert.buttons["Dismiss"].tap()
        }
        shared = nil
      case "Some shared content was skipped" where buttons == ["OK"]:
        alert.buttons["OK"].tap()
      default:
        XCTFail("This test's alert is not one the test knows; left open")
        return
      }
    }
    XCTAssertEqual(noli.alerts.count, 0, "This test's alerts kept coming back")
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

  private func composerField() -> XCUIElement {
    noli.textViews.firstMatch
  }

  private func removeButton(_ name: String) -> XCUIElement {
    noli.buttons.matching(NSPredicate(format: "label == %@", "Remove \(name)")).firstMatch
  }

  /// The attachment strip's remove buttons.
  private func stripRemoveButtons() -> [XCUIElement] {
    noli.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '")).allElementsBoundByIndex
  }

  /// A file chip: an element beside the composer's text view, labelled with the file's name, which
  /// carries this test's tag.
  private func inlineFile(_ name: String) -> XCUIElement {
    noli.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).firstMatch
  }

  /// The project control names exactly `project`: the hero shows the name, the inline control
  /// "Project: <name>".
  private func isProject(_ control: XCUIElement, _ project: String) -> Bool {
    control.label == project || control.label == "Project: \(project)"
  }

  /// The element's label, or a static text inside it, holds `text` (an alert and this test's tag).
  private func names(_ element: XCUIElement, _ text: String) -> Bool {
    element.label.contains(text)
      || element.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.exists
  }

  /// What New chat showed, for a failed preflight on a test install: the screen's known ids and the
  /// labels of the new-task hero's controls (project names on the test install).
  private func describeNewTask() -> String {
    let ids = ["workspace-tab-threads", "BackButton", "new-task-hero", Self.projectControlID]
      .filter { noli.descendants(matching: .any)[$0].exists }
    let texts = noli.staticTexts.matching(NSPredicate(
      format: "label IN {'Start a task', 'Choose project', 'No project', 'What should we work on?'}"
    )).allElementsBoundByIndex.map(\.label)
    let hero = noli.descendants(matching: .any)["new-task-hero"].firstMatch
    let controls = hero.exists
      ? hero.buttons.allElementsBoundByIndex.prefix(6).map { "\"\($0.label)\"" }
      : []
    return "ids \(ids), texts \(texts), hero controls \(controls), alerts \(noli.alerts.count)"
  }

  /// Counts only: the draft may hold someone else's text or names.
  private func describeDraft() -> String {
    let value = composerValue()
    let inline = value.filter { $0 == Self.attachmentCharacter }.count
    return "\(value.count - inline) characters, \(inline) inline files, \(stripRemoveButtons().count) images"
  }

  private func refused(_ reason: String) -> Error {
    NSError(domain: "NoliShareHarness", code: 1, userInfo: [NSLocalizedDescriptionKey: reason])
  }

  /// "test05HeicPhoto" gives "t05".
  private func shortName() -> String {
    let method = name.split(separator: " ").last.map(String.init) ?? name
    let digits = method.drop { !$0.isNumber }.prefix { $0.isNumber }
    return "t" + digits
  }

  private func waitUntil(timeout: TimeInterval = 20, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      if condition() { return true }
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
    }
    return condition()
  }

  /// Off unless `NOLI_SHARE_SCREENSHOTS=1`; only of Noli, and only once the draft is this test's.
  private func capture(_ label: String) {
    guard screenshots else { return }
    let attachment = XCTAttachment(screenshot: noli.screenshot())
    attachment.name = "\(label) (\(tag))"
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}
