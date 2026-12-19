import AVFoundation

/// AVPlayer for the streams the radio's decoder cannot read (Ogg, for one:
/// Radio Paradise's FLAC mix). It plays them as before; their visualizer is
/// unavailable, because AVPlayer's tap never sees a progressive stream's PCM.
@MainActor
final class RadioFallbackPlayer: RadioOutput {
    let player: AVPlayer
    private let events: (OutputEvent) -> Void
    private var observations: [NSKeyValueObservation] = []
    private var itemObservers: [NSObjectProtocol] = []

    init(url: URL, volume: Float, events: @escaping (OutputEvent) -> Void) {
        // An empty cookie list: AVFoundation would otherwise send the shared store's cookies.
        let asset = AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: [HTTPCookie]()])
        let item = AVPlayerItem(asset: asset)
        player = AVPlayer(playerItem: item)
        player.volume = volume
        self.events = events
        observe(item)
        player.play()
    }

    private func observe(_ item: AVPlayerItem) {
        observations = [
            player.observe(\.timeControlStatus, options: [.new]) { [weak self] player, _ in
                let status = player.timeControlStatus
                Task { @MainActor in self?.timeControlChanged(status) }
            },
            item.observe(\.status, options: [.new]) { [weak self] item, _ in
                guard item.status == .failed else { return }
                let message = item.error?.localizedDescription ?? "The stream could not be played."
                Task { @MainActor in self?.events(.finished(message)) }
            }
        ]
        let center = NotificationCenter.default
        itemObservers = [
            center.addObserver(
                forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: item, queue: .main
            ) { [weak self] note in
                let error = note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
                let message = error?.localizedDescription ?? "The stream stopped."
                MainActor.assumeIsolated { self?.events(.finished(message)) }
            },
            center.addObserver(
                forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.events(.finished(nil)) }
            }
        ]
    }

    private func timeControlChanged(_ status: AVPlayer.TimeControlStatus) {
        switch status {
        case .playing: events(.playing)
        case .waitingToPlayAtSpecifiedRate: events(.buffering)
        case .paused: events(.pausedExternally)
        @unknown default: break
        }
    }

    func play() { player.play() }
    func pause() { player.pause() }

    func close() {
        observations.forEach { $0.invalidate() }
        observations = []
        itemObservers.forEach { NotificationCenter.default.removeObserver($0) }
        itemObservers = []
        player.pause()
        player.replaceCurrentItem(with: nil)
    }

    func setVolume(_ volume: Float) { player.volume = volume }
    func setSampling(_ enabled: Bool) {}
    var elapsed: Double { player.currentTime().seconds }
}
