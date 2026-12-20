import AVFoundation
import MediaPlayer
@testable import NoliRadio
import XCTest

/// The engine against the real audio engine, audio session, Now Playing and
/// remote command center, playing generated local files (no network) through
/// the same fetch, decoder and output as a station: the tap's samples, the
/// remote command handlers, interruptions and route changes.
@MainActor
final class RadioPlayerTests: XCTestCase {
    private var radio: RadioPlayer { RadioPlayer.shared }
    private var stations: [RadioStation] = []

    /// A 30 s stereo sine file, so "live" audio with a known non-zero level;
    /// linear PCM in CAF, or AAC in ADTS as a station sends it.
    private static func toneFile(_ name: String, frequency: Double, aac: Bool = false) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(name).\(aac ? "aac" : "caf")")
        if FileManager.default.fileExists(atPath: url.path) { return url }
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2))
        let settings: [String: Any] = aac
            ? [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 2]
            : format.settings
        let file = try AVAudioFile(
            forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false
        )
        let frames = AVAudioFrameCount(44_100 * 30)
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames))
        buffer.frameLength = frames
        for channel in 0..<2 {
            let data = try XCTUnwrap(buffer.floatChannelData?[channel])
            for frame in 0..<Int(frames) {
                data[frame] = Float(0.5 * sin(2 * Double.pi * frequency * Double(frame) / 44_100))
            }
        }
        try file.write(from: buffer)
        return url
    }

    override func setUp() async throws {
        try await super.setUp()
        radio.allowFileURLs = true
        radio.setDiagnostics(heartbeat: false, failTap: false)
        radio.setSampling(false)
        stations = [
            RadioStation(id: "a", name: "Tone A", url: try Self.toneFile("tone-a", frequency: 440), provider: "Tests"),
            RadioStation(id: "b", name: "Tone B", url: try Self.toneFile("tone-b", frequency: 660), provider: "Tests"),
            RadioStation(
                id: "c", name: "Tone C", url: try Self.toneFile("tone-c", frequency: 550, aac: true), provider: "Tests"
            )
        ]
    }

    override func tearDown() async throws {
        radio.stop()
        radio.setSampling(false)
        radio.allowFileURLs = false
        try await super.tearDown()
    }

    private func waitUntil(
        _ description: String,
        timeout: TimeInterval = 15,
        _ condition: () -> Bool
    ) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() > deadline {
                XCTFail("Timed out waiting for \(description); state \(radio.state)")
                throw CancellationError()
            }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    private func playLive(_ index: Int = 0) async throws {
        radio.play(stations[index], queue: Array(stations.prefix(2)), gain: 0.01)
        try await waitUntil("live") { radio.state.status == .live }
    }

    func testTapCopiesThePlayingStreamsSamples() async throws {
        radio.setSampling(true)
        try await playLive()
        try await waitUntil("tapped samples") { radio.samples.read(count: 512) != nil }
        try await Task.sleep(nanoseconds: 300_000_000)
        let read = try XCTUnwrap(radio.samples.read(count: 512))
        XCTAssertEqual(read.samples.count, 512)
        XCTAssertEqual(read.rate, 44_100, accuracy: 1)
        XCTAssertLessThan(read.ageMs, 750, "samples are current while playing")
        // The tap is before the player's volume: a 0.5-amplitude sine played at
        // gain 0.01 is tapped at its own level.
        XCTAssertGreaterThan(read.samples.map(abs).max() ?? 0, 0.3)
        XCTAssertNil(radio.state.tapError)
    }

    func testTapCopiesACompressedStreamsSamples() async throws {
        radio.setSampling(true)
        try await playLive(2)
        try await waitUntil("tapped samples") { radio.samples.read(count: 512) != nil }
        let read = try XCTUnwrap(radio.samples.read(count: 512))
        XCTAssertEqual(read.rate, 44_100, accuracy: 1)
        XCTAssertGreaterThan(read.samples.map(abs).max() ?? 0, 0.3)
        XCTAssertNil(radio.state.tapError)
    }

    func testClosingTheTraceStopsTheCopying() async throws {
        radio.setSampling(true)
        try await playLive()
        try await waitUntil("tapped samples") { radio.samples.read(count: 512) != nil }
        radio.setSampling(false)
        radio.samples.reset()
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertNil(radio.samples.read(count: 512), "no PCM is copied once the trace is gone")
        XCTAssertEqual(radio.state.status, .live)
    }

    func testTapCopiesNothingWhileNoTraceIsShown() async throws {
        try await playLive()
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertNil(radio.samples.read(count: 512))
    }

    /// Reported as the stream loads, so nothing here waits on playback.
    func testForcedTapFailureIsReportedWithItsReason() {
        radio.setDiagnostics(heartbeat: false, failTap: true)
        radio.setSampling(true)
        radio.play(stations[0], queue: stations, gain: 0.01)
        XCTAssertEqual(radio.state.status, .connecting)
        XCTAssertEqual(radio.state.tapError, TapFailure.forced.description)
    }

    func testNowPlayingShowsStationThenTrack() async throws {
        try await playLive()
        var info = try XCTUnwrap(MPNowPlayingInfoCenter.default().nowPlayingInfo)
        XCTAssertEqual(info[MPMediaItemPropertyTitle] as? String, "Tone A")
        XCTAssertEqual(info[MPMediaItemPropertyArtist] as? String, "Tests")
        XCTAssertEqual(info[MPNowPlayingInfoPropertyIsLiveStream] as? Bool, true)
        XCTAssertEqual(info[MPNowPlayingInfoPropertyPlaybackRate] as? Double, 1)

        radio.setTrack(title: "Midnight", artist: "Someone")
        info = try XCTUnwrap(MPNowPlayingInfoCenter.default().nowPlayingInfo)
        XCTAssertEqual(info[MPMediaItemPropertyTitle] as? String, "Midnight")
        XCTAssertEqual(info[MPMediaItemPropertyArtist] as? String, "Someone")
        XCTAssertEqual(info[MPMediaItemPropertyAlbumTitle] as? String, "Tone A")

        radio.stop()
        XCTAssertNil(MPNowPlayingInfoCenter.default().nowPlayingInfo)
    }

    func testRemoteCommandsAreRegisteredWithoutSeeking() async throws {
        try await playLive()
        let center = MPRemoteCommandCenter.shared()
        for command in [center.playCommand, center.pauseCommand, center.togglePlayPauseCommand,
                        center.nextTrackCommand, center.stopCommand] {
            XCTAssertTrue(command.isEnabled)
        }
        for command in [center.previousTrackCommand, center.changePlaybackPositionCommand,
                        center.skipForwardCommand, center.seekForwardCommand] {
            XCTAssertFalse(command.isEnabled)
        }
    }

    func testRemoteCommandsDrivePlayback() async throws {
        try await playLive()
        XCTAssertEqual(radio.handle(.pause), .success)
        XCTAssertEqual(radio.state.status, .paused)
        let paused = try XCTUnwrap(MPNowPlayingInfoCenter.default().nowPlayingInfo)
        XCTAssertEqual(paused[MPNowPlayingInfoPropertyPlaybackRate] as? Double, 0)

        radio.handle(.play)
        try await waitUntil("live after play") { radio.state.status == .live }

        radio.handle(.nextTrack)
        XCTAssertEqual(radio.state.station?.id, "b")
        try await waitUntil("next station live") { radio.state.status == .live }
        radio.handle(.nextTrack)
        XCTAssertEqual(radio.state.station?.id, "a", "Next wraps to the first station")

        try await waitUntil("live") { radio.state.status == .live }
        radio.handle(.togglePlayPause)
        XCTAssertEqual(radio.state.status, .paused)
        radio.handle(.togglePlayPause)
        try await waitUntil("live after toggle") { radio.state.status == .live }

        radio.handle(.stop)
        XCTAssertEqual(radio.state.status, .stopped)
    }

    func testRemoteCommandWithoutAStationHasNothingToAct() {
        radio.stop()
        if radio.state.station == nil {
            XCTAssertEqual(radio.handle(.play), .noActionableNowPlayingItem)
        }
    }

    /// Dictation records in playAndRecord; the radio starting
    /// or stopping meanwhile neither replaces that category nor deactivates
    /// the session under the microphone.
    func testTheRadioLeavesDictationsSessionAlone() throws {
        let session = AVAudioSession.sharedInstance()
        let radio = RadioPlayer.shared
        radio.resetSession()
        try session.setCategory(.playAndRecord, mode: .default, options: [.duckOthers, .defaultToSpeaker])
        try session.setActive(true)
        defer { try? session.setCategory(.playback, mode: .default, options: []) }
        radio.activateSession()
        XCTAssertEqual(session.category, .playAndRecord)
        radio.deactivateSession()
        XCTAssertEqual(session.category, .playAndRecord)
        try session.setCategory(.soloAmbient)
        radio.activateSession()
        XCTAssertEqual(session.category, .playback, "without dictation the radio sets its category as before")
    }

    func testInterruptionPausesAndResumesWhenAllowed() async throws {
        try await playLive()
        let session = AVAudioSession.sharedInstance()
        NotificationCenter.default.post(
            name: AVAudioSession.interruptionNotification, object: session,
            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]
        )
        try await waitUntil("paused by interruption") { radio.state.status == .paused }
        NotificationCenter.default.post(
            name: AVAudioSession.interruptionNotification, object: session,
            userInfo: [
                AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.ended.rawValue,
                AVAudioSessionInterruptionOptionKey: AVAudioSession.InterruptionOptions.shouldResume.rawValue
            ]
        )
        try await waitUntil("resumed after interruption") { radio.state.status == .live }
    }

    func testInterruptionEndWithoutShouldResumeStaysPaused() async throws {
        try await playLive()
        let session = AVAudioSession.sharedInstance()
        NotificationCenter.default.post(
            name: AVAudioSession.interruptionNotification, object: session,
            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]
        )
        try await waitUntil("paused by interruption") { radio.state.status == .paused }
        NotificationCenter.default.post(
            name: AVAudioSession.interruptionNotification, object: session,
            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.ended.rawValue]
        )
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertEqual(radio.state.status, .paused)
    }

    func testHeadphonesUnpluggedPausesAndTheRouteChangeIsReported() async throws {
        var routes: [String] = []
        let token = radio.addObserver(state: { _, _ in }, route: { reason, _ in routes.append(reason) })
        defer { radio.removeObserver(token) }
        try await playLive()
        NotificationCenter.default.post(
            name: AVAudioSession.routeChangeNotification, object: AVAudioSession.sharedInstance(),
            userInfo: [
                AVAudioSessionRouteChangeReasonKey: AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
            ]
        )
        XCTAssertEqual(radio.state.status, .paused)
        XCTAssertEqual(routes.last, "oldDeviceUnavailable")
    }

    /// A stream's terminal failure (decoder, output start) is the player's error state.
    func testAStreamFailureIsThePlayersError() async throws {
        try await playLive()
        radio.outputChanged(.finished("The audio output could not start: test"), generation: radio.generation)
        XCTAssertEqual(radio.state.status, .error)
        XCTAssertEqual(radio.state.error, "The audio output could not start: test")
        XCTAssertNil(radio.output)
    }

    private func fixtureStation(_ name: String, _ ext: String) throws -> RadioStation {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: ext))
        return RadioStation(id: name, name: name, url: url, provider: "Tests")
    }

    func testOggStationsPlayThroughTheRadiosOwnDecoder() async throws {
        for station in [try fixtureStation("tone-1khz", "opus"), try fixtureStation("tone-1khz-flac", "ogg")] {
            radio.play(station, queue: [station], gain: 0.01)
            try await waitUntil("\(station.name) live") { radio.state.status == .live }
            XCTAssertNil(radio.state.error)
            radio.stop()
        }
    }

    func testAnUnsupportedStreamIsAnErrorThatTheNextStationClears() async throws {
        let vorbis = try fixtureStation("tone-vorbis", "ogg")
        radio.play(vorbis, queue: [vorbis, stations[0]], gain: 0.01)
        try await waitUntil("the unsupported format's error") { radio.state.status == .error }
        XCTAssertEqual(radio.state.error, "This station's stream format is not supported.")
        XCTAssertNil(radio.output, "the stream is torn down")
        try await playLive()
        XCTAssertNil(radio.state.error)
        XCTAssertNotNil(radio.output)
    }

    func testOnlyCredentialFreeHttpsStreamsPlay() {
        radio.allowFileURLs = false
        let plain = RadioStation(
            id: "http", name: "Plain", url: URL(string: "http://example.com/stream")!, provider: nil
        )
        radio.play(plain, queue: [plain], gain: 0.01)
        XCTAssertEqual(radio.state.status, .error)
        XCTAssertNil(radio.output)
    }
}
