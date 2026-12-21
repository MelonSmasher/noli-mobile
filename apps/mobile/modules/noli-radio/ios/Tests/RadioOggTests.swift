import AudioToolbox
import AVFoundation
@testable import NoliRadio
import XCTest

/// Ogg streams and playlists, read by the radio itself so their requests stay on its cookie-free
/// session. The fixtures are 2 s of a 0.5-amplitude 1 kHz stereo sine, made with ffmpeg:
/// `tone-1khz-flac.ogg` (44.1 kHz, `-c:a flac -f ogg`), `tone-1khz.opus` (48 kHz,
/// `-c:a libopus -b:a 96k`, 20 ms packets), `tone-1khz-10ms.opus` and `tone-1khz-60ms.opus` (the
/// same with `-frame_duration 10` or `60`) and `tone-vorbis.ogg` (0.5 s mono, `-c:a libvorbis`),
/// each with `-map_metadata -1 -fflags +bitexact`.
final class RadioOggTests: XCTestCase {
    private func fixture(_ name: String, _ ext: String) throws -> Data {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: ext))
        return try Data(contentsOf: url)
    }

    /// Feeds `bytes` in 1 KiB chunks, decoding after each; the left channel's samples and the format.
    private func decode(
        _ bytes: Data, with decoder: RadioDecoding, chunk: Int = 1024
    ) throws -> (left: [Float], format: AVAudioFormat) {
        var left: [Float] = []
        var offset = 0
        while offset < bytes.count {
            let end = min(bytes.count, offset + chunk)
            try decoder.feed(bytes.subdata(in: offset..<end))
            offset = end
            guard let format = decoder.output else { continue }
            while true {
                let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4096))
                guard try decoder.decode(into: buffer) > 0 else { break }
                let channel = try XCTUnwrap(buffer.floatChannelData?[0])
                left.append(contentsOf: UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength)))
            }
        }
        return (left, try XCTUnwrap(decoder.output, "the decoder found the stream's format"))
    }

    /// Peak about 0.5 and rising zero crossings at about 1 kHz, priming and tail skipped.
    private func assertTone(_ samples: [Float], rate: Double, file: StaticString = #filePath, line: UInt = #line) {
        let middle = samples[4096..<(samples.count - 4096)]
        let peak = middle.map(abs).max() ?? 0
        var crossings = 0
        var previous = middle.first ?? 0
        for sample in middle.dropFirst() {
            if previous < 0, sample >= 0 { crossings += 1 }
            previous = sample
        }
        let frequency = Double(crossings) * rate / Double(middle.count)
        XCTAssertEqual(peak, 0.5, accuracy: 0.05, "peak", file: file, line: line)
        XCTAssertEqual(frequency, 1000, accuracy: 20, "frequency", file: file, line: line)
    }

    // MARK: Decoding

    func testOggFLACDecodesToTheToneAtItsLevel() throws {
        let (left, format) = try decode(try fixture("tone-1khz-flac", "ogg"), with: OggDecoder())
        XCTAssertEqual(format.sampleRate, 44_100)
        XCTAssertEqual(format.channelCount, 2)
        XCTAssertGreaterThan(left.count, 80_000, "about 2 s decoded")
        assertTone(left, rate: format.sampleRate)
    }

    func testOggOpusDecodesToTheToneAtItsLevel() throws {
        let (left, format) = try decode(try fixture("tone-1khz", "opus"), with: OggDecoder())
        XCTAssertEqual(format.sampleRate, 48_000)
        XCTAssertEqual(format.channelCount, 2)
        XCTAssertGreaterThan(left.count, 90_000, "about 2 s decoded")
        assertTone(left, rate: format.sampleRate)
    }

    func testAChainedStreamInTheSameFormatPlaysOn() throws {
        // Icecast starts a new logical stream at each track; the second follows the first.
        let once = try fixture("tone-1khz", "opus")
        let (left, format) = try decode(once + once, with: OggDecoder())
        XCTAssertGreaterThan(left.count, 180_000, "both streams decoded")
        assertTone(left, rate: format.sampleRate)
    }

    func testAChainedLinkKeepsTheTailOfTheOneBefore() throws {
        // Both links in one chunk: the converter holds decoded frames of the first when the second
        // begins, and drains them before it resets.
        let once = try fixture("tone-1khz", "opus")
        let (single, _) = try decode(once, with: OggDecoder(), chunk: once.count)
        let (left, format) = try decode(once + once, with: OggDecoder(), chunk: 2 * once.count)
        XCTAssertGreaterThanOrEqual(left.count, 2 * single.count - 960, "no link's tail is lost")
        assertTone(left, rate: format.sampleRate)
    }

    func testOpusAt10And60MsDecodesToTheTone() throws {
        for name in ["tone-1khz-10ms", "tone-1khz-60ms"] {
            let (left, format) = try decode(try fixture(name, "opus"), with: OggDecoder())
            XCTAssertEqual(format.sampleRate, 48_000, name)
            XCTAssertGreaterThan(left.count, 90_000, "\(name): about 2 s decoded")
            assertTone(left, rate: format.sampleRate)
        }
    }

    /// One page per packet, laced in 255-byte segments, so packets of any size can be re-paged.
    private func pages(serial: UInt32, packets: [[UInt8]]) -> [UInt8] {
        var bytes: [UInt8] = []
        for (index, packet) in packets.enumerated() {
            var segments = stride(from: 0, to: packet.count, by: 255).map { Array(packet[$0..<min(packet.count, $0 + 255)]) }
            if packet.count % 255 == 0 { segments.append([]) }
            bytes += page(serial: serial, sequence: UInt32(index), flags: index == 0 ? 0x02 : 0, segments: segments)
        }
        return bytes
    }

    func testAnOpusStreamWhosePacketsChangeDurationDecodes() throws {
        // 10 ms packets for the first second, 60 ms ones for the next, in one logical stream.
        let short = try OggReader().push(try fixture("tone-1khz-10ms", "opus")).map(\.data)
        let long = try OggReader().push(try fixture("tone-1khz-60ms", "opus")).map(\.data)
        let packets = Array(short.prefix(2 + 100)) + Array(long.dropFirst(2 + 17))
        XCTAssertEqual(Set(packets.dropFirst(2).compactMap(OggDecoder.opusFrames)), [480, 2880])
        let (left, format) = try decode(Data(pages(serial: 1, packets: packets)), with: OggDecoder())
        XCTAssertGreaterThan(left.count, 90_000, "about 2 s decoded")
        assertTone(left, rate: format.sampleRate)
    }

    /// `bytes` with its first OpusHead's pre-skip set to `frames`, its page's checksum redone.
    private func settingPreSkip(_ frames: UInt16, in bytes: Data) throws -> (Data, UInt16) {
        var bytes = [UInt8](bytes)
        let head = try XCTUnwrap(bytes.indices.first { Array(bytes[$0..<min(bytes.count, $0 + 8)]) == Array("OpusHead".utf8) })
        let original = UInt16(bytes[head + 10]) | UInt16(bytes[head + 11]) << 8
        bytes[head + 10] = UInt8(frames & 0xFF)
        bytes[head + 11] = UInt8(frames >> 8)
        let segments = Int(bytes[26])
        let length = 27 + segments + bytes[27..<(27 + segments)].reduce(0) { $0 + Int($1) }
        let crc = OggReader.crc(of: bytes[0..<length])
        bytes.replaceSubrange(22..<26, with: (0..<4).map { UInt8((crc >> (8 * $0)) & 0xFF) })
        return (Data(bytes), original)
    }

    func testEachOpusLinkDropsItsPreSkip() throws {
        let once = try fixture("tone-1khz", "opus")
        let (raw, preSkip) = try settingPreSkip(0, in: once)
        XCTAssertGreaterThan(preSkip, 0, "the encoder wrote a pre-skip")
        let packetFrames = try OggReader().push(once).dropFirst(2).compactMap { OggDecoder.opusFrames($0.data) }
        let (untrimmed, _) = try decode(raw, with: OggDecoder())
        // The converter holds a little of an unfinished stream back (its own latency), never a link's warm-up.
        XCTAssertLessThan(Int(packetFrames.reduce(0, +)) - untrimmed.count, Int(preSkip))
        let (trimmed, _) = try decode(once, with: OggDecoder())
        XCTAssertEqual(untrimmed.count - trimmed.count, Int(preSkip))
        // A chained link drops its own.
        let (untrimmedChain, _) = try decode(raw + raw, with: OggDecoder())
        let (trimmedChain, format) = try decode(once + once, with: OggDecoder())
        XCTAssertEqual(untrimmedChain.count - trimmedChain.count, 2 * Int(preSkip))
        assertTone(trimmedChain, rate: format.sampleRate)
    }

    func testAPreSkipLongerThanManyBuffersIsDroppedWhole() throws {
        // OpusHead allows 65,535 frames; all the audio arrives at once, as at the end of a stream.
        let once = try fixture("tone-1khz", "opus")
        let (raw, _) = try settingPreSkip(0, in: once)
        let (long, _) = try settingPreSkip(32_768, in: once)
        let (untrimmed, _) = try decode(raw, with: OggDecoder(), chunk: once.count)
        let (trimmed, _) = try decode(long, with: OggDecoder(), chunk: once.count)
        XCTAssertEqual(untrimmed.count - trimmed.count, 32_768)
    }

    func testAnotherStreamBeforeTheAudioIsIgnored() throws {
        // An Ogg Skeleton stream first, as some servers send: the Opus stream after it plays.
        let skeleton = page(serial: 99, sequence: 0, flags: 0x02, segments: [Array("fishead\u{0}".utf8) + [3, 0]])
        let (left, format) = try decode(Data(skeleton) + (try fixture("tone-1khz", "opus")), with: OggDecoder())
        XCTAssertEqual(format.sampleRate, 48_000)
        assertTone(left, rate: format.sampleRate)
    }

    func testPagesThatKeepFailingTheirChecksumEndTheStream() throws {
        let reader = OggReader()
        var bytes = page(serial: 1, sequence: 0, flags: 0x02, segments: [[1, 2, 3]])
        bytes[22] ^= 0xFF
        var thrown: Error?
        for _ in 0...OggReader.maxBadPages where thrown == nil {
            do { _ = try reader.push(Data(bytes)) } catch { thrown = error }
        }
        XCTAssertEqual(thrown as? DecoderFailure, .decode("\(OggReader.maxBadPages) Ogg pages in a row failed their checksum"))
    }

    func testAStreamThatChangesFormatFails() throws {
        let decoder = OggDecoder()
        let opus = try fixture("tone-1khz", "opus")
        XCTAssertThrowsError(try decode(opus + (try fixture("tone-1khz-flac", "ogg")), with: decoder)) { error in
            XCTAssertEqual(error as? DecoderFailure, .decode("the stream changed format"))
        }
    }

    func testVorbisIsUnsupported() throws {
        XCTAssertThrowsError(try decode(try fixture("tone-vorbis", "ogg"), with: OggDecoder())) { error in
            XCTAssertEqual(error as? DecoderFailure, .unsupported("Ogg Vorbis"))
        }
    }

    // MARK: Pages

    func testPagesAreFoundPastJunkAndAcrossChunks() throws {
        let reader = OggReader()
        let bytes = Data("not a page OggS but no header".utf8) + (try fixture("tone-1khz", "opus"))
        var packets: [OggPacket] = []
        for start in stride(from: 0, to: bytes.count, by: 7) {
            packets += try reader.push(bytes.subdata(in: start..<min(bytes.count, start + 7)))
        }
        XCTAssertEqual(packets.first?.beginsStream, true)
        XCTAssertEqual(packets.first.map { Array($0.data.prefix(8)) }, Array("OpusHead".utf8))
        XCTAssertEqual(packets.filter(\.beginsStream).count, 1)
        XCTAssertGreaterThan(packets.count, 90, "2 s of 20 ms packets and two headers")
    }

    func testAPageWithABadChecksumIsSkipped() throws {
        var bytes = [UInt8](try fixture("tone-1khz", "opus"))
        bytes[40] ^= 0xFF  // inside the first page, the identification header
        let packets = try OggReader().push(Data(bytes))
        XCTAssertFalse(packets.contains { $0.data.starts(with: Array("OpusHead".utf8)) })
        XCTAssertTrue(packets.contains { $0.data.starts(with: Array("OpusTags".utf8)) })
    }

    /// One CRC-correct page carrying `segments` (each at most 255 bytes) as its lacing.
    private func page(serial: UInt32, sequence: UInt32, flags: UInt8, segments: [[UInt8]]) -> [UInt8] {
        var bytes: [UInt8] = Array("OggS".utf8) + [0, flags] + [UInt8](repeating: 0, count: 8)
        for value in [serial, sequence, 0] { bytes += (0..<4).map { UInt8((value >> (8 * $0)) & 0xFF) } }
        bytes.append(UInt8(segments.count))
        bytes += segments.map { UInt8($0.count) }
        bytes += segments.flatMap { $0 }
        let crc = OggReader.crc(of: bytes[...])
        bytes.replaceSubrange(22..<26, with: (0..<4).map { UInt8((crc >> (8 * $0)) & 0xFF) })
        return bytes
    }

    func testManyStreamsLeaveTheReaderBounded() throws {
        // Each page opens a new stream and leaves a packet unfinished (a 255-byte segment ends it not).
        let reader = OggReader()
        let unfinished = [UInt8](repeating: 0xAA, count: 255)
        for serial in 0..<2000 {
            let bytes = page(serial: UInt32(serial), sequence: 0, flags: 0x02, segments: Array(repeating: unfinished, count: 200))
            XCTAssertTrue(try reader.push(Data(bytes)).isEmpty)
        }
        XCTAssertLessThanOrEqual(reader.retainedBytes, OggReader.maxStreams * 200 * 255)
    }

    func testOneStreamsEndlessPacketFails() throws {
        let reader = OggReader()
        let unfinished = [UInt8](repeating: 0xAA, count: 255)
        var thrown: Error?
        for sequence in 0..<100 where thrown == nil {
            let bytes = page(serial: 7, sequence: UInt32(sequence), flags: sequence == 0 ? 0x02 : 0x01,
                             segments: Array(repeating: unfinished, count: 255))
            do { _ = try reader.push(Data(bytes)) } catch { thrown = error }
        }
        XCTAssertEqual(thrown as? DecoderFailure, .decode("an Ogg packet over \(OggReader.maxPacket) bytes"))
    }

    func testAContinuationWithoutItsStartIsDropped() throws {
        let reader = OggReader()
        let half = [UInt8](repeating: 1, count: 255)
        // Joined mid-stream: the first page continues a packet whose start was never seen.
        var packets = try reader.push(Data(page(serial: 3, sequence: 9, flags: 0x01, segments: [half, [2, 2], [3]])))
        XCTAssertEqual(packets.map(\.data), [[3]], "the orphaned tail is dropped, the next packet kept")
        // A gap in the page numbers loses the packet in progress too.
        _ = try reader.push(Data(page(serial: 3, sequence: 10, flags: 0, segments: [half])))
        packets = try reader.push(Data(page(serial: 3, sequence: 12, flags: 0x01, segments: [[4], [5]])))
        XCTAssertEqual(packets.map(\.data), [[5]])
    }

    func testAFirstPacketSpanningPagesStillBeginsTheStream() throws {
        let reader = OggReader()
        let start = [UInt8](repeating: 9, count: 255)
        XCTAssertTrue(try reader.push(Data(page(serial: 5, sequence: 0, flags: 0x02, segments: [start]))).isEmpty)
        let packets = try reader.push(Data(page(serial: 5, sequence: 1, flags: 0x01, segments: [[1], [2]])))
        XCTAssertEqual(packets.map(\.beginsStream), [true, false])
        XCTAssertEqual(packets.first?.data.count, 256)
    }

    func testAFirstPacketLostWithItsContinuationBeginsNothing() throws {
        let reader = OggReader()
        let start = [UInt8](repeating: 9, count: 255)
        XCTAssertTrue(try reader.push(Data(page(serial: 5, sequence: 0, flags: 0x02, segments: [start]))).isEmpty)
        // A gap in the page numbers: the first packet is lost, and the next whole one is not a start.
        let packets = try reader.push(Data(page(serial: 5, sequence: 2, flags: 0x01, segments: [[1], [2]])))
        XCTAssertEqual(packets.map(\.data), [[2]])
        XCTAssertEqual(packets.map(\.beginsStream), [false])
    }

    func testOpusPacketDurationsComeFromTheTOC() {
        XCTAssertEqual(OggDecoder.opusFrames([0xFC]), 960, "CELT 20 ms, one frame")
        XCTAssertEqual(OggDecoder.opusFrames([0xFD]), 1920, "CELT 20 ms, two frames")
        XCTAssertEqual(OggDecoder.opusFrames([0x08]), 960, "SILK 20 ms")
        XCTAssertEqual(OggDecoder.opusFrames([0xFF, 0x03]), 2880, "code 3, three frames")
        XCTAssertNil(OggDecoder.opusFrames([0xFF]), "code 3 without its count")
        XCTAssertNil(OggDecoder.opusFrames([0xFF, 0x3F]), "over 120 ms")
        XCTAssertNil(OggDecoder.opusFrames([]))
    }

    // MARK: Formats and playlists

    func testResponsesAreAudioOggOrAPlaylist() throws {
        let live = try XCTUnwrap(URL(string: "https://example.com/live"))
        XCTAssertEqual(RadioDecoder.format(mimeType: "application/ogg", url: live), .ogg)
        XCTAssertEqual(RadioDecoder.format(mimeType: "audio/ogg", url: live), .ogg)
        XCTAssertEqual(RadioDecoder.format(mimeType: "audio/x-scpls", url: live), .playlist)
        XCTAssertEqual(RadioDecoder.format(mimeType: "audio/x-mpegurl", url: live), .playlist)
        XCTAssertEqual(RadioDecoder.format(mimeType: "audio/mpeg", url: live), .audioFile(kAudioFileMP3Type))
        let pls = try XCTUnwrap(URL(string: "https://example.com/listen.pls"))
        XCTAssertEqual(RadioDecoder.format(mimeType: "text/plain", url: pls), .playlist)
        let opus = try XCTUnwrap(URL(string: "https://example.com/stream.opus"))
        XCTAssertEqual(RadioDecoder.format(mimeType: "application/octet-stream", url: opus), .ogg)
        XCTAssertNil(RadioDecoder.format(mimeType: "text/html", url: live))
        XCTAssertNil(RadioDecoder.format(mimeType: "video/mp4", url: live))
    }

    func testAPlaylistNamesItsFirstStream() throws {
        let first = try XCTUnwrap(URL(string: "https://one.example.com/stream"))
        XCTAssertEqual(
            RadioPlaylist.read("[playlist]\nFile2=https://two.example.com/s\nFile1=https://one.example.com/stream\n"),
            .stream(first)
        )
        XCTAssertEqual(RadioPlaylist.read("#EXTM3U\n#EXTINF:-1,One\nhttps://one.example.com/stream\n"), .stream(first))
        XCTAssertEqual(RadioPlaylist.read("\r\n  https://one.example.com/stream  \r\n"), .stream(first))
        XCTAssertEqual(RadioPlaylist.read("#EXTM3U\n#EXT-X-VERSION:3\nchunk.ts\n"), .hls)
        XCTAssertEqual(RadioPlaylist.read("[playlist]\nNumberOfEntries=0\n"), .empty)
        XCTAssertEqual(RadioPlaylist.read("#EXTM3U\nnot a url\nftp://example.com/x\n"), .empty)
        // The radio plays HTTPS only, so an HTTPS entry is preferred to an earlier HTTP one.
        XCTAssertEqual(
            RadioPlaylist.read("[playlist]\nFile1=http://one.example.com/stream\nFile2=https://one.example.com/stream\n"),
            .stream(first)
        )
        XCTAssertEqual(RadioPlaylist.read("\u{FEFF}[playlist]\nFile1=https://one.example.com/stream\n"), .stream(first))
        let insecure = try XCTUnwrap(URL(string: "http://one.example.com/stream"))
        // Read as written: the stream refuses anything but HTTPS when it follows it.
        XCTAssertEqual(RadioPlaylist.read("http://one.example.com/stream"), .stream(insecure))
    }
}
