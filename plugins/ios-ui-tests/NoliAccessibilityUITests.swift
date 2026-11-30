import XCTest

/// Accessibility, reduced motion and hardware keyboard on the primary
/// surfaces, each opened by its deep link in its real
/// (unpaired) state:
/// - Xcode's accessibility audit (labels, hit regions, clipped text, Dynamic
///   Type, contrast) at the largest accessibility text size;
/// - under Reduce Motion, nothing on screen changes between two frames;
/// - the app's ⌘ shortcuts.
final class NoliAccessibilityUITests: XCTestCase {
  private let timeout: TimeInterval = 15
  /// How long the search field may take to report the cursor after ⌘F
  /// closed a sheet. The app asks for it within milliseconds, but on the
  /// 3-vCPU hosted runner UIKit took up to 3.5 s to make the field first
  /// responder, and up to 9.7 s again after the dismissal took it back
  /// (14.5 s after ⌘F in all); a local simulator takes about 50 ms.
  private let focusTimeout: TimeInterval = 60

  private struct Surface {
    let name: String
    let path: String
    let testID: String
  }

  private let surfaces: [Surface] = [
    Surface(name: "Home", path: "", testID: "home.screen"),
    Surface(name: "Thread", path: "thread/workstation/t1", testID: "thread.screen"),
    Surface(name: "Agents", path: "thread/workstation/t1/agents", testID: "agents.sheet"),
    Surface(name: "Changes", path: "thread/workstation/t1/changes", testID: "changes.screen"),
    Surface(name: "Terminal", path: "thread/workstation/t1/terminal", testID: "terminal.screen"),
    Surface(name: "Tasks", path: "tasks/workstation/noli", testID: "tasks.screen"),
    Surface(name: "Metrics", path: "settings/metrics", testID: "metrics.screen"),
    Surface(name: "Settings", path: "settings", testID: "settings.screen"),
    Surface(name: "Share", path: "share", testID: "share.sheet")
  ]

  override func setUp() {
    super.setUp()
    continueAfterFailure = false
  }

  func testPrimarySurfacesPassTheAuditAtTheLargestTextSize() throws {
    let app = launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
    for surface in surfaces {
      XCTContext.runActivity(named: "audit \(surface.name)") { _ in }
      try open(app, surface)
      try app.performAccessibilityAudit(
        for: [.sufficientElementDescription, .hitRegion, .textClipped, .dynamicType, .contrast]
      ) { issue in
        // Known exception: T3 Home's bottom-bar search field caps its
        // Dynamic Type size; every other issue fails the test.
        if issue.auditType == .dynamicType, issue.element?.identifier == "home.search" { return true }
        // Fails the test with the issue's description and element.
        XCTFail("\(surface.name): \(issue.compactDescription) on \(issue.element?.debugDescription ?? "?")")
        return true
      }
      attach(app, "a11y-largest-\(surface.name)")
    }
  }

  /// Needs Reduce Motion on in the simulator (Settings → Accessibility →
  /// Motion, or `simctl spawn <udid> defaults write com.apple.Accessibility
  /// ReduceMotionEnabled -bool YES`, then a reboot) and a pinned status bar
  /// clock (`simctl status_bar <udid> override --time 9:41`): the frames
  /// include the status bar, so a minute turning over between them fails.
  /// Skipped without Reduce Motion, unless NOLI_REQUIRE_REDUCE_MOTION is set
  /// (CI's xcuitest-ios-smoke sets it), where a missing setting fails instead.
  func testNothingMovesUnderReduceMotion() throws {
    guard UIAccessibility.isReduceMotionEnabled else {
      if ProcessInfo.processInfo.environment["NOLI_REQUIRE_REDUCE_MOTION"] != nil {
        XCTFail("Reduce Motion is off in this simulator, and NOLI_REQUIRE_REDUCE_MOTION requires it.")
        return
      }
      throw XCTSkip("Reduce Motion is off in this simulator.")
    }
    let app = launch([])
    for surface in surfaces {
      let body = try open(app, surface)
      // Past any transition and late layout (3 s), two frames 1.5 s apart must be identical.
      Thread.sleep(forTimeInterval: 3)
      let first = body.screenshot()
      Thread.sleep(forTimeInterval: 1.5)
      let second = body.screenshot()
      if first.pngRepresentation != second.pngRepresentation {
        for (name, shot) in [("before", first), ("after", second)] {
          let attachment = XCTAttachment(screenshot: shot)
          attachment.name = "reduced-motion-\(surface.name)-\(name)"
          attachment.lifetime = .keepAlways
          add(attachment)
        }
        XCTFail("\(surface.name) kept moving under Reduce Motion")
      }
      attach(app, "reduced-motion-\(surface.name)")
    }
  }

  func testHardwareKeyboardShortcuts() throws {
    let app = launch([])
    app.typeKey(",", modifierFlags: .command)
    XCTAssertTrue(element(app, "settings.screen").waitForExistence(timeout: timeout), "⌘, opens Settings")
    app.typeKey("[", modifierFlags: .command)
    XCTAssertTrue(element(app, "settings.screen").waitForNonExistence(timeout: timeout), "⌘[ goes back")
    app.typeKey("n", modifierFlags: .command)
    XCTAssertTrue(element(app, "newThread.machine").waitForExistence(timeout: timeout), "⌘N opens New thread")
    app.typeKey("[", modifierFlags: .command)
    XCTAssertTrue(element(app, "newThread.machine").waitForNonExistence(timeout: timeout), "⌘[ closes it")
    // ⌘F from a pushed screen (Settings → Appearance, pushed inside the
    // Settings sheet) returns to the one Home and puts the cursor in its
    // search. Reached by taps, not a link: after a link's "Open in…?"
    // prompt the simulator keeps hardware-keyboard focus in SpringBoard,
    // and no key reaches the app.
    app.typeKey(",", modifierFlags: .command)
    element(app, "settings.appearance").tap()
    let pushed = element(app, "appearance.screen")
    XCTAssertTrue(pushed.waitForExistence(timeout: timeout), "Settings → Appearance is pushed")
    app.typeKey("f", modifierFlags: .command)
    XCTAssertTrue(pushed.waitForNonExistence(timeout: timeout), "⌘F from a pushed screen returns to Home")
    XCTAssertTrue(element(app, "settings.screen").waitForNonExistence(timeout: timeout), "and closes Settings")
    let search = app.textFields["home.search"].firstMatch
    XCTAssertTrue(search.waitForExistence(timeout: timeout), "Home's search field")
    let focused = NSPredicate(format: "hasKeyboardFocus == true")
    let focus = expectation(for: focused, evaluatedWith: search)
    let result = XCTWaiter.wait(for: [focus], timeout: focusTimeout)
    XCTAssertEqual(result, .completed, "⌘F puts the cursor in search")
    attach(app, "keyboard-search")
    // Only one Home: ⌘[ has nothing to go back to, so neither screen comes back.
    app.typeKey("[", modifierFlags: .command)
    XCTAssertFalse(pushed.waitForExistence(timeout: 3), "⌘F left the pushed screen under another Home")
  }

  private func launch(_ arguments: [String]) -> XCUIApplication {
    let app = XCUIApplication()
    app.launchArguments += arguments
    app.terminate()
    app.launch()
    XCTAssertTrue(element(app, "home.screen").waitForExistence(timeout: 120))
    return app
  }

  /// Opens the surface's link in the running app, as the system delivers a
  /// tapped link (`XCUIApplication.open` would relaunch the app for each one).
  @discardableResult
  private func open(_ app: XCUIApplication, _ surface: Surface) throws -> XCUIElement {
    let url = try XCTUnwrap(URL(string: "\(NoliUITestConfig.scheme)://\(surface.path)"), surface.path)
    XCUIDevice.shared.system.open(url)
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let openButton = springboard.buttons["Open"]
    if openButton.waitForExistence(timeout: 2) { openButton.tap() }
    let body = element(app, surface.testID)
    XCTAssertTrue(body.waitForExistence(timeout: timeout), "\(surface.name): \(surface.testID) did not appear")
    return body
  }

  private func attach(_ app: XCUIApplication, _ name: String) {
    let screenshot = XCTAttachment(screenshot: app.screenshot())
    screenshot.name = name
    screenshot.lifetime = .keepAlways
    add(screenshot)
  }

  private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
    app.descendants(matching: .any)[identifier].firstMatch
  }
}
