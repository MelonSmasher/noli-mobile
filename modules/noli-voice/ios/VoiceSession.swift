import AVFoundation
import Speech
import UIKit

/// Where a session's audio comes from: the microphone in the app, a file in tests.
protocol VoiceAudioSource: AnyObject {
    /// Starts delivering buffers to `deliver`, on any thread.
    func start(deliver: @escaping (AVAudioPCMBuffer) -> Void) throws
    func stop()
}

/// A failure before audio flows; `code` is `modules/noli-voice/index.ts` `VoiceErrorCode`.
struct VoiceStartError: Error {
    let code: String
    let message: String
}

/// The microphone through an `AVAudioEngine` input tap, created per session.
final class MicrophoneSource: VoiceAudioSource {
    private(set) var engine: AVAudioEngine?

    func start(deliver: @escaping (AVAudioPCMBuffer) -> Void) throws {
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw VoiceStartError(code: "audio", message: "No microphone input is available.")
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in deliver(buffer) }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            throw VoiceStartError(code: "audio", message: error.localizedDescription)
        }
        self.engine = engine
    }

    func stop() {
        guard let engine else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        self.engine = nil
    }
}

/// The request audio goes to now: the tap appends on the audio thread while
/// the main thread starts a new segment.
private final class RequestFeed: @unchecked Sendable {
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var lastLevel = Date.distantPast

    func set(_ request: SFSpeechAudioBufferRecognitionRequest?) {
        lock.lock()
        self.request = request
        lock.unlock()
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        let request = self.request
        lock.unlock()
        request?.append(buffer)
    }

    /// True about ten times a second: when a level should be reported.
    func levelDue() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let now = Date()
        guard now.timeIntervalSince(lastLevel) >= 0.1 else { return false }
        lastLevel = now
        return true
    }
}

/// The input level of `buffer`, 0–1 (−50 dBFS and below is 0, −10 dBFS and above is 1).
func voiceLevel(_ buffer: AVAudioPCMBuffer) -> Double {
    guard let channel = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
    var sum: Float = 0
    for index in 0..<Int(buffer.frameLength) {
        let sample = channel[index]
        sum += sample * sample
    }
    let rms = sqrt(sum / Float(buffer.frameLength))
    let decibels = 20 * log10(max(rms, 1e-7))
    return Double(min(1, max(0, (decibels + 50) / 40)))
}

/// One dictation: audio into `SFSpeechAudioBufferRecognitionRequest`s, the
/// transcript out. A request the recognizer finishes on its own (a pause, or
/// the server's one-minute limit) is continued by a new one; the transcript
/// is every finished segment plus the current one.
@MainActor
final class VoiceSession {
    enum End: String {
        case stopped, cancelled, limit, interrupted, route, background, error
    }

    struct Events {
        let transcript: (_ text: String, _ final: Bool) -> Void
        let level: (_ level: Double) -> Void
        let end: (_ reason: End, _ code: String?, _ message: String?) -> Void
    }

    /// The process's one recording.
    static var current: VoiceSession?

    /// After `endAudio`, how long the final result may take before the last partial stands.
    static let finalTimeout: TimeInterval = 4

    /// The request a segment uses: partial results, punctuation, dictation, and
    /// `requiresOnDeviceRecognition` exactly as asked (never the network for an
    /// on-device session).
    static func request(onDevice: Bool) -> SFSpeechAudioBufferRecognitionRequest {
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = onDevice
        request.taskHint = .dictation
        request.addsPunctuation = true
        return request
    }

    /// The recognizer for a session, or why there is none. An on-device
    /// session for a language without on-device recognition fails here.
    static func recognizer(language: String, onDevice: Bool) throws -> SFSpeechRecognizer {
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: language)) else {
            throw VoiceStartError(code: "language_unsupported", message: "No recognizer for \(language).")
        }
        if onDevice && !recognizer.supportsOnDeviceRecognition {
            throw VoiceStartError(
                code: "on_device_unavailable", message: "\(language) cannot be recognized on this device."
            )
        }
        guard recognizer.isAvailable else {
            throw VoiceStartError(
                code: onDevice ? "recognizer" : "network", message: "Speech recognition is unavailable now."
            )
        }
        recognizer.queue = .main
        return recognizer
    }

    /// On-device whenever the recognizer can, whatever JavaScript's (possibly
    /// stale) language list said: a network session only for a language this
    /// recognizer cannot recognize on the device, and only after the user's
    /// opt-in.
    static func requiresOnDevice(requested: Bool, recognizer: SFSpeechRecognizer) -> Bool {
        requested || recognizer.supportsOnDeviceRecognition
    }

    let id: Int
    let onDevice: Bool
    var keepSessionActive: Bool
    private let recognizer: SFSpeechRecognizer
    private let source: VoiceAudioSource
    private let managesAudioSession: Bool
    private let events: Events
    private let feed = RequestFeed()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var committed = ""
    private var latest = ""
    private var ending: End?
    private var finished = false
    private var saved: VoiceAudioSession.Saved?
    private var observers: [NSObjectProtocol] = []
    private var timers: [DispatchWorkItem] = []

    init(
        id: Int,
        recognizer: SFSpeechRecognizer,
        onDevice: Bool,
        source: VoiceAudioSource,
        managesAudioSession: Bool,
        keepSessionActive: Bool,
        events: Events
    ) {
        self.id = id
        self.recognizer = recognizer
        self.onDevice = onDevice
        self.source = source
        self.managesAudioSession = managesAudioSession
        self.keepSessionActive = keepSessionActive
        self.events = events
    }

    /// The request of the current segment (tests assert its flags).
    var currentRequest: SFSpeechAudioBufferRecognitionRequest? { request }

    /// Opens the audio session and the source and starts recognizing.
    func start(maxMs: Int) throws {
        if managesAudioSession {
            do {
                saved = try VoiceAudioSession.begin()
            } catch {
                throw VoiceStartError(code: "audio", message: error.localizedDescription)
            }
        }
        beginSegment()
        let feed = self.feed
        let level = events.level
        do {
            try source.start { buffer in
                feed.append(buffer)
                guard feed.levelDue() else { return }
                let value = voiceLevel(buffer)
                DispatchQueue.main.async { level(value) }
            }
        } catch {
            teardown()
            throw error
        }
        if managesAudioSession { observeSystem() }
        schedule(after: TimeInterval(maxMs) / 1000) { [weak self] in self?.finish(.limit) }
    }

    /// Ends the audio; the recognizer's final result, if it comes, then the end.
    /// A later reason other than `stopped` (the app leaving the foreground, a
    /// call) replaces `stopped` while the final result is awaited, so the end
    /// reports it and the recording never counts as the user's own stop.
    func finish(_ reason: End) {
        guard !finished else { return }
        if let ending {
            if ending == .stopped, reason != .stopped { self.ending = reason }
            return
        }
        ending = reason
        source.stop()
        feed.set(nil)
        request?.endAudio()
        schedule(after: Self.finalTimeout) { [weak self] in self?.complete(final: false) }
    }

    /// Ends at once; nothing more is delivered but the end.
    func cancel() {
        guard !finished else { return }
        ending = .cancelled
        complete(final: false)
    }

    private func beginSegment() {
        let request = Self.request(onDevice: onDevice)
        self.request = request
        feed.set(request)
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            MainActor.assumeIsolated { self?.handle(result: result, error: error, for: request) }
        }
    }

    private func handle(
        result: SFSpeechRecognitionResult?, error: Error?, for segment: SFSpeechAudioBufferRecognitionRequest
    ) {
        guard !finished, segment === request else { return }
        if let result {
            latest = Self.join(committed, result.bestTranscription.formattedString)
            if !result.isFinal {
                events.transcript(latest, false)
            } else if ending != nil {
                complete(final: true)
            } else {
                // The recognizer closed this segment while the user still talks.
                committed = latest
                events.transcript(latest, false)
                beginSegment()
            }
            return
        }
        guard let error else { return }
        if ending != nil {
            // The text so far is in the draft already; it is not a final result.
            complete(final: false)
        } else if Self.isNoSpeech(error) {
            // Silence ended the segment; keep listening.
            committed = latest
            beginSegment()
        } else {
            let nsError = error as NSError
            voiceLog.error("recognition: \(nsError.domain, privacy: .public) \(nsError.code)")
            ending = .error
            complete(
                final: false,
                code: nsError.domain == NSURLErrorDomain ? "network" : "recognizer",
                message: "\(nsError.localizedDescription) (\(nsError.domain) \(nsError.code))"
            )
        }
    }

    /// `final` only for the recognizer's own final result: a timeout or an
    /// error leaves the partials already delivered as they are, and marks
    /// nothing final (JavaScript never auto-sends without one). Then the end.
    private func complete(final: Bool, code: String? = nil, message: String? = nil) {
        guard !finished else { return }
        finished = true
        let reason = ending ?? .stopped
        if final { events.transcript(latest, true) }
        teardown()
        events.end(reason, code, message)
    }

    private func teardown() {
        source.stop()
        feed.set(nil)
        // An unfinished task (a failed start, the final-result timeout, a
        // cancel) is cancelled before it is let go, never left running.
        task?.cancel()
        task = nil
        request?.endAudio()
        request = nil
        for timer in timers { timer.cancel() }
        timers = []
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers = []
        if let saved {
            VoiceAudioSession.end(saved, keepActive: keepSessionActive)
            self.saved = nil
        }
        if Self.current === self { Self.current = nil }
    }

    private func schedule(after seconds: TimeInterval, _ run: @escaping @MainActor () -> Void) {
        let item = DispatchWorkItem { MainActor.assumeIsolated { run() } }
        timers.append(item)
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: item)
    }

    /// Calls, Siri and other apps taking the session; a removed input device;
    /// media services resetting; the app leaving the foreground.
    private func observeSystem() {
        let center = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()
        typealias Handler = @MainActor ([AnyHashable: Any]) -> Void
        let add = { (name: Notification.Name, object: AnyObject?, run: @escaping Handler) in
            self.observers.append(center.addObserver(forName: name, object: object, queue: .main) { note in
                let info = note.userInfo ?? [:]
                MainActor.assumeIsolated { run(info) }
            })
        }
        add(AVAudioSession.interruptionNotification, session) { [weak self] info in
            if info[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue {
                self?.finish(.interrupted)
            }
        }
        add(AVAudioSession.routeChangeNotification, session) { [weak self] info in
            if info[AVAudioSessionRouteChangeReasonKey] as? UInt
                == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
                self?.finish(.route)
            }
        }
        add(AVAudioSession.mediaServicesWereResetNotification, session) { [weak self] _ in
            self?.finish(.interrupted)
        }
        if let engine = (source as? MicrophoneSource)?.engine {
            add(.AVAudioEngineConfigurationChange, engine) { [weak self] _ in self?.finish(.route) }
        }
        add(UIApplication.didEnterBackgroundNotification, nil) { [weak self] _ in self?.finish(.background) }
    }

    static func join(_ committed: String, _ segment: String) -> String {
        if committed.isEmpty { return segment }
        if segment.isEmpty { return committed }
        return committed + " " + segment
    }

    /// kAFAssistantErrorDomain 1110: no speech was detected.
    static func isNoSpeech(_ error: Error) -> Bool {
        let nsError = error as NSError
        return nsError.domain == "kAFAssistantErrorDomain" && nsError.code == 1110
    }
}
