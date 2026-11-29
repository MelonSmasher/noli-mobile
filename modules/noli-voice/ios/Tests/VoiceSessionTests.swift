import AVFoundation
import Speech
import XCTest
@testable import NoliVoice

/// Audio from a file, delivered as fast as it decodes (the recognizer takes
/// buffers ahead of real time).
private final class FileSource: VoiceAudioSource {
    private let url: URL
    private(set) var stopped = false

    init(url: URL) {
        self.url = url
    }

    func start(deliver: @escaping (AVAudioPCMBuffer) -> Void) throws {
        let file = try AVAudioFile(forReading: url)
        while file.framePosition < file.length {
            guard let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 4096) else { return }
            try file.read(into: buffer)
            if buffer.frameLength == 0 { break }
            deliver(buffer)
        }
    }

    func stop() {
        stopped = true
    }
}

@MainActor
private final class Recorder {
    var transcripts: [(String, Bool)] = []
    var ends: [(VoiceSession.End, String?)] = []
    var messages: [String] = []

    var events: VoiceSession.Events {
        VoiceSession.Events(
            transcript: { [weak self] text, final in self?.transcripts.append((text, final)) },
            level: { _ in },
            end: { [weak self] reason, code, message in
                self?.ends.append((reason, code))
                if let message { self?.messages.append(message) }
            }
        )
    }
}

/// The Speech framework requests dictation makes, the audio
/// session it borrows from the radio, and recognition on the device.
@MainActor
final class VoiceSessionTests: XCTestCase {
    private var sample: URL {
        get throws {
            try XCTUnwrap(Bundle(for: Self.self).url(forResource: "dictation-sample", withExtension: "m4a"))
        }
    }

    private func onDeviceLocale() throws -> Locale {
        let english = Locale(identifier: "en-US")
        guard SFSpeechRecognizer(locale: english)?.supportsOnDeviceRecognition == true else {
            throw XCTSkip("This simulator has no on-device recognition for en-US")
        }
        return english
    }

    /// Simulator recognition-service failures that are the environment, not
    /// this code: the simulator lists on-device support but its local speech
    /// service cannot load the model. Matched by exact domain and code.
    /// Only errors observed on this project's simulators are listed
    /// (kLSRErrorDomain 300, "Failed to initialize recognizer", iOS 27.0).
    static let simulatorEnvironmentErrors: Set<String> = ["kLSRErrorDomain 300"]

    /// On a simulator only, asks the Speech framework directly (not
    /// VoiceSession, the code under test) to recognize the sample on the
    /// device, and skips with the framework's own error when it is one of the
    /// known simulator-environment failures. On a device this never skips, and
    /// any other error lets the tests run and fail.
    private func requireWorkingRecognizer(_ locale: Locale) async throws {
        #if targetEnvironment(simulator)
        if let reason = Self.recognizerProblem { throw XCTSkip(reason) }
        if Self.recognizerChecked { return }
        Self.recognizerChecked = true
        let recognizer = try XCTUnwrap(SFSpeechRecognizer(locale: locale))
        let request = SFSpeechURLRecognitionRequest(url: try sample)
        request.requiresOnDeviceRecognition = true
        let failure: NSError? = await withCheckedContinuation { continuation in
            var resumed = false
            recognizer.recognitionTask(with: request) { result, error in
                guard !resumed, result?.isFinal == true || error != nil else { return }
                resumed = true
                continuation.resume(returning: error as NSError?)
            }
        }
        guard let failure else { return }
        let key = "\(failure.domain) \(failure.code)"
        guard Self.simulatorEnvironmentErrors.contains(key) else { return }
        let reason = "This simulator's speech service fails (\(key)): \(failure.localizedDescription)"
        Self.recognizerProblem = reason
        throw XCTSkip(reason)
        #endif
    }

    private static var recognizerChecked = false
    private static var recognizerProblem: String?

    private func waitUntil(_ what: String, timeout: TimeInterval = 30, _ done: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !done() {
            guard Date() < deadline else { return XCTFail("timed out waiting for \(what)") }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    // MARK: Requests (on-device sessions never reach the network)

    func testOnDeviceRequestRequiresOnDeviceRecognition() {
        let request = VoiceSession.request(onDevice: true)
        XCTAssertTrue(request.requiresOnDeviceRecognition)
        XCTAssertTrue(request.shouldReportPartialResults)
        XCTAssertEqual(request.taskHint, .dictation)
    }

    func testNetworkRequestIsOnlyMadeWhenAsked() {
        XCTAssertFalse(VoiceSession.request(onDevice: false).requiresOnDeviceRecognition)
    }

    func testOnDeviceSessionRefusesALanguageWithoutOnDeviceRecognition() throws {
        let networkOnly = SFSpeechRecognizer.supportedLocales().first {
            SFSpeechRecognizer(locale: $0)?.supportsOnDeviceRecognition == false
        }
        guard let locale = networkOnly else {
            throw XCTSkip("Every language on this simulator has on-device recognition")
        }
        XCTAssertThrowsError(
            try VoiceSession.recognizer(language: locale.identifier(.bcp47), onDevice: true)
        ) { error in
            XCTAssertEqual((error as? VoiceStartError)?.code, "on_device_unavailable")
        }
    }

    func testEverySegmentOfAnOnDeviceSessionRequiresOnDeviceRecognition() throws {
        let locale = try onDeviceLocale()
        let recorder = Recorder()
        let session = VoiceSession(
            id: 1,
            recognizer: try VoiceSession.recognizer(language: locale.identifier(.bcp47), onDevice: true),
            onDevice: true,
            source: FileSource(url: try sample),
            managesAudioSession: false,
            keepSessionActive: false,
            events: recorder.events
        )
        try session.start(maxMs: 120_000)
        XCTAssertEqual(session.currentRequest?.requiresOnDeviceRecognition, true)
        session.cancel()
    }

    // MARK: Recognition on the device

    func testDictationProducesTextOnTheDevice() async throws {
        let locale = try onDeviceLocale()
        guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
            throw XCTSkip("Speech recognition is not authorized for the test host")
        }
        try await requireWorkingRecognizer(locale)
        let recorder = Recorder()
        let source = FileSource(url: try sample)
        let session = VoiceSession(
            id: 2,
            recognizer: try VoiceSession.recognizer(language: locale.identifier(.bcp47), onDevice: true),
            onDevice: true,
            source: source,
            managesAudioSession: false,
            keepSessionActive: false,
            events: recorder.events
        )
        try session.start(maxMs: 120_000)
        try await waitUntil("a partial transcript") { !recorder.transcripts.isEmpty }
        session.finish(.stopped)
        try await waitUntil("the end") { !recorder.ends.isEmpty }
        XCTAssertEqual(recorder.ends.first?.0, .stopped)
        let final = try XCTUnwrap(recorder.transcripts.last)
        XCTAssertTrue(final.1, "the last transcript is the final one")
        XCTAssertTrue(final.0.lowercased().contains("settings"), "transcript: \(final.0)")
        XCTAssertTrue(source.stopped)
    }

    func testCancelDeliversNoTextAfterwards() async throws {
        let locale = try onDeviceLocale()
        let recorder = Recorder()
        let session = VoiceSession(
            id: 3,
            recognizer: try VoiceSession.recognizer(language: locale.identifier(.bcp47), onDevice: true),
            onDevice: true,
            source: FileSource(url: try sample),
            managesAudioSession: false,
            keepSessionActive: false,
            events: recorder.events
        )
        try session.start(maxMs: 120_000)
        session.cancel()
        let delivered = recorder.transcripts.count
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertEqual(recorder.ends.map(\.0), [.cancelled])
        XCTAssertEqual(recorder.transcripts.count, delivered)
    }

    func testTheLimitEndsTheRecordingWithItsText() async throws {
        let locale = try onDeviceLocale()
        try await requireWorkingRecognizer(locale)
        let recorder = Recorder()
        let session = VoiceSession(
            id: 4,
            recognizer: try VoiceSession.recognizer(language: locale.identifier(.bcp47), onDevice: true),
            onDevice: true,
            source: FileSource(url: try sample),
            managesAudioSession: false,
            keepSessionActive: false,
            events: recorder.events
        )
        try session.start(maxMs: 200)
        try await waitUntil("the end", timeout: VoiceSession.finalTimeout + 5) { !recorder.ends.isEmpty }
        XCTAssertEqual(recorder.ends.first?.0, .limit)
    }

    // MARK: The audio session the radio shares

    func testARadioStartedDuringDictationGetsPlaybackBack() throws {
        let audio = AVAudioSession.sharedInstance()
        try audio.setCategory(.soloAmbient)
        let saved = try VoiceAudioSession.begin()
        // The radio started meanwhile (it keeps playAndRecord); it plays on afterwards.
        VoiceAudioSession.end(saved, keepActive: true)
        XCTAssertEqual(audio.category, .playback)
        try audio.setCategory(.soloAmbient)
        let again = try VoiceAudioSession.begin()
        VoiceAudioSession.end(again, keepActive: false)
        XCTAssertEqual(audio.category, .soloAmbient)
    }

    func testOnDeviceIsRequiredWheneverTheRecognizerSupportsIt() throws {
        let locale = try onDeviceLocale()
        let recognizer = try XCTUnwrap(SFSpeechRecognizer(locale: locale))
        // JavaScript's list said network-only (stale); the recognizer can do it here.
        XCTAssertTrue(VoiceSession.requiresOnDevice(requested: false, recognizer: recognizer))
        XCTAssertTrue(VoiceSession.requiresOnDevice(requested: true, recognizer: recognizer))
    }

    /// Silence: the recognizer has no final result to give, so stopping ends
    /// without any transcript marked final (JavaScript never auto-sends it).
    func testAStopWithoutAFinalResultMarksNothingFinal() async throws {
        let locale = try onDeviceLocale()
        guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
            throw XCTSkip("Speech recognition is not authorized for the test host")
        }
        let recorder = Recorder()
        let session = VoiceSession(
            id: 6,
            recognizer: try VoiceSession.recognizer(language: locale.identifier(.bcp47), onDevice: true),
            onDevice: true,
            source: FileSource(url: try silence()),
            managesAudioSession: false,
            keepSessionActive: false,
            events: recorder.events
        )
        try session.start(maxMs: 120_000)
        session.finish(.stopped)
        try await waitUntil("the end", timeout: VoiceSession.finalTimeout + 5) { !recorder.ends.isEmpty }
        XCTAssertFalse(recorder.transcripts.contains { $0.1 }, "transcripts: \(recorder.transcripts)")
    }

    func testBackgroundWhileAwaitingTheFinalResultIsReportedAsBackground() async throws {
        let locale = try onDeviceLocale()
        let recorder = Recorder()
        let session = VoiceSession(
            id: 7,
            recognizer: try VoiceSession.recognizer(language: locale.identifier(.bcp47), onDevice: true),
            onDevice: true,
            source: FileSource(url: try silence()),
            managesAudioSession: false,
            keepSessionActive: false,
            events: recorder.events
        )
        try session.start(maxMs: 120_000)
        session.finish(.stopped)
        session.finish(.background)
        try await waitUntil("the end", timeout: VoiceSession.finalTimeout + 5) { !recorder.ends.isEmpty }
        XCTAssertEqual(recorder.ends.first?.0, .background)
    }

    /// One second of silence at 16 kHz, written for the test.
    private func silence() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("noli-voice-silence.caf")
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1))
        let file = try AVAudioFile(forWriting: url, settings: format.settings)
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 16_000))
        buffer.frameLength = 16_000
        try file.write(from: buffer)
        return url
    }

    func testRecordingBorrowsTheSessionAndRestoresTheRadiosCategory() throws {
        let audio = AVAudioSession.sharedInstance()
        try audio.setCategory(.playback, mode: .default, options: [])
        let saved = try VoiceAudioSession.begin()
        XCTAssertEqual(audio.category, .playAndRecord)
        XCTAssertTrue(audio.categoryOptions.contains(.duckOthers))
        XCTAssertTrue(audio.categoryOptions.contains(.defaultToSpeaker))
        VoiceAudioSession.end(saved, keepActive: true)
        XCTAssertEqual(audio.category, .playback)
        XCTAssertEqual(audio.mode, .default)
        XCTAssertEqual(audio.categoryOptions, [])
    }

    func testAnInterruptionEndsTheRecordingAsInterrupted() async throws {
        let locale = try onDeviceLocale()
        let recorder = Recorder()
        let session = VoiceSession(
            id: 5,
            recognizer: try VoiceSession.recognizer(language: locale.identifier(.bcp47), onDevice: true),
            onDevice: true,
            source: FileSource(url: try sample),
            managesAudioSession: true,
            keepSessionActive: false,
            events: recorder.events
        )
        try session.start(maxMs: 120_000)
        NotificationCenter.default.post(
            name: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance(),
            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]
        )
        try await waitUntil("the end", timeout: VoiceSession.finalTimeout + 5) { !recorder.ends.isEmpty }
        XCTAssertEqual(recorder.ends.first?.0, .interrupted)
        XCTAssertNotEqual(AVAudioSession.sharedInstance().category, .playAndRecord)
    }
}
