import AVFoundation
import ExpoModulesCore

/// `NoliQrScanner`: the camera permission and a QR-reading camera view for
/// pairing codes (`modules/noli-qr-scanner/src`).
public final class NoliQrScannerModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NoliQrScanner")

        // Shows the system prompt only while the user hasn't answered it; JS
        // calls this when the user taps Scan, never at launch. A promise, not
        // a Swift `async` body: Expo holds the app context until such a body
        // returns, so a reload while the prompt is up would keep the old
        // context and its modules alive.
        AsyncFunction("requestCameraAccess") { (promise: Promise) in
            Task {
                let access = await CameraAccess.request(status: AVCaptureDevice.authorizationStatus(for: .video)) {
                    await AVCaptureDevice.requestAccess(for: .video)
                }
                promise.resolve(access)
            }
        }

        View(QrScannerView.self) {
            Events("onCode", "onCameraError")

            Prop("active") { (view: QrScannerView, active: Bool) in
                view.setActive(active)
            }
        }
    }
}

/// The camera authorization as the module reports it to JavaScript.
enum CameraAccess {
    /// Asks (`ask`, the system prompt) only while the user hasn't answered.
    static func request(status: AVAuthorizationStatus, ask: () async -> Bool) async -> [String: Bool] {
        guard status == .notDetermined else { return answer(for: status) }
        let granted = await ask()
        // iOS asks once: after this answer only Settings can change it.
        return ["granted": granted, "canAskAgain": false]
    }

    static func answer(for status: AVAuthorizationStatus) -> [String: Bool] {
        switch status {
        case .authorized:
            return ["granted": true, "canAskAgain": false]
        case .notDetermined:
            return ["granted": false, "canAskAgain": true]
        default:
            // Denied, or restricted by Screen Time or a profile: only Settings helps.
            return ["granted": false, "canAskAgain": false]
        }
    }
}
