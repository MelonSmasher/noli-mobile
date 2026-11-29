import XCTest

/// The mesh runtime through the real app, on the simulator
/// and a USB iPhone/iPad: the node reaches needs_login with a Tailscale
/// sign-in link (nobody signs in), 20 JavaScript reloads keep one node and
/// release every old runtime and its status call, status still flows, and a
/// trip through the background comes back to the same node.
final class NoliMeshUITests: XCTestCase {
  private let timeout: TimeInterval = 120
  private let reloads = 20

  override func setUp() {
    super.setUp()
    continueAfterFailure = false
  }

  func testNeedsLoginReloadsAndBackground() {
    let app = XCUIApplication()
    app.terminate()
    app.launch()
    openMachines(app)
    if element(app, "mesh.enable").waitForExistence(timeout: 5) {
      element(app, "mesh.enable").tap()
    }
    waitForState(app, "needs_login")
    let host = element(app, "mesh.auth.host")
    XCTAssertTrue(host.waitForExistence(timeout: timeout))
    XCTAssertTrue(
      ["login.tailscale.com", "controlplane.tailscale.com"].contains(host.label), host.label
    )
    let node = value(app, "mesh.instance")
    XCTAssertNotNil(node.range(of: "^[0-9a-f]{64}$", options: .regularExpression), node)
    let filesBefore = Int(value(app, "mesh.fds")) ?? -1

    for _ in 0..<reloads {
      scrollTo(app, "mesh.reload").tap()
      XCTAssertTrue(element(app, "home.empty").waitForExistence(timeout: timeout))
      openMachines(app)
      waitForState(app, "needs_login")
    }

    XCTAssertEqual(value(app, "mesh.instance"), node)
    XCTAssertEqual(value(app, "mesh.opens"), "1")
    XCTAssertEqual(value(app, "mesh.modules"), String(reloads + 1))
    waitForValue(app, "mesh.live", "1")
    waitForValue(app, "mesh.waiters", "1")
    let filesAfter = Int(value(app, "mesh.fds")) ?? Int.max
    XCTAssertLessThanOrEqual(
      filesAfter, filesBefore + 2, "open files grew from \(filesBefore) to \(filesAfter)"
    )

    // Status still reaches the current runtime.
    scrollTo(app, "mesh.disconnect").tap()
    waitForState(app, "disabled")
    element(app, "mesh.enable").tap()
    waitForState(app, "needs_login")

    // Background and back: the same node, still one open, foreground again.
    XCUIDevice.shared.press(.home)
    XCTAssertTrue(
      app.wait(for: .runningBackground, timeout: 30) || app.state == .runningBackgroundSuspended
    )
    sleep(3)
    app.activate()
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
    waitForState(app, "needs_login")
    XCTAssertEqual(value(app, "mesh.instance"), node)
    XCTAssertEqual(value(app, "mesh.opens"), "1")
    waitForValue(app, "mesh.lifecycle", "foreground")
  }

  private func openMachines(_ app: XCUIApplication) {
    XCTAssertTrue(element(app, "home.settings").waitForExistence(timeout: timeout))
    element(app, "home.settings").tap()
    XCTAssertTrue(element(app, "settings.machines").waitForExistence(timeout: timeout))
    element(app, "settings.machines").tap()
  }

  private func waitForState(_ app: XCUIApplication, _ state: String) {
    waitForValue(app, "mesh.state", state)
  }

  private func waitForValue(_ app: XCUIApplication, _ identifier: String, _ expected: String) {
    let target = scrollTo(app, identifier)
    let predicate = NSPredicate(format: "label == %@", expected)
    let found = XCTNSPredicateExpectation(predicate: predicate, object: target)
    XCTAssertEqual(
      XCTWaiter().wait(for: [found], timeout: timeout), .completed,
      "\(identifier) is \(target.label), expected \(expected)"
    )
  }

  private func value(_ app: XCUIApplication, _ identifier: String) -> String {
    scrollTo(app, identifier).label
  }

  /// The element, scrolled into view (rows below the fold are not hittable).
  @discardableResult
  private func scrollTo(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
    let target = element(app, identifier)
    XCTAssertTrue(target.waitForExistence(timeout: timeout), "\(identifier) not found")
    var swipes = 0
    while !target.isHittable && swipes < 6 {
      let down = target.frame.minY > app.frame.midY
      if down { app.swipeUp() } else { app.swipeDown() }
      swipes += 1
    }
    return target
  }

  private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
    app.descendants(matching: .any)[identifier].firstMatch
  }
}
