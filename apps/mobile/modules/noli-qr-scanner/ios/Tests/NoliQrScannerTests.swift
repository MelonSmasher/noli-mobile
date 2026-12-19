import AVFoundation
import CoreImage
import XCTest

@testable import NoliQrScanner

final class NoliQrScannerTests: XCTestCase {
    private func fixture(_ name: String, _ type: String) throws -> URL {
        let url = Bundle(for: Self.self).url(forResource: name, withExtension: type)
        return try XCTUnwrap(url, "\(name).\(type) is not in the test bundle")
    }

    /// The shared fixture is Noli 0.1's pairing hint as its producer
    /// encoded it (today's hint is ASCII; this is the harder case): the
    /// UTF-8 ECI and one byte segment, with a name of
    /// repeated 意 that a Shift JIS reading would garble. Apple's QR reader
    /// must return the producer's text byte for byte. Core Image's detector
    /// here: AVCaptureMetadataOutput needs a camera and Vision's barcode
    /// request an inference context, which the simulator has neither of.
    func testApplesQrReaderReturnsThePairingHintExactly() throws {
        let expected = try String(contentsOf: fixture("pairing-hint", "txt"), encoding: .utf8)
        let image = try XCTUnwrap(CIImage(contentsOf: fixture("pairing-hint", "png")))
        let options = [CIDetectorAccuracy: CIDetectorAccuracyHigh]
        let detector = try XCTUnwrap(CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: options))
        let codes = detector.features(in: image).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
        XCTAssertEqual(codes, [expected])
        XCTAssertTrue(expected.contains("意意意意"))
    }

    /// The prompt shows only while the user hasn't answered; any answer is final on iOS.
    func testTheSystemIsAskedOnlyWhileUnanswered() async {
        var asked = 0
        for status: AVAuthorizationStatus in [.authorized, .denied, .restricted] {
            _ = await CameraAccess.request(status: status) { asked += 1; return true }
        }
        XCTAssertEqual(asked, 0)
        let granted = await CameraAccess.request(status: .notDetermined) { asked += 1; return true }
        XCTAssertEqual(granted, ["granted": true, "canAskAgain": false])
        let refused = await CameraAccess.request(status: .notDetermined) { asked += 1; return false }
        XCTAssertEqual(refused, ["granted": false, "canAskAgain": false])
        XCTAssertEqual(asked, 2)
    }

    func testTheViewfinderIsOneAccessibilityElement() {
        let view = QrScannerView(appContext: nil)
        XCTAssertTrue(view.isAccessibilityElement)
        XCTAssertTrue(view.accessibilityTraits.contains(.image))
    }

    func testAccessAnswersSeparateAskingAgainFromSettings() {
        XCTAssertEqual(CameraAccess.answer(for: .authorized), ["granted": true, "canAskAgain": false])
        XCTAssertEqual(CameraAccess.answer(for: .notDetermined), ["granted": false, "canAskAgain": true])
        XCTAssertEqual(CameraAccess.answer(for: .denied), ["granted": false, "canAskAgain": false])
        XCTAssertEqual(CameraAccess.answer(for: .restricted), ["granted": false, "canAskAgain": false])
    }

    /// Without camera access the view never starts a session (and never
    /// prompts: only requestCameraAccess does), active or not, in a window or not.
    func testWithoutCameraAccessTheViewStartsNoSession() throws {
        let before = AVCaptureDevice.authorizationStatus(for: .video)
        try XCTSkipIf(before == .authorized, "camera access is granted here")
        let view = QrScannerView(appContext: nil)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 300, height: 300))
        window.addSubview(view)
        view.setActive(true)
        XCTAssertFalse(view.isRunning)
        view.setActive(false)
        view.removeFromSuperview()
        view.setActive(true)
        XCTAssertFalse(view.isRunning)
        XCTAssertEqual(AVCaptureDevice.authorizationStatus(for: .video), before)
    }
}
