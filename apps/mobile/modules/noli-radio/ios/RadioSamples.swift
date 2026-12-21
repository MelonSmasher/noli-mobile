import AVFoundation
import os

/// Tapped PCM for the oscilloscope: the newest samples, their rate and their age.
struct TappedSamples {
    let samples: [Float]
    let rate: Double
    let ageMs: Double
}

/// The newest mono PCM of the playing stream, written by the engine's tap
/// (`RadioStream`) and read by JavaScript for the oscilloscope. One lock
/// guards a fixed ring; writing never allocates.
final class RadioSamples: @unchecked Sendable {
    static let capacity = 8192

    private var lock = os_unfair_lock()
    private var ring = [Float](repeating: 0, count: RadioSamples.capacity)
    private var written = 0
    private var rate: Double = 0
    private var lastWrite: CFTimeInterval = 0
    private var copying = false

    /// Copies PCM only while a trace is on screen.
    var enabled: Bool {
        get { locked { copying } }
        set { locked { copying = newValue } }
    }

    private func locked<T>(_ body: () -> T) -> T {
        os_unfair_lock_lock(&lock)
        defer { os_unfair_lock_unlock(&lock) }
        return body()
    }

    /// Forgets the previous stream's samples.
    func reset() {
        locked {
            written = 0
            rate = 0
            lastWrite = 0
        }
    }

    func prepare(rate: Double) {
        locked { self.rate = rate }
    }

    /// Mixes a tapped buffer down to mono into the ring (the engine's tap thread).
    func write(_ buffer: AVAudioPCMBuffer) {
        guard let data = buffer.floatChannelData else { return }
        let format = buffer.format
        write(
            data, channels: Int(format.channelCount), frames: Int(buffer.frameLength), interleaved: format.isInterleaved
        )
    }

    /// Float channels (one pointer per channel, or one interleaved pointer),
    /// averaged into mono as Android's tee does.
    func write(_ data: UnsafePointer<UnsafeMutablePointer<Float>>, channels: Int, frames: Int, interleaved: Bool) {
        os_unfair_lock_lock(&lock)
        defer { os_unfair_lock_unlock(&lock) }
        guard copying, frames > 0, channels > 0 else { return }
        let scale = 1 / Float(channels)
        for frame in 0..<frames {
            var sum: Float = 0
            for channel in 0..<channels {
                sum += interleaved ? data[0][frame * channels + channel] : data[channel][frame]
            }
            append(sum * scale)
        }
        lastWrite = CACurrentMediaTime()
    }

    private func append(_ value: Float) {
        ring[written % RadioSamples.capacity] = value
        written += 1
    }

    /// The newest `count` samples, the rate and their age in milliseconds, or
    /// nil when nothing was copied for this stream.
    func read(count: Int) -> TappedSamples? {
        locked {
            guard written > 0, rate > 0 else { return nil }
            let available = min(count, written, RadioSamples.capacity)
            var out = [Float](repeating: 0, count: available)
            for index in 0..<available {
                out[index] = ring[(written - available + index) % RadioSamples.capacity]
            }
            return TappedSamples(samples: out, rate: rate, ageMs: (CACurrentMediaTime() - lastWrite) * 1000)
        }
    }
}

/// Development diagnostics' forced visualizer failure.
enum TapFailure: Error, CustomStringConvertible {
    case forced

    var description: String {
        switch self {
        case .forced: return "The tap was made to fail (development diagnostics)."
        }
    }
}
