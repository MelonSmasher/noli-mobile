import AVFoundation
import ExpoModulesCore

/// A camera preview that reads QR codes with
/// AVCaptureMetadataOutput: Apple's on-device reader, no third-party code.
/// It runs only while `active`, in a window, with camera access; it stops
/// reading after the first code until it is activated again. iOS pauses the
/// session in the background. Frames never leave the device.
final class QrScannerView: ExpoView, AVCaptureMetadataOutputObjectsDelegate {
    let onCode = EventDispatcher()
    let onCameraError = EventDispatcher()

    private let session = AVCaptureSession()
    /// startRunning and configuration block; they never run on the main thread.
    private let sessionQueue = DispatchQueue(label: "codes.noli.mobile.qrscanner.session")
    private let previewLayer: AVCaptureVideoPreviewLayer
    /// Session queue only.
    private var configured = false
    /// Main thread only.
    private var active = false
    private var reading = false

    required init(appContext: AppContext? = nil) {
        previewLayer = AVCaptureVideoPreviewLayer(session: session)
        super.init(appContext: appContext)
        previewLayer.videoGravity = .resizeAspectFill
        layer.addSublayer(previewLayer)
        clipsToBounds = true
        // One element VoiceOver can reach; React Native sets its label.
        isAccessibilityElement = true
        accessibilityTraits = .image
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        previewLayer.frame = bounds
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            stop()
        } else if active {
            start()
        }
    }

    func setActive(_ value: Bool) {
        guard value != active else { return }
        active = value
        if value, window != nil {
            start()
        } else if !value {
            stop()
        }
    }

    /// Whether the camera session is running, for tests.
    var isRunning: Bool { sessionQueue.sync { session.isRunning } }

    private func start() {
        guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
            fail("Camera access is off for Noli.")
            return
        }
        reading = true
        sessionQueue.async { [weak self] in
            guard let self else { return }
            if !self.configured {
                if let problem = self.configure() {
                    DispatchQueue.main.async { self.fail(problem) }
                    return
                }
                self.configured = true
            }
            if !self.session.isRunning { self.session.startRunning() }
        }
    }

    private func stop() {
        reading = false
        sessionQueue.async { [session] in
            if session.isRunning { session.stopRunning() }
        }
    }

    /// Adds the camera and a QR-only metadata output; returns why it couldn't.
    private func configure() -> String? {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
            ?? AVCaptureDevice.default(for: .video)
        else { return "This device has no camera." }
        session.beginConfiguration()
        defer { session.commitConfiguration() }
        do {
            let input = try AVCaptureDeviceInput(device: device)
            guard session.canAddInput(input) else { return "The camera is in use by another app." }
            session.addInput(input)
        } catch {
            return "The camera couldn't start: \(error.localizedDescription)"
        }
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return "The camera couldn't start." }
        session.addOutput(output)
        guard output.availableMetadataObjectTypes.contains(.qr) else { return "This camera can't read QR codes." }
        output.metadataObjectTypes = [.qr]
        output.setMetadataObjectsDelegate(self, queue: .main)
        return nil
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard active, reading else { return }
        for case let code as AVMetadataMachineReadableCodeObject in metadataObjects where code.type == .qr {
            guard let text = code.stringValue else { continue }
            reading = false
            onCode(["data": text])
            return
        }
    }

    private func fail(_ message: String) {
        onCameraError(["message": message])
    }
}
