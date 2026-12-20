import AVFoundation
@testable import NoliRadio
import XCTest

/// Answers a stream's requests from a table, with no network, and records each URL asked for.
final class StubProtocol: URLProtocol {
    enum Answer {
        /// A 200 response with this Content-Type and body.
        case body(String, Data)
        /// A 302 to this URL.
        case redirect(URL)
        /// Never answers.
        case hang
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var answers: [URL: Answer] = [:]
    nonisolated(unsafe) private static var seen: [URL] = []
    nonisolated(unsafe) private static var onRequest: ((URL) -> Void)?

    static func serve(_ answers: [URL: Answer], onRequest: ((URL) -> Void)? = nil) {
        lock.withLock {
            self.answers = answers
            self.onRequest = onRequest
            seen = []
        }
    }

    static var requested: [URL] { lock.withLock { seen } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url else { return }
        let (answer, hook) = Self.lock.withLock { () -> (Answer?, ((URL) -> Void)?) in
            Self.seen.append(url)
            return (Self.answers[url], Self.onRequest)
        }
        hook?(url)
        switch answer {
        case .body(let type, let data)?:
            let response = HTTPURLResponse(
                url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type]
            )!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        case .redirect(let target)?:
            let response = HTTPURLResponse(
                url: url, statusCode: 302, httpVersion: "HTTP/1.1", headerFields: ["Location": target.absoluteString]
            )!
            client?.urlProtocol(self, wasRedirectedTo: URLRequest(url: target), redirectResponse: response)
            // A refused redirect ends the load with the 302 itself.
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocolDidFinishLoading(self)
        case .hang?:
            break
        case nil:
            client?.urlProtocol(self, didFailWithError: URLError(.fileDoesNotExist))
        }
    }

    override func stopLoading() {}
}

/// `RadioStream`'s network rules, driven through a stubbed session: playlists are followed over
/// HTTPS only, at most two deep and 64 KiB long; HLS is refused; Ogg sent under another type is
/// still read as Ogg; and closing while a playlist's stream is being fetched reports nothing.
@MainActor
final class RadioStreamNetworkTests: XCTestCase {
    private let station = URL(string: "https://radio.test/station.pls")!
    private let stream = URL(string: "https://radio.test/stream.caf")!

    /// One second of a stereo tone as linear PCM in CAF.
    private func tone() throws -> Data {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("network-tone.caf")
        if !FileManager.default.fileExists(atPath: url.path) {
            let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2))
            let file = try AVAudioFile(forWriting: url, settings: format.settings)
            let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 44_100))
            buffer.frameLength = 44_100
            for channel in 0..<2 {
                let data = try XCTUnwrap(buffer.floatChannelData?[channel])
                for frame in 0..<44_100 {
                    data[frame] = Float(0.5 * sin(2 * Double.pi * 440 * Double(frame) / 44_100))
                }
            }
            try file.write(from: buffer)
        }
        return try Data(contentsOf: url)
    }

    override func tearDown() {
        StubProtocol.serve([:])
        super.tearDown()
    }

    private func pls(_ entry: String) -> StubProtocol.Answer {
        .body("audio/x-scpls", Data("[playlist]\nNumberOfEntries=1\nFile1=\(entry)\n".utf8))
    }

    private func unsupported(_ what: String) -> OutputEvent {
        .unsupported(DecoderFailure.unsupported(what).description)
    }

    /// Plays `url` against `answers`, returning every event until the stream finishes or is refused.
    private func events(_ url: URL, _ answers: [URL: StubProtocol.Answer]) -> [OutputEvent] {
        StubProtocol.serve(answers)
        var seen: [OutputEvent] = []
        let ended = expectation(description: "the stream ended")
        let radio = RadioStream(
            url: url, volume: 0, sampling: false, samples: RadioSamples(), protocolClasses: [StubProtocol.self]
        ) { event in
            seen.append(event)
            switch event {
            case .finished, .unsupported: ended.fulfill()
            default: break
            }
        }
        defer { radio.close() }
        radio.start()
        wait(for: [ended], timeout: 15)
        return seen
    }

    func testAPlaylistIsFollowedToItsStream() throws {
        let seen = events(station, [station: pls(stream.absoluteString), stream: .body("audio/x-caf", try tone())])
        XCTAssertEqual(seen.first, .playing)
        XCTAssertEqual(seen.last, .finished(nil))
        XCTAssertEqual(StubProtocol.requested, [station, stream])
    }

    func testAPlaylistNamingOnlyHTTPIsRefused() {
        let seen = events(station, [station: pls("http://radio.test/stream.mp3")])
        XCTAssertEqual(seen, [unsupported("a playlist that names no HTTPS stream")])
        XCTAssertEqual(StubProtocol.requested, [station])
    }

    func testARedirectToHTTPIsNotFollowed() {
        let plain = URL(string: "http://radio.test/stream.mp3")!
        let seen = events(stream, [stream: .redirect(plain), plain: .body("audio/mpeg", Data())])
        XCTAssertEqual(seen.count, 1)
        XCTAssertFalse(seen.contains(.playing))
        XCTAssertFalse(StubProtocol.requested.contains(plain), "the HTTP target is never asked for")
    }

    func testPlaylistsAreFollowedTwoDeepAtMost() {
        let second = URL(string: "https://radio.test/second.pls")!
        let third = URL(string: "https://radio.test/third.pls")!
        let seen = events(station, [
            station: pls(second.absoluteString), second: pls(third.absoluteString), third: pls(stream.absoluteString)
        ])
        XCTAssertEqual(seen, [unsupported("a playlist of playlists")])
        XCTAssertEqual(StubProtocol.requested, [station, second, third])
    }

    func testAPlaylistOver64KiBIsRefused() {
        let padding = String(repeating: "; padding\n", count: (RadioPlaylist.maxBytes / 10) + 10)
        let body = Data("[playlist]\n\(padding)File1=\(stream.absoluteString)\n".utf8)
        let seen = events(station, [station: .body("audio/x-scpls", body)])
        XCTAssertEqual(seen, [unsupported("a playlist over 64 KiB")])
        XCTAssertEqual(StubProtocol.requested, [station])
    }

    func testHLSIsRefused() {
        let hls = URL(string: "https://radio.test/live.m3u8")!
        let body = Data("#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nsegment0.aac\n".utf8)
        let seen = events(hls, [hls: .body("application/vnd.apple.mpegurl", body)])
        XCTAssertEqual(seen, [unsupported("an HLS stream")])
    }

    func testOggSentAsAnotherTypeIsReadAsOgg() throws {
        let fixture = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "tone-1khz-flac", withExtension: "ogg"))
        let flac = URL(string: "https://radio.test/stream.flac")!
        let seen = events(flac, [flac: .body("audio/flac", try Data(contentsOf: fixture))])
        XCTAssertEqual(seen.first, .playing)
        XCTAssertEqual(seen.last, .finished(nil))
    }

    func testClosingWhileAPlaylistsStreamIsFetchedReportsNothing() {
        var seen: [OutputEvent] = []
        var radio: RadioStream?
        let asked = expectation(description: "the playlist's stream was asked for")
        let quiet = expectation(description: "nothing reported")
        quiet.isInverted = true
        StubProtocol.serve([station: pls(stream.absoluteString), stream: .hang]) { [stream] url in
            guard url == stream else { return }
            DispatchQueue.main.async {
                radio?.close()
                asked.fulfill()
            }
        }
        radio = RadioStream(
            url: station, volume: 0, sampling: false, samples: RadioSamples(), protocolClasses: [StubProtocol.self]
        ) { event in
            seen.append(event)
            quiet.fulfill()
        }
        defer { radio?.close() }
        radio?.start()
        wait(for: [asked], timeout: 15)
        wait(for: [quiet], timeout: 1)
        XCTAssertEqual(seen, [])
        XCTAssertEqual(StubProtocol.requested, [station, stream])
    }
}
