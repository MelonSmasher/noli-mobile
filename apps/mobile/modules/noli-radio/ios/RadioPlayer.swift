import AVFoundation
import Foundation
import MediaPlayer
import os

/// A station as the engine plays and shows it.
struct RadioStation: Equatable {
    let id: String
    let name: String
    let url: URL
    let provider: String?

    func same(as other: RadioStation) -> Bool { id == other.id || url == other.url }
}

enum RadioStatus: String {
    case stopped, connecting, live, paused, error
}

/// Why the state changed (the `reason` of JavaScript's `onState`).
enum StateReason: String {
    case play, pause, stop, remote, interruption, focus, noisy, buffering, failure, timeout
}

struct RadioState: Equatable {
    var status: RadioStatus = .stopped
    var station: RadioStation?
    var error: String?
    var tapError: String?
}

let radioLog = Logger(subsystem: "codes.noli.mobile", category: "radio")

/// The process's one radio player. Controls on the main
/// thread drive one `RadioOutput` per loaded stream (`RadioStream`); the
/// published state and the
/// tapped samples can be read from any thread. It outlives JavaScript reloads:
/// a new module instance finds it as it was.
@MainActor
final class RadioPlayer {
    static let shared = RadioPlayer()

    /// A stream that has not started (or restarted after a stall) within this is a failure (desktop: 15 s).
    static let connectTimeout: TimeInterval = 15
    /// A pause longer than this reconnects on resume instead of playing stale buffered audio.
    static let staleAfter: TimeInterval = 30

    nonisolated let samples = RadioSamples()
    private let stateLock = NSLock()
    private nonisolated(unsafe) var published = RadioState()
    nonisolated var state: RadioState { stateLock.withLock { published } }

    private var stateObservers: [UUID: (RadioState, StateReason) -> Void] = [:]
    private var routeObservers: [UUID: (String, String) -> Void] = [:]

    /// Hosted tests play generated local files; the app plays HTTPS only.
    var allowFileURLs = false

    var output: RadioOutput?
    var queue: [RadioStation] = []
    var gain: Float = 0.25
    var track: (title: String?, artist: String?) = (nil, nil)
    var pausedAt: Date?
    var connectTimer: Timer?
    var heartbeatTimer: Timer?
    var heartbeatEnabled = false
    var failTap = false
    /// `failTap` as it was when the current stream loaded.
    var tapBlocked = false
    var interruptedWhilePlaying = false
    /// Advances with every load and stop, so late callbacks of an old item are ignored.
    var generation = 0
    /// The radio activated the shared session and has not deactivated it.
    var sessionReady = false
    /// The Now Playing centre shows the radio (read aloud's is left alone).
    var ownsNowPlaying = false
    /// Lock-screen commands are registered on the first play, never while the radio is unused.
    var commandsRegistered = false

    private init() {
        observeSession()
    }

    // MARK: Observers

    func addObserver(
        state: @escaping (RadioState, StateReason) -> Void,
        route: @escaping (String, String) -> Void
    ) -> UUID {
        let token = UUID()
        stateObservers[token] = state
        routeObservers[token] = route
        return token
    }

    func removeObserver(_ token: UUID) {
        stateObservers[token] = nil
        routeObservers[token] = nil
    }

    func publishRoute(reason: String, output: String) {
        radioLog.info("route change reason=\(reason, privacy: .public) output=\(output, privacy: .public)")
        for observer in routeObservers.values { observer(reason, output) }
    }

    func update(_ reason: StateReason, _ change: (inout RadioState) -> Void) {
        let next: RadioState = stateLock.withLock {
            change(&published)
            return published
        }
        radioLog.info(
            "state \(next.status.rawValue, privacy: .public) reason=\(reason.rawValue, privacy: .public)"
        )
        updateNowPlaying()
        for observer in stateObservers.values { observer(next, reason) }
    }

    // MARK: Controls

    func play(_ station: RadioStation, queue: [RadioStation], gain: Float, reason: StateReason = .play) {
        self.queue = queue
        self.gain = min(1, max(0, gain))
        load(station, reason: reason)
    }

    func pause(reason: StateReason = .pause) {
        let status = state.status
        guard status == .live || status == .connecting, let output else { return }
        interruptedWhilePlaying = false
        output.pause()
        pausedAt = Date()
        cancelConnectTimer()
        update(reason) { $0.status = .paused }
    }

    /// Continues a paused stream, or reconnects (after 30 s paused, a failure or a stop).
    func resume(reason: StateReason = .play) {
        guard let station = state.station else { return }
        let status = state.status
        if status == .live || status == .connecting { return }
        if status == .paused, let output, let pausedAt, Date().timeIntervalSince(pausedAt) < Self.staleAfter {
            activateSession()
            self.pausedAt = nil
            output.play()
            armConnectTimer()
            update(reason) { $0.status = .connecting }
        } else {
            load(station, reason: reason)
        }
    }

    func stop(reason: StateReason = .stop) {
        generation += 1
        teardown()
        update(reason) {
            $0.status = .stopped
            $0.error = nil
        }
        deactivateSession()
    }

    /// Radio turned off: stop, and forget the station and queue, so neither the lock screen nor a
    /// headset can start a stream until JavaScript plays again.
    func disable() {
        // A stopped radio holds no session or Now Playing; leave read aloud's alone. The command
        // centre is shared with read aloud too: with no station, `handle` answers nothing.
        if state.status != .stopped { stop() }
        queue = []
        update(.stop) { $0.station = nil }
    }

    /// The station after the current one in the queue, as remote Next plays it.
    func next(reason: StateReason = .play) {
        guard !queue.isEmpty else { return }
        let index = state.station.flatMap { current in queue.firstIndex { $0.same(as: current) } }
        load(queue[((index ?? -1) + 1) % queue.count], reason: reason)
    }

    func setQueue(_ queue: [RadioStation]) {
        self.queue = queue
    }

    func setGain(_ gain: Float) {
        self.gain = min(1, max(0, gain))
        output?.setVolume(self.gain)
    }

    func setTrack(title: String?, artist: String?) {
        track = (title, artist)
        updateNowPlaying()
    }

    func setDiagnostics(heartbeat: Bool, failTap: Bool) {
        heartbeatEnabled = heartbeat
        self.failTap = failTap
        heartbeatTimer?.invalidate()
        heartbeatTimer = nil
        guard heartbeat else { return }
        // A development build's proof of uninterrupted background playback:
        // one line a second while live (`log stream --predicate 'subsystem == "codes.noli.mobile"'`).
        heartbeatTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
            MainActor.assumeIsolated {
                let player = RadioPlayer.shared
                guard player.state.status == .live else { return }
                let position = player.output?.elapsed ?? 0
                let id = player.state.station?.id ?? ""
                radioLog.info(
                    "heartbeat status=live station=\(id, privacy: .public) position=\(position, privacy: .public)"
                )
            }
        }
    }
}
