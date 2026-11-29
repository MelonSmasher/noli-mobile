import XCTest

/// The smoke flow shared with e2e/smoke.yaml: cold launch, Home's empty
/// state, Settings, About (variant, version, native fingerprint, contracts
/// version, source commit and client schema SHA-256), licences.
final class NoliSmokeUITests: XCTestCase {
  private let timeout: TimeInterval = 60

  override func setUp() {
    super.setUp()
    continueAfterFailure = false
  }

  func testColdLaunchToLicences() {
    let app = XCUIApplication()
    app.terminate()
    app.launch()

    XCTAssertTrue(element(app, "home.empty").waitForExistence(timeout: timeout))
    XCTAssertTrue(app.staticTexts["No machines paired"].exists)

    element(app, "home.settings").tap()
    XCTAssertTrue(element(app, "settings.about").waitForExistence(timeout: timeout))
    element(app, "settings.about").tap()

    let variant = element(app, "about.variant")
    XCTAssertTrue(variant.waitForExistence(timeout: timeout))
    XCTAssertTrue(["development", "preview", "production"].contains(variant.label), variant.label)
    XCTAssertFalse(element(app, "about.version").label.isEmpty)
    let fingerprint = element(app, "about.fingerprint").label
    XCTAssertNotNil(
      fingerprint.range(of: "^[0-9a-f]{40,64}$", options: .regularExpression),
      "native fingerprint not embedded: \(fingerprint)"
    )
    let contractRows = [
      ("about.contracts.version", "^[0-9]+\\.[0-9]+\\.[0-9]+$"),
      ("about.contracts.commit", "^[0-9a-f]{40}$"),
      ("about.contracts.schema", "^[0-9a-f]{64}$")
    ]
    for (identifier, pattern) in contractRows {
      let label = element(app, identifier).label
      XCTAssertNotNil(
        label.range(of: pattern, options: .regularExpression),
        "\(identifier): \(label)"
      )
    }

    element(app, "about.licences").tap()
    let firstEntry = app.descendants(matching: .any)
      .matching(NSPredicate(format: "identifier BEGINSWITH %@", "licences.item."))
      .firstMatch
    XCTAssertTrue(firstEntry.waitForExistence(timeout: timeout))
    firstEntry.tap()
    XCTAssertTrue(element(app, "licence.text").waitForExistence(timeout: timeout))
  }

  private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
    app.descendants(matching: .any)[identifier].firstMatch
  }
}
