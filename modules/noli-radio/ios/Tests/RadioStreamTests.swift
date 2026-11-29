import AudioToolbox
import AVFoundation
@testable import NoliRadio
import XCTest

/// `RadioStream`'s terminal failures on a local file: a decoder that keeps
/// throwing and an output that cannot start each end the stream once, with a
/// failure the player shows, instead of recursing or playing silence.
@MainActor
final class RadioStreamTests: XCTestCase {
    /// Ready at once with a stereo format; every decode throws.
    private final class ThrowingDecoder: RadioDecoding {
        let output = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2)
        var isReady: Bool { true }
        var pendingBytes: Int { 0 }
        private(set) var decodes = 0

        func feed(_ data: Data) throws {}

        func decode(into buffer: AVAudioPCMBuffer) throws -> AVAudioFrameCount {
            decodes += 1
            throw DecoderFailure.decode("test decoder")
        }
    }

    private struct NoOutput: Error, LocalizedError {
        var errorDescription: String? { "no output in this test" }
    }

    /// One second of a stereo tone as linear PCM in CAF.
    private func toneFile() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("stream-tone.caf")
        if FileManager.default.fileExists(atPath: url.path) { return url }
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2))
        let file = try AVAudioFile(forWriting: url, settings: format.settings)
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 44_100))
        buffer.frameLength = 44_100
        for channel in 0..<2 {
            let data = try XCTUnwrap(buffer.floatChannelData?[channel])
            for frame in 0..<44_100 { data[frame] = Float(0.5 * sin(2 * Double.pi * 440 * Double(frame) / 44_100)) }
        }
        try file.write(from: buffer)
        return url
    }

    /// Plays the tone file through a stream built with `makeDecoder` and
    /// `startEngine`, returning every event until the first `finished`.
    private func events(
        makeDecoder: @escaping (AudioFileTypeID) throws -> RadioDecoding = { try RadioDecoder(typeHint: $0) },
        startEngine: @escaping (AVAudioEngine) throws -> Void = { try $0.start() }
    ) throws -> [OutputEvent] {
        var seen: [OutputEvent] = []
        let finished = expectation(description: "the stream finished")
        let stream = RadioStream(
            url: try toneFile(), volume: 0, sampling: false, samples: RadioSamples(),
            makeDecoder: makeDecoder, startEngine: startEngine
        ) { event in
            seen.append(event)
            if case .finished = event { finished.fulfill() }
        }
        stream.start()
        wait(for: [finished], timeout: 15)
        stream.close()
        return seen
    }

    func testADecoderThatKeepsThrowingFailsTheStreamOnce() throws {
        let decoder = ThrowingDecoder()
        let seen = try events(makeDecoder: { _ in decoder })
        XCTAssertEqual(seen, [.finished(DecoderFailure.decode("test decoder").description)])
        XCTAssertEqual(decoder.decodes, 1, "the first failure stops decoding")
    }

    func testAnOutputThatCannotStartFailsTheStream() throws {
        let seen = try events(startEngine: { _ in throw NoOutput() })
        XCTAssertEqual(seen, [.finished("The audio output could not start: no output in this test")])
    }
}
