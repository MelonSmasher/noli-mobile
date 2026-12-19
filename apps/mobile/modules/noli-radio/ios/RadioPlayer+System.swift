import AVFoundation
import MediaPlayer

/// Lock screen, Control Center and headset commands the radio answers.
enum RemoteCommand: String, CaseIterable {
    case play, pause, togglePlayPause, nextTrack, stop
}

extension RadioPlayer {
    // MARK: Now Playing and remote commands

    /// Station name, provider and, when known, the track and artist; a live
    /// stream (no duration, no seeking) whose elapsed time advances while playing.
    func updateNowPlaying() {
        let center = MPNowPlayingInfoCenter.default()
        let current = state
        guard let station = current.station, current.status != .stopped else {
            // Clear only what the radio wrote: read aloud shares the Now Playing centre.
            if ownsNowPlaying {
                center.nowPlayingInfo = nil
                ownsNowPlaying = false
            }
            return
        }
        ownsNowPlaying = true
        let live = current.status == .live
        center.nowPlayingInfo = [
            MPMediaItemPropertyTitle: track.title ?? station.name,
            MPMediaItemPropertyArtist: track.artist ?? station.provider ?? "Noli Radio",
            MPMediaItemPropertyAlbumTitle: station.name,
            MPNowPlayingInfoPropertyIsLiveStream: true,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
            MPNowPlayingInfoPropertyPlaybackRate: live ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: output?.elapsed ?? 0
        ]
    }

    func registerRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        let commands: [(MPRemoteCommand, RemoteCommand)] = [
            (center.playCommand, .play),
            (center.pauseCommand, .pause),
            (center.togglePlayPauseCommand, .togglePlayPause),
            (center.nextTrackCommand, .nextTrack),
            (center.stopCommand, .stop)
        ]
        for (command, action) in commands {
            command.isEnabled = true
            command.addTarget { _ in
                MainActor.assumeIsolated { RadioPlayer.shared.handle(action) }
            }
        }
        // A live stream: nothing to seek or skip within.
        for command in [
            center.previousTrackCommand, center.skipForwardCommand, center.skipBackwardCommand,
            center.seekForwardCommand, center.seekBackwardCommand, center.changePlaybackPositionCommand
        ] {
            command.isEnabled = false
        }
    }

    func enableRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        for command in [
            center.playCommand, center.pauseCommand, center.togglePlayPauseCommand,
            center.nextTrackCommand, center.stopCommand
        ] {
            command.isEnabled = true
        }
    }

    /// What a remote command does; the targets registered above call this.
    @discardableResult
    func handle(_ command: RemoteCommand) -> MPRemoteCommandHandlerStatus {
        // A stopped radio answers nothing: read aloud shares the command centre.
        guard state.station != nil, state.status != .stopped else { return .noActionableNowPlayingItem }
        switch command {
        case .play:
            resume(reason: .remote)
        case .pause:
            pause(reason: .remote)
        case .togglePlayPause:
            let status = state.status
            if status == .live || status == .connecting {
                pause(reason: .remote)
            } else {
                resume(reason: .remote)
            }
        case .nextTrack:
            next(reason: .remote)
        case .stop:
            stop(reason: .remote)
        }
        return .success
    }

    // MARK: Interruptions and route changes

    func observeSession() {
        let center = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()
        center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { note in
            let info = note.userInfo ?? [:]
            MainActor.assumeIsolated { RadioPlayer.shared.handleInterruption(info) }
        }
        center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { note in
            let info = note.userInfo ?? [:]
            MainActor.assumeIsolated { RadioPlayer.shared.handleRouteChange(info) }
        }
        center.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main
        ) { _ in
            MainActor.assumeIsolated { RadioPlayer.shared.handleMediaServicesReset() }
        }
    }

    /// Began: a playing stream pauses. Ended with `shouldResume`: it resumes.
    func handleInterruption(_ info: [AnyHashable: Any]) {
        guard let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        switch type {
        case .began:
            // A notification delivered after the app was suspended is stale.
            if info[AVAudioSessionInterruptionReasonKey] as? UInt
                == AVAudioSession.InterruptionReason.appWasSuspended.rawValue {
                return
            }
            let status = state.status
            let playing = status == .live || status == .connecting
            if playing || (status == .paused && interruptedWhilePlaying) {
                pause(reason: .interruption)
                interruptedWhilePlaying = true
            }
        case .ended:
            let options = AVAudioSession.InterruptionOptions(
                rawValue: info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            )
            let resume = interruptedWhilePlaying && options.contains(.shouldResume)
            interruptedWhilePlaying = false
            if resume { self.resume(reason: .interruption) }
        @unknown default:
            break
        }
    }

    /// Every route change is reported; headphones unplugged pause the stream.
    func handleRouteChange(_ info: [AnyHashable: Any]) {
        let raw = info[AVAudioSessionRouteChangeReasonKey] as? UInt ?? 0
        let reason = AVAudioSession.RouteChangeReason(rawValue: raw) ?? .unknown
        let output = AVAudioSession.sharedInstance().currentRoute.outputs.first?.portType.rawValue ?? "none"
        publishRoute(reason: Self.name(of: reason), output: output)
        if reason == .oldDeviceUnavailable {
            pause(reason: .noisy)
            // The output may already have paused itself; either way this pause is final.
            interruptedWhilePlaying = false
        }
    }

    func handleMediaServicesReset() {
        resetSession()
        let current = state
        if current.status == .live || current.status == .connecting, let station = current.station {
            play(station, queue: queue, gain: gain, reason: .interruption)
        }
    }

    static func name(of reason: AVAudioSession.RouteChangeReason) -> String {
        switch reason {
        case .newDeviceAvailable: return "newDeviceAvailable"
        case .oldDeviceUnavailable: return "oldDeviceUnavailable"
        case .categoryChange: return "categoryChange"
        case .override: return "override"
        case .wakeFromSleep: return "wakeFromSleep"
        case .noSuitableRouteForCategory: return "noSuitableRouteForCategory"
        case .routeConfigurationChange: return "routeConfigurationChange"
        case .unknown: return "unknown"
        @unknown default: return "unknown"
        }
    }
}
