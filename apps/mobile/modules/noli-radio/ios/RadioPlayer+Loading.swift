import AVFoundation
import Foundation

/// Loading a stream, following its output, the connect timeout, the
/// visualizer's availability and the audio session.
extension RadioPlayer {
    // MARK: Loading

    func load(_ station: RadioStation, reason: StateReason) {
        generation += 1
        let loading = generation
        teardown()
        guard station.url.scheme == "https" || (allowFileURLs && station.url.isFileURL),
              station.url.user == nil, station.url.password == nil else {
            update(.failure) {
                $0.status = .error
                $0.station = station
                $0.error = "Only credential-free HTTPS streams play."
            }
            return
        }
        samples.reset()
        track = (nil, nil)
        if !commandsRegistered {
            registerRemoteCommands()
            commandsRegistered = true
        }
        // Read aloud's lock-screen controls, or turning Radio off, may have switched them off.
        enableRemoteCommands()
        activateSession()
        tapBlocked = failTap
        let stream = RadioStream(
            url: station.url, volume: gain, sampling: samples.enabled && !tapBlocked, samples: samples,
            events: outputEvents(generation: loading)
        )
        output = stream
        update(reason) {
            $0.status = .connecting
            $0.station = station
            $0.error = nil
            $0.tapError = nil
        }
        if tapBlocked { tapFailed(TapFailure.forced.description, generation: loading) }
        stream.start()
        armConnectTimer()
    }

    func outputEvents(generation loading: Int) -> (OutputEvent) -> Void {
        { [weak self] event in
            MainActor.assumeIsolated { self?.outputChanged(event, generation: loading) }
        }
    }

    func outputChanged(_ event: OutputEvent, generation loading: Int) {
        guard loading == generation else { return }
        switch event {
        case .playing:
            // Only a start the radio asked for: a late event after a pause is ignored.
            guard state.status == .connecting else { return }
            cancelConnectTimer()
            update(.play) { $0.status = .live }
        case .buffering:
            guard state.status == .live else { return }
            armConnectTimer()
            update(.buffering) { $0.status = .connecting }
        case .pausedExternally:
            pausedExternally()
        case .finished(let message):
            fail(message ?? "The stream ended.", reason: .failure, generation: loading)
        case .unsupported(let reason):
            fallBack(reason, generation: loading)
        case .dropped:
            // Resuming reconnects, as after a long pause.
            if state.status == .paused { pausedAt = .distantPast }
        }
    }

    /// Paused outside our controls (the system, an interruption): an
    /// interruption's end with shouldResume may continue it.
    func pausedExternally() {
        let current = state.status
        guard current == .live || current == .connecting else { return }
        interruptedWhilePlaying = true
        pausedAt = Date()
        cancelConnectTimer()
        update(.interruption) { $0.status = .paused }
    }

    /// A stream the radio cannot read (Ogg Vorbis, HLS, other containers) fails. AVPlayer is no
    /// fallback: it would send the app's shared cookies, which the radio promises never to send.
    func fallBack(_ reason: String, generation loading: Int) {
        radioLog.info("stream format unsupported: \(reason, privacy: .public)")
        fail("This station's stream format is not supported.", reason: .failure, generation: loading)
    }

    func fail(_ message: String, reason: StateReason, generation loading: Int) {
        guard loading == generation else { return }
        generation += 1
        teardown()
        update(reason) {
            $0.status = .error
            $0.error = message
        }
        deactivateSession()
    }

    func teardown() {
        cancelConnectTimer()
        output?.close()
        output = nil
        pausedAt = nil
        interruptedWhilePlaying = false
    }

    func armConnectTimer() {
        cancelConnectTimer()
        let loading = generation
        connectTimer = Timer.scheduledTimer(withTimeInterval: Self.connectTimeout, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.state.status == .connecting else { return }
                self.fail("The stream did not start within 15 seconds.", reason: .timeout, generation: loading)
            }
        }
    }

    func cancelConnectTimer() {
        connectTimer?.invalidate()
        connectTimer = nil
    }

    // MARK: Visualizer

    /// Copies PCM only while a trace is on screen (JavaScript's sampling lease).
    func setSampling(_ enabled: Bool) {
        samples.enabled = enabled
        output?.setSampling(enabled && !tapBlocked)
    }

    func tapFailed(_ reason: String, generation loading: Int) {
        guard loading == generation else { return }
        radioLog.error("visualizer unavailable: \(reason, privacy: .public)")
        update(.failure) { $0.tapError = reason }
    }

    // MARK: Session

    func activateSession() {
        let session = AVAudioSession.sharedInstance()
        // Read aloud's end switches the shared commands off; a resume needs them as much as a load.
        enableRemoteCommands()
        do {
            // Dictation records in playAndRecord, which also plays; replacing it would cut the
            // microphone. Any other category (read aloud's, or a reset one) goes back to playback.
            let mixable = session.categoryOptions.contains(.mixWithOthers)
            if session.category != .playAndRecord && (session.category != .playback || mixable) {
                try session.setCategory(.playback, mode: .default, options: [])
            }
            try session.setActive(true)
            sessionReady = true
        } catch {
            radioLog.error("audio session: \(error.localizedDescription, privacy: .public)")
        }
    }

    func deactivateSession() {
        // Only a session the radio activated, once: read aloud may be playing in it now.
        guard sessionReady else { return }
        sessionReady = false
        // Dictation is recording in the shared session; it deactivates it when it ends.
        if AVAudioSession.sharedInstance().category == .playAndRecord { return }
        do {
            try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        } catch {
            radioLog.error("audio session deactivate: \(error.localizedDescription, privacy: .public)")
        }
    }

    func resetSession() {
        sessionReady = false
    }
}
