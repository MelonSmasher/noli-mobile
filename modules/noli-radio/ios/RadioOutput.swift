import Foundation

/// What a playing stream reports to the player (on the main thread).
enum OutputEvent: Equatable {
    /// Audio is reaching the output.
    case playing
    /// Audio ran out (rebuffering).
    case buffering
    /// Paused by something other than the radio's controls.
    case pausedExternally
    /// The stream ended (`nil`) or failed (`message`).
    case finished(String?)
    /// The radio's decoder cannot read this stream; AVPlayer should play it.
    case unsupported(String)
    /// A paused stream gave up its connection: resuming must reconnect.
    case dropped
}

/// One loaded stream as the player drives it: `RadioStream` (the radio's own
/// fetch, decoder and engine) or `RadioFallbackPlayer` (AVPlayer).
@MainActor
protocol RadioOutput: AnyObject {
    func play()
    func pause()
    func close()
    func setVolume(_ volume: Float)
    /// Copies PCM into the player's samples only while true.
    func setSampling(_ enabled: Bool)
    /// Seconds of audio played (Now Playing's elapsed time).
    var elapsed: Double { get }
}
