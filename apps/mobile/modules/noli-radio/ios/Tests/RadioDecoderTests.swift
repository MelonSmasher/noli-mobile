import AudioToolbox
import AVFoundation
@testable import NoliRadio
import XCTest

/// The visualizer's levels from known tones, with no network, player or clock:
/// `RadioDecoder` fed a stream's bytes in small chunks as the network would
/// deliver them, and `RadioSamples` mixing them to mono as Android's tee does.
final class RadioDecoderTests: XCTestCase {
    private static let amplitude: Float = 0.5
    private static let frequency = 1000.0

    /// Peak, RMS and frequency (rising zero crossings) of mono PCM.
    private struct Levels {
        let peak: Float
        let rms: Float
        let frequency: Double

        init(_ samples: ArraySlice<Float>, rate: Double) {
            peak = samples.map(abs).max() ?? 0
            rms = (samples.reduce(0) { $0 + $1 * $1 } / Float(max(1, samples.count))).squareRoot()
            var crossings = 0
            var previous = samples.first ?? 0
            for sample in samples.dropFirst() {
                if previous < 0, sample >= 0 { crossings += 1 }
                previous = sample
            }
            frequency = Double(crossings) * rate / Double(max(1, samples.count))
        }
    }

    private func assertTone(_ levels: Levels, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(levels.peak, Self.amplitude, accuracy: 0.05, "peak", file: file, line: line)
        let rms = Self.amplitude / Float(2).squareRoot()
        XCTAssertEqual(levels.rms, rms, accuracy: 0.03, "RMS", file: file, line: line)
        XCTAssertEqual(levels.frequency, Self.frequency, accuracy: 20, "frequency", file: file, line: line)
    }

    /// A stereo float buffer: `left` and `right` sample the tone at `frame`.
    private func toneBuffer(
        rate: Double, seconds: Double, right sign: Float = 1
    ) throws -> AVAudioPCMBuffer {
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2))
        let frames = AVAudioFrameCount(rate * seconds)
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames))
        buffer.frameLength = frames
        let channels = try XCTUnwrap(buffer.floatChannelData)
        for frame in 0..<Int(frames) {
            let value = Self.amplitude * Float(sin(2 * Double.pi * Self.frequency * Double(frame) / rate))
            channels[0][frame] = value
            channels[1][frame] = sign * value
        }
        return buffer
    }

    /// Feeds `bytes` in 1 KiB chunks, decoding after each, and returns the
    /// decoder's output as mono through `RadioSamples`, plus the format.
    private func decodeToMono(_ bytes: Data, hint: AudioFileTypeID) throws -> (mono: [Float], format: AVAudioFormat) {
        let decoder = try RadioDecoder(typeHint: hint)
        var pcm: [AVAudioPCMBuffer] = []
        var offset = 0
        while offset < bytes.count {
            let end = min(bytes.count, offset + 1024)
            try decoder.feed(bytes.subdata(in: offset..<end))
            offset = end
            guard let format = decoder.output else { continue }
            while true {
                let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4096))
                guard try decoder.decode(into: buffer) > 0 else { break }
                pcm.append(buffer)
            }
        }
        let format = try XCTUnwrap(decoder.output, "the decoder found the stream's format")
        let samples = RadioSamples()
        samples.enabled = true
        samples.prepare(rate: format.sampleRate)
        var mono: [Float] = []
        for buffer in pcm {
            samples.reset()
            samples.prepare(rate: format.sampleRate)
            samples.write(buffer)
            mono += try XCTUnwrap(samples.read(count: Int(buffer.frameLength))).samples
        }
        return (mono, format)
    }

    // MARK: Mono mix

    func testSamplesMixAStereoToneToMonoAtItsLevel() throws {
        let samples = RadioSamples()
        samples.enabled = true
        samples.prepare(rate: 48_000)
        samples.write(try toneBuffer(rate: 48_000, seconds: 0.1))
        let read = try XCTUnwrap(samples.read(count: 4800))
        XCTAssertEqual(read.samples.count, 4800)
        XCTAssertEqual(read.rate, 48_000)
        assertTone(Levels(read.samples[...], rate: read.rate))
        // In [-1, 1] and the exact average of identical channels.
        let expected = Self.amplitude * Float(sin(2 * Double.pi * Self.frequency * 100 / 48_000))
        XCTAssertEqual(read.samples[100], expected, accuracy: 1e-6)
    }

    func testOppositeChannelsCancelInTheMonoMix() throws {
        let samples = RadioSamples()
        samples.enabled = true
        samples.prepare(rate: 44_100)
        samples.write(try toneBuffer(rate: 44_100, seconds: 0.05, right: -1))
        let read = try XCTUnwrap(samples.read(count: 1024))
        XCTAssertEqual(read.samples.map(abs).max() ?? 1, 0, accuracy: 1e-6)
    }

    func testSamplesCopyNothingWhileNoTraceIsShown() throws {
        let samples = RadioSamples()
        samples.prepare(rate: 44_100)
        samples.write(try toneBuffer(rate: 44_100, seconds: 0.05))
        XCTAssertNil(samples.read(count: 512))
    }

    func testTheRingKeepsTheNewestSamples() throws {
        let samples = RadioSamples()
        samples.enabled = true
        samples.prepare(rate: 44_100)
        let buffer = try toneBuffer(rate: 44_100, seconds: 0.5)
        samples.write(buffer)
        let read = try XCTUnwrap(samples.read(count: RadioSamples.capacity * 2))
        XCTAssertEqual(read.samples.count, RadioSamples.capacity)
        let last = try XCTUnwrap(buffer.floatChannelData)[0][Int(buffer.frameLength) - 1]
        XCTAssertEqual(read.samples.last ?? 0, last, accuracy: 1e-6)
    }

    // MARK: Decoding

    /// `tone-1khz.mp3`: 2 s of a 0.5-amplitude 1 kHz stereo sine at 44.1 kHz,
    /// 128 kb/s CBR without a Xing or ID3 header, as a live MP3 stream
    /// (Nightride, FluxFM) sends it. Made with
    /// `ffmpeg -f lavfi -i "aevalsrc=0.5*sin(2*PI*1000*t)|0.5*sin(2*PI*1000*t):s=44100:d=2"
    ///  -c:a libmp3lame -b:a 128k -write_xing 0 -id3v2_version 0 -map_metadata -1 tone-1khz.mp3`.
    func testAnMP3StreamDecodesToTheToneAtItsLevel() throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "tone-1khz", withExtension: "mp3"))
        let hint = try XCTUnwrap(RadioDecoder.typeHint(mimeType: "audio/mpeg", url: url))
        let (mono, format) = try decodeToMono(try Data(contentsOf: url), hint: hint)
        XCTAssertEqual(format.sampleRate, 44_100)
        XCTAssertEqual(format.channelCount, 2)
        XCTAssertGreaterThan(mono.count, 80_000, "about 2 s decoded")
        // The encoder's and decoder's priming is skipped.
        assertTone(Levels(mono[4096..<(mono.count - 4096)], rate: format.sampleRate))
    }

    /// An ADTS AAC stream (Radio Paradise, KEXP), encoded here from the tone.
    func testAnADTSAACStreamDecodesToTheToneAtItsLevel() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("decoder-tone.aac")
        try? FileManager.default.removeItem(at: url)
        let tone = try toneBuffer(rate: 44_100, seconds: 2)
        do {
            let file = try AVAudioFile(
                forWriting: url,
                settings: [
                    AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100,
                    AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 128_000
                ],
                commonFormat: .pcmFormatFloat32, interleaved: false
            )
            try file.write(from: tone)
        }
        let hint = try XCTUnwrap(RadioDecoder.typeHint(mimeType: "audio/aac", url: url))
        let (mono, format) = try decodeToMono(try Data(contentsOf: url), hint: hint)
        XCTAssertEqual(format.sampleRate, 44_100)
        XCTAssertGreaterThan(mono.count, 80_000, "about 2 s decoded")
        assertTone(Levels(mono[4096..<(mono.count - 4096)], rate: format.sampleRate))
    }

    func testStreamTypesComeFromTheResponseThenTheExtension() throws {
        let stream = try XCTUnwrap(URL(string: "https://example.com/live"))
        XCTAssertEqual(RadioDecoder.typeHint(mimeType: "audio/mpeg", url: stream), kAudioFileMP3Type)
        XCTAssertEqual(RadioDecoder.typeHint(mimeType: "audio/aacp", url: stream), kAudioFileAAC_ADTSType)
        XCTAssertEqual(RadioDecoder.typeHint(mimeType: "Audio/AAC", url: stream), kAudioFileAAC_ADTSType)
        // Ogg and playlists are not `AudioFileStream`'s: the radio reads them itself (RadioOggTests).
        XCTAssertNil(RadioDecoder.typeHint(mimeType: "application/ogg", url: stream))
        XCTAssertNil(RadioDecoder.typeHint(mimeType: "audio/x-mpegurl", url: stream))
        XCTAssertNil(RadioDecoder.typeHint(mimeType: "text/html", url: stream))
        let mp3 = try XCTUnwrap(URL(string: "https://example.com/live.mp3"))
        XCTAssertEqual(RadioDecoder.typeHint(mimeType: "application/octet-stream", url: mp3), kAudioFileMP3Type)
        XCTAssertEqual(RadioDecoder.typeHint(mimeType: nil, url: stream), 0, "unknown: AudioFileStream sniffs")
    }

    func testBytesThatAreNotAudioNeverProduceAFormat() throws {
        let decoder = try RadioDecoder(typeHint: kAudioFileMP3Type)
        let page = Data("<html><body>Not a stream</body></html>".utf8)
        for _ in 0..<64 { try? decoder.feed(page) }
        XCTAssertFalse(decoder.isReady)
    }
}
