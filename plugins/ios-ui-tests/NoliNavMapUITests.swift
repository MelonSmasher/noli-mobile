import XCTest

/// The XCUITest equivalent of e2e/nav-map.yaml: every route
/// of the screen map opened by its deep link, in the same order, waiting for
/// its real (empty) state and attaching a screenshot of each. Mirrors
/// src/navigation/route-map.ts; src/navigation/nav-map-flow.test.ts fails when
/// they drift. NoliUITestConfig.swift (written at prebuild) holds the variant's
/// link scheme.
final class NoliNavMapUITests: XCTestCase {
  private let timeout: TimeInterval = 15

  private struct Route {
    let name: String
    /// Path after the variant scheme.
    let path: String
    /// testID of the route's body.
    let testID: String
  }

  private let routes: [Route] = [
    Route(name: "Home", path: "", testID: "home.screen"),
    Route(name: "Thread", path: "thread/workstation/t1", testID: "thread.screen"),
    Route(name: "ChildThread", path: "thread/workstation/t1/child/c1", testID: "child.screen"),
    Route(name: "SessionSheet", path: "thread/workstation/t1/session", testID: "session.sheet"),
    Route(name: "Agents", path: "thread/workstation/t1/agents", testID: "agents.sheet"),
    Route(name: "Changes", path: "thread/workstation/t1/changes", testID: "changes.screen"),
    Route(name: "ChangesFiles", path: "thread/workstation/t1/changes/files", testID: "changesFiles.sheet"),
    Route(name: "CreateReview", path: "thread/workstation/t1/changes/review", testID: "createReview.sheet"),
    Route(name: "Terminal", path: "thread/workstation/t1/terminal", testID: "terminal.screen"),
    Route(name: "AttachmentViewer", path: "thread/workstation/t1/attachment/a1", testID: "attachment.screen"),
    Route(name: "Tasks", path: "tasks/workstation/noli", testID: "tasks.screen"),
    Route(name: "TaskIssue", path: "tasks/workstation/noli/issues/12", testID: "taskIssue.screen"),
    Route(name: "TaskAttempt", path: "tasks/workstation/noli/attempts/a1", testID: "taskAttempt.screen"),
    Route(name: "TaskBoard", path: "tasks/workstation/noli/board", testID: "taskBoard.screen"),
    Route(name: "TaskReview", path: "tasks/workstation/noli/reviews/15", testID: "taskReview.screen"),
    // One literal per route: nav-map-flow.test.ts reads this list line by line; a full SHA
    // makes the two CI paths longer than the line limit.
    // swiftlint:disable line_length
    Route(name: "TaskCi", path: "tasks/workstation/noli/ci/0123456789abcdef0123456789abcdef01234567", testID: "taskCi.screen"),
    Route(name: "TaskCiLog", path: "tasks/workstation/noli/ci/0123456789abcdef0123456789abcdef01234567/log", testID: "taskCiLog.screen"),
    // swiftlint:enable line_length
    Route(name: "ForgeApprovals", path: "approvals", testID: "forgeApprovals.screen"),
    Route(name: "ForgeApproval", path: "approvals/workstation/op1", testID: "forgeApproval.screen"),
    Route(name: "NewThreadMachine", path: "new", testID: "newThread.machine"),
    Route(name: "NewThreadProject", path: "new/workstation", testID: "newThread.project"),
    Route(name: "NewThreadDraft", path: "new/workstation/draft/noli", testID: "newThread.draft"),
    Route(name: "SettingsHome", path: "settings", testID: "settings.screen"),
    Route(name: "Appearance", path: "settings/appearance", testID: "appearance.screen"),
    Route(name: "Machines", path: "settings/machines", testID: "machines.screen"),
    Route(name: "Machine", path: "settings/machines/workstation", testID: "machine.screen"),
    Route(name: "ConnectionLog", path: "settings/machines/workstation/log", testID: "connectionLog.screen"),
    Route(name: "Metrics", path: "settings/metrics", testID: "metrics.screen"),
    Route(name: "TaskProjects", path: "settings/tasks", testID: "taskProjects.screen"),
    Route(name: "Radio", path: "settings/radio", testID: "radioSettings.screen"),
    Route(name: "Voice", path: "settings/voice", testID: "voiceSettings.screen"),
    Route(name: "VoiceLanguages", path: "settings/voice/languages", testID: "voiceLanguages.screen"),
    Route(name: "Privacy", path: "settings/privacy", testID: "privacy.screen"),
    Route(name: "Storage", path: "settings/storage", testID: "storage.screen"),
    Route(name: "ArchivedThreads", path: "settings/archived", testID: "archived.screen"),
    Route(name: "About", path: "settings/about", testID: "about.screen"),
    Route(name: "Licences", path: "settings/about/licences", testID: "licences.list"),
    Route(name: "Licence", path: "settings/about/licences/npm/react-native/0.88.1", testID: "licence.text"),
    Route(name: "RadioPlayer", path: "radio", testID: "radio.sheet"),
    Route(name: "Onboarding", path: "welcome", testID: "onboarding.screen"),
    Route(name: "Pair", path: "pair", testID: "pair.sheet"),
    Route(name: "Share", path: "share", testID: "share.sheet"),
    Route(name: "NotFound", path: "no/such/route", testID: "notFound.screen")
  ]

  override func setUp() {
    super.setUp()
    continueAfterFailure = false
  }

  func testEveryRouteOpensFromItsLink() throws {
    let app = XCUIApplication()
    app.terminate()
    app.launch()
    XCTAssertTrue(element(app, "home.screen").waitForExistence(timeout: 120))
    // Home's native bar sits directly under the status bar.
    let statusBarBottom = app.navigationBars.firstMatch.frame.minY
    XCTAssertGreaterThan(statusBarBottom, 0, "Home has no navigation bar below the status bar")
    checkHomeHeader(app)
    try checkHomeHeaderWithRadio(app)

    for route in routes {
      let url = try openLink(route.path)
      let body = element(app, route.testID)
      XCTAssertTrue(
        body.waitForExistence(timeout: timeout),
        "\(route.name): \(route.testID) did not appear after opening \(url)"
      )
      checkSheetLayout(body, route: route.name, statusBarBottom: statusBarBottom)
      checkSwitchRows(app, route: route.name)
      if route.name == "Thread" { checkThreadHeader(app, statusBarBottom: statusBarBottom) }
      let screenshot = XCTAttachment(screenshot: app.screenshot())
      screenshot.name = "nav-map-\(route.name)"
      screenshot.lifetime = .keepAlways
      add(screenshot)
    }
  }

  /// Opens a link in the running app the way the OS delivers a tapped one.
  /// `XCUIApplication.open` launches the app anew for every link: 45 cold
  /// launches, and on the hosted runner XCTest once lost one ("does not have
  /// a process ID") although the app had started.
  @discardableResult
  private func openLink(_ path: String) throws -> URL {
    let url = try XCTUnwrap(URL(string: "\(NoliUITestConfig.scheme)://\(path)"), path)
    XCUIDevice.shared.system.open(url)
    acceptOpenPrompt()
    return url
  }

  /// Home's header with the radio on: its button joins the
  /// bar and stays clear of the wordmark too. The radio is turned off again,
  /// so the routes below open in their default state.
  private func checkHomeHeaderWithRadio(_ app: XCUIApplication) throws {
    try setRadio(app, enabled: true)
    XCTAssertTrue(
      element(app, "home.radio").waitForExistence(timeout: timeout),
      "Home: no radio button with the radio on"
    )
    checkHomeHeader(app)
    try setRadio(app, enabled: false)
    XCTAssertTrue(
      element(app, "home.radio").waitForNonExistence(timeout: timeout),
      "Home: the radio button stayed after the radio was turned off"
    )
  }

  /// Settings → Radio's switch, then back to Home. The switch is controlled
  /// by the app's state, so its value is waited for rather than read at once.
  private func setRadio(_ app: XCUIApplication, enabled: Bool) throws {
    try openLink("settings/radio")
    let toggle = app.switches["radioSettings.enabled"].firstMatch
    XCTAssertTrue(toggle.waitForExistence(timeout: timeout), "Settings → Radio has no switch")
    let value = enabled ? "1" : "0"
    if toggle.value as? String != value { toggle.tap() }
    let switched = expectation(for: NSPredicate(format: "value == %@", value), evaluatedWith: toggle)
    let result = XCTWaiter.wait(for: [switched], timeout: timeout)
    XCTAssertEqual(result, .completed, "Settings → Radio: the switch is not \(value)")
    try openLink("")
    XCTAssertTrue(element(app, "home.screen").waitForExistence(timeout: timeout))
  }

  /// The sheets holding a nested stack (Settings, New thread) close from the
  /// header's close button and leave Home in front. A real tap on the native
  /// bar item, which the link-driven walk above never makes.
  func testSheetCloseButtonReturnsHome() {
    let app = XCUIApplication()
    app.terminate()
    app.launch()
    XCTAssertTrue(element(app, "home.screen").waitForExistence(timeout: 120))

    for (opener, body) in [("home.settings", "settings.screen"), ("home.compose", "newThread.machine")] {
      element(app, opener).tap()
      let sheet = element(app, body)
      XCTAssertTrue(sheet.waitForExistence(timeout: timeout), "\(opener) did not open \(body)")
      element(app, "sheet.close").tap()
      let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: sheet)
      wait(for: [gone], timeout: timeout)
      XCTAssertTrue(
        element(app, opener).isHittable,
        "\(body): Home is not in front after sheet.close"
      )
      let screenshot = XCTAttachment(screenshot: app.screenshot())
      screenshot.name = "sheet-close-\(body)"
      screenshot.lifetime = .keepAlways
      add(screenshot)
    }
  }

  /// An inbox row opens its thread on a tap: the inbox stress
  /// list (development and preview builds) has rows without a paired machine;
  /// the opened thread shows its unpaired state.
  func testInboxRowOpensItsThread() throws {
    let app = XCUIApplication()
    app.terminate()
    app.launch()
    XCTAssertTrue(element(app, "home.screen").waitForExistence(timeout: 120))
    try openLink("settings/InboxStress")
    XCTAssertTrue(element(app, "inbox.list").waitForExistence(timeout: timeout), "no inbox stress list")
    let row = app.descendants(matching: .any)
      .matching(NSPredicate(format: "identifier BEGINSWITH %@", "inbox.row."))
      .firstMatch
    XCTAssertTrue(row.waitForExistence(timeout: timeout), "the stress list shows no rows")
    row.tap()
    XCTAssertTrue(
      element(app, "thread.screen").waitForExistence(timeout: timeout),
      "tapping \(row.identifier) did not open its thread"
    )
    let screenshot = XCTAttachment(screenshot: app.screenshot())
    screenshot.name = "nav-map-InboxRowThread"
    screenshot.lifetime = .keepAlways
    add(screenshot)
  }

  /// Sheets and full-screen modals (SheetScreen): the content scrolls below the
  /// title row, and the title row clears the status bar (a form sheet starts
  /// below it; a full-screen modal has to inset itself).
  private func checkSheetLayout(_ body: XCUIElement, route: String, statusBarBottom: CGFloat) {
    let title = body.descendants(matching: .any)["sheet.title"].firstMatch
    guard title.exists else { return }
    let content = body.descendants(matching: .any)["sheet.content"].firstMatch
    XCTAssertTrue(content.exists, "\(route): sheet without sheet.content")
    XCTAssertLessThanOrEqual(
      title.frame.maxY, content.frame.minY + 1,
      "\(route): content \(content.frame) overlaps the title \(title.frame)"
    )
    XCTAssertGreaterThanOrEqual(
      title.frame.minY, statusBarBottom,
      "\(route): the title \(title.frame) is under the status bar (ends at \(statusBarBottom))"
    )
  }

  /// Home's header and body: the actions end clear of the
  /// title, and the content starts below the bar, not under its glass.
  private func checkHomeHeader(_ app: XCUIApplication) {
    let bar = app.navigationBars.firstMatch.frame
    let title = element(app, "home.title").frame
    // Every other control in the bar, whichever comes first (the radio
    // button, search or Settings), stays clear of the wordmark on either side.
    let controls = app.navigationBars.firstMatch.buttons.allElementsBoundByIndex
      .filter { $0.identifier != "home.title" && !$0.frame.isEmpty }
    XCTAssertFalse(controls.isEmpty, "Home: no header controls besides the wordmark")
    for control in controls {
      XCTAssertTrue(
        control.frame.maxX <= title.minX || control.frame.minX >= title.maxX,
        "Home: \(control.identifier) \(control.frame) overlaps the wordmark \(title)"
      )
    }
    let empty = element(app, "home.empty")
    if empty.exists {
      XCTAssertGreaterThanOrEqual(
        empty.frame.minY, bar.maxY,
        "Home: the empty state \(empty.frame) starts under the header \(bar)"
      )
    }
  }

  /// Switch rows: the native switch sits inside its row,
  /// vertically centred, instead of pinned to (or past) the row's top edge.
  private let switchRows: [String: [(row: String, toggle: String)]] = [
    "Radio": [(row: "radioSettings.enabledRow", toggle: "radioSettings.enabled")]
  ]

  /// The thread header (T3's layout): every control and the
  /// title sit below the status bar without overlapping one another, and each
  /// control is hittable with at least a 44 pt target. Runs at whatever width
  /// the simulator has (the job uses an iPhone 18 Pro; 375 and 440 pt locally).
  private func checkThreadHeader(_ app: XCUIApplication, statusBarBottom: CGFloat) {
    let title = element(app, "thread.title")
    XCTAssertTrue(title.exists, "Thread: no thread.title")
    let controls = ["thread.changes", "thread.moreButton"].map { element(app, $0) }
    let back = app.navigationBars.firstMatch.buttons.element(boundBy: 0)
    var frames: [(String, CGRect)] = [("title", title.frame)]
    for control in controls + [back] {
      XCTAssertTrue(control.exists, "Thread: \(control.identifier) is missing")
      XCTAssertTrue(control.isHittable, "Thread: \(control.identifier) is not hittable")
      if control != back {
        let size = control.frame.size
        XCTAssertGreaterThanOrEqual(
          min(size.width, size.height), 44,
          "Thread: \(control.identifier) \(control.frame) is smaller than 44 pt"
        )
      }
      frames.append((control.identifier.isEmpty ? control.label : control.identifier, control.frame))
    }
    for (name, frame) in frames {
      XCTAssertGreaterThanOrEqual(
        frame.minY, statusBarBottom - 1,
        "Thread: \(name) \(frame) is under the status bar (ends at \(statusBarBottom))"
      )
    }
    for (index, (nameA, first)) in frames.enumerated() {
      for (nameB, second) in frames[(index + 1)...] {
        XCTAssertFalse(
          first.insetBy(dx: 0.5, dy: 0.5).intersects(second.insetBy(dx: 0.5, dy: 0.5)),
          "Thread: \(nameA) \(first) overlaps \(nameB) \(second)"
        )
      }
    }
  }

  private func checkSwitchRows(_ app: XCUIApplication, route: String) {
    for (rowID, toggleID) in switchRows[route] ?? [] {
      let row = element(app, rowID)
      let toggle = element(app, toggleID)
      XCTAssertTrue(row.exists && toggle.exists, "\(route): \(rowID) or \(toggleID) is missing")
      let outer = row.frame
      let inner = toggle.frame
      XCTAssertTrue(
        outer.insetBy(dx: -0.5, dy: -0.5).contains(inner),
        "\(route): the switch \(inner) is outside its row \(outer)"
      )
      XCTAssertEqual(
        inner.midY, outer.midY, accuracy: 1,
        "\(route): the switch \(inner) is not centred in its row \(outer)"
      )
    }
  }

  /// iOS may ask before an app opens its own custom-scheme link ("Open").
  private func acceptOpenPrompt() {
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let open = springboard.buttons["Open"]
    if open.waitForExistence(timeout: 2) { open.tap() }
  }

  private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
    app.descendants(matching: .any)[identifier].firstMatch
  }
}

// Its own extension: the class body is at its lint length.
extension NoliNavMapUITests {
  /// Rows of machines that aren't connected: each shows its
  /// state once as a glyph, spoken in the row's label, and nothing about it
  /// sits above the list. The session runs this in light and in dark.
  func testInboxRowsShowConnectionState() throws {
    let app = XCUIApplication()
    app.terminate()
    app.launch()
    XCTAssertTrue(element(app, "home.screen").waitForExistence(timeout: 120))
    try openLink("settings/InboxStress?connections=mixed")
    XCTAssertTrue(element(app, "inbox.list").waitForExistence(timeout: timeout), "no inbox stress list")
    let rows = app.descendants(matching: .any)
      .matching(NSPredicate(format: "identifier BEGINSWITH %@", "inbox.row."))
    XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: timeout), "the stress list shows no rows")
    for state in ["reconnecting", "offline"] {
      XCTAssertTrue(
        rows.matching(NSPredicate(format: "label CONTAINS %@", ", \(state),")).firstMatch.exists,
        "no row says its machine is \(state)"
      )
    }
    let told = app.staticTexts.matching(
      NSPredicate(
        format: "label CONTAINS %@ OR label BEGINSWITH %@ OR label == %@ OR label == %@",
        "is offline", "Last updated", "Offline", "Reconnecting"
      )
    )
    XCTAssertEqual(told.count, 0, "connection state as text: \(told.allElementsBoundByIndex.map(\.label))")
    let screenshot = XCTAttachment(screenshot: app.screenshot())
    screenshot.name = "inbox-connection-state"
    screenshot.lifetime = .keepAlways
    add(screenshot)
  }
}
