import AudioToolbox
import AVFoundation

/// One Ogg packet and the logical stream it belongs to.
struct OggPacket: Equatable {
    let serial: UInt32
    let data: [UInt8]
    /// The first packet of its logical stream (a beginning-of-stream page).
    let beginsStream: Bool
}

/// Ogg pages in, whole packets out, fed a live stream's bytes in any chunks. Pages are
/// found by their capture pattern and checked against their CRC, so a stream joined mid-page
/// resynchronises at the next page. A packet may span pages. The memory it holds is bounded
/// whatever a station sends: unfinished packets past `maxRetained` in all fail the stream, and
/// only the `maxStreams` most recent logical streams are followed.
final class OggReader {
    static let maxPacket = 1 << 20
    static let maxRetained = 1 << 20
    static let maxStreams = 4
    /// Pages in a row that fail their checksum before the stream is not Ogg: each costs a CRC.
    static let maxBadPages = 64
    private static let headerSize = 27
    private var badPages = 0

    private var buffer: [UInt8] = []
    /// Per logical stream: the packet continued on the next page, and the page number that continues it.
    private var partial: [UInt32: [UInt8]] = [:]
    private var nextSequence: [UInt32: UInt32] = [:]
    /// Streams whose first packet has been read, and those whose first packet spans pages.
    private var begun: Set<UInt32> = []
    private var opening: Set<UInt32> = []
    /// The streams followed, least recently seen first.
    private var recent: [UInt32] = []

    /// Bytes held in unfinished packets, across streams.
    var retainedBytes: Int { partial.values.reduce(0) { $0 + $1.count } }

    func push(_ data: Data) throws -> [OggPacket] {
        buffer.append(contentsOf: data)
        var packets: [OggPacket] = []
        while let page = try nextPage() { packets.append(contentsOf: try read(page)) }
        return packets
    }

    private struct Page {
        let flags: UInt8
        let serial: UInt32
        let sequence: UInt32
        let lacing: ArraySlice<UInt8>
        let body: ArraySlice<UInt8>
    }

    /// The next whole, intact page, dropping anything before it; nil until one has arrived.
    private func nextPage() throws -> Page? {
        while true {
            guard let start = Self.capture(in: buffer) else {
                // Keep a possible pattern's beginning for the next chunk.
                buffer.removeFirst(max(0, buffer.count - 3))
                return nil
            }
            if start > 0 { buffer.removeFirst(start) }
            guard buffer.count >= Self.headerSize else { return nil }
            let segments = Int(buffer[26])
            guard buffer.count >= Self.headerSize + segments else { return nil }
            let lacing = buffer[Self.headerSize..<(Self.headerSize + segments)]
            let length = Self.headerSize + segments + lacing.reduce(0) { $0 + Int($1) }
            guard buffer.count >= length else { return nil }
            guard buffer[4] == 0, buffer[5] & 0xF8 == 0, Self.crc(of: buffer[0..<length]) == Self.storedCRC(buffer) else {
                badPages += 1
                guard badPages <= Self.maxBadPages else {
                    throw DecoderFailure.decode("\(Self.maxBadPages) Ogg pages in a row failed their checksum")
                }
                buffer.removeFirst(4)
                continue
            }
            badPages = 0
            let page = Page(
                flags: buffer[5],
                serial: Self.uint32(buffer, at: 14),
                sequence: Self.uint32(buffer, at: 18),
                lacing: ArraySlice(lacing),
                body: ArraySlice(buffer[(Self.headerSize + segments)..<length])
            )
            buffer.removeFirst(length)
            return page
        }
    }

    private func read(_ page: Page) throws -> [OggPacket] {
        let serial = page.serial
        let continued = page.flags & 0x01 != 0
        let beginning = page.flags & 0x02 != 0
        let ending = page.flags & 0x04 != 0
        follow(serial)
        if beginning {
            begun.remove(serial)
            opening.remove(serial)
        }
        // A continuation is only whole after the page before it: a gap or a lost start drops it.
        let held = partial.removeValue(forKey: serial)
        var dropping = continued && (held == nil || nextSequence[serial] != page.sequence)
        // A first packet that spanned pages and is lost with its continuation began nothing.
        if held != nil, dropping || !continued { opening.remove(serial) }
        var packet = continued && !dropping ? held ?? [] : []
        nextSequence[serial] = page.sequence &+ 1
        var packets: [OggPacket] = []
        var offset = page.body.startIndex
        for lace in page.lacing {
            if !dropping { packet.append(contentsOf: page.body[offset..<(offset + Int(lace))]) }
            offset += Int(lace)
            guard packet.count <= Self.maxPacket else {
                throw DecoderFailure.decode("an Ogg packet over \(Self.maxPacket) bytes")
            }
            guard lace < 255 else { continue }
            if dropping {
                dropping = false
                continue
            }
            let first = (beginning && !begun.contains(serial)) || opening.remove(serial) != nil
            begun.insert(serial)
            packets.append(OggPacket(serial: serial, data: packet, beginsStream: first))
            packet = []
        }
        if !packet.isEmpty, !dropping {
            partial[serial] = packet
            if beginning, !begun.contains(serial) { opening.insert(serial) }
        }
        if ending { forget(serial) }
        guard partial.values.reduce(0, { $0 + $1.count }) <= Self.maxRetained else {
            throw DecoderFailure.decode("Ogg streams holding over \(Self.maxRetained) bytes of unfinished packets")
        }
        return packets
    }

    /// Marks `serial` as just seen, letting go of the least recent stream past `maxStreams`.
    private func follow(_ serial: UInt32) {
        recent.removeAll { $0 == serial }
        recent.append(serial)
        while recent.count > Self.maxStreams { forget(recent.removeFirst()) }
    }

    private func forget(_ serial: UInt32) {
        partial[serial] = nil
        nextSequence[serial] = nil
        begun.remove(serial)
        opening.remove(serial)
    }

    private static func capture(in bytes: [UInt8]) -> Int? {
        guard bytes.count >= 4 else { return nil }
        for index in 0...(bytes.count - 4)
        where bytes[index] == 0x4F && bytes[index + 1] == 0x67 && bytes[index + 2] == 0x67 && bytes[index + 3] == 0x53 {
            return index
        }
        return nil
    }

    private static func uint32(_ bytes: [UInt8], at offset: Int) -> UInt32 {
        (0..<4).reduce(UInt32(0)) { $0 | UInt32(bytes[offset + $1]) << (8 * $1) }
    }

    private static func storedCRC(_ bytes: [UInt8]) -> UInt32 { uint32(bytes, at: 22) }

    private static let crcTable: [UInt32] = (0..<256).map { index in
        var value = UInt32(index) << 24
        for _ in 0..<8 { value = value & 0x8000_0000 != 0 ? (value << 1) ^ 0x04C1_1DB7 : value << 1 }
        return value
    }

    /// Ogg's CRC-32 of a page, its own CRC field read as zero.
    static func crc(of page: ArraySlice<UInt8>) -> UInt32 {
        var crc: UInt32 = 0
        for (position, byte) in page.enumerated() {
            let value = (22..<26).contains(position) ? 0 : byte
            crc = (crc << 8) ^ crcTable[Int(((crc >> 24) ^ UInt32(value)) & 0xFF)]
        }
        return crc
    }
}

/// An Ogg stream through the radio's own decoder: FLAC in Ogg as the native FLAC stream it
/// wraps, Opus packet by packet through AudioToolbox's Opus decoder. iOS has no Vorbis decoder,
/// so Vorbis fails as unsupported. A stream that chains a new logical stream in the same
/// format plays on; one that changes format mid-stream fails.
final class OggDecoder: RadioDecoding {
    private enum Codec: Equatable {
        case flac(rate: Int, channels: Int, bits: Int)
        case opus(channels: Int)
    }

    private let reader = OggReader()
    private var inner: RadioDecoder?
    private var codec: Codec?
    private var serial: UInt32?
    /// After a chained stream in the same format: its header packets are skipped.
    private var skippingHeaders = false
    /// The Opus link's pre-skip (RFC 7845 §5.1): the decoder's warm-up at 48 kHz, dropped from its start.
    private var preSkip: AVAudioFrameCount = 0

    var output: AVAudioFormat? { inner?.output }
    var isReady: Bool { inner?.isReady ?? false }
    var pendingBytes: Int { inner?.pendingBytes ?? 0 }

    func feed(_ data: Data) throws {
        for packet in try reader.push(data) { try handle(packet) }
    }

    func decode(into buffer: AVAudioPCMBuffer) throws -> AVAudioFrameCount {
        try inner?.decode(into: buffer) ?? 0
    }

    private func handle(_ packet: OggPacket) throws {
        if packet.beginsStream {
            try begin(packet)
            return
        }
        guard packet.serial == serial, let codec, let inner else { return }
        switch codec {
        case .flac:
            // A FLAC frame starts with its sync code; a chained stream's metadata blocks don't.
            if skippingHeaders {
                guard packet.data.first == 0xFF else { return }
                skippingHeaders = false
            }
            try inner.feed(Data(packet.data))
        case .opus:
            if skippingHeaders || Self.isOpusTags(packet.data) {
                skippingHeaders = false
                return
            }
            guard packet.data.count <= Self.maxOpusPacket, let frames = Self.opusFrames(packet.data) else { return }
            inner.append(packet: packet.data, frames: frames)
        }
    }

    private func begin(_ packet: OggPacket) throws {
        let next: Codec
        let bytes = packet.data
        if bytes.count >= 13 + 38, bytes[0] == 0x7F, Array(bytes[1..<5]) == Array("FLAC".utf8),
           Array(bytes[9..<13]) == Array("fLaC".utf8) {
            // STREAMINFO's data starts after its 4-byte block header; its format is at bytes 10 to 13.
            let info = Array(bytes[17..<51])
            next = .flac(
                rate: Int(info[10]) << 12 | Int(info[11]) << 4 | Int(info[12]) >> 4,
                channels: Int((info[12] >> 1) & 0x07) + 1,
                bits: Int((info[12] & 0x01) << 4 | info[13] >> 4) + 1
            )
        } else if bytes.count >= 19, Array(bytes[0..<8]) == Array("OpusHead".utf8) {
            let channels = Int(bytes[9])
            guard bytes[18] == 0, (1...2).contains(channels) else {
                throw DecoderFailure.unsupported("multichannel Opus")
            }
            preSkip = AVAudioFrameCount(bytes[10]) | AVAudioFrameCount(bytes[11]) << 8
            next = .opus(channels: channels)
        } else if bytes.count >= 7, bytes[0] == 0x01, Array(bytes[1..<7]) == Array("vorbis".utf8) {
            throw DecoderFailure.unsupported("Ogg Vorbis")
        } else {
            // Another stream alongside the audio (Ogg Skeleton, metadata): not the radio's. If no audio
            // follows, the stream shows no format and fails as unsupported at the sniff limit.
            return
        }
        serial = packet.serial
        if let codec {
            guard codec == next else { throw DecoderFailure.decode("the stream changed format") }
            skippingHeaders = true
            if case .opus = next { inner?.restartStream(skipping: preSkip) }
            return
        }
        codec = next
        switch next {
        case .flac:
            let decoder = try RadioDecoder(typeHint: kAudioFileFLACType)
            // The native stream: its marker and STREAMINFO, then the packets that follow.
            try decoder.feed(Data(bytes[9...]))
            inner = decoder
        case .opus(let channels):
            let decoder = try RadioDecoder(packetFormat: Self.opusFormat(channels: channels))
            decoder.skipLeading(preSkip)
            inner = decoder
        }
    }

    /// RFC 6716's largest packet: 48 frames of at most 1275 bytes.
    static let maxOpusPacket = 48 * 1275

    static func opusFormat(channels: Int) -> AudioStreamBasicDescription {
        AudioStreamBasicDescription(
            mSampleRate: 48_000, mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0,
            // 0: packets vary (2.5 to 120 ms), each described by its own frame count. A fixed 960
            // makes the decoder refuse any packet that is not 20 ms.
            mFramesPerPacket: 0, mBytesPerFrame: 0, mChannelsPerFrame: UInt32(channels),
            mBitsPerChannel: 0, mReserved: 0
        )
    }

    private static func isOpusTags(_ bytes: [UInt8]) -> Bool {
        bytes.count >= 8 && Array(bytes[0..<8]) == Array("OpusTags".utf8)
    }

    /// An Opus packet's duration at 48 kHz, from its TOC byte (RFC 6716 §3.1); nil if malformed.
    static func opusFrames(_ packet: [UInt8]) -> UInt32? {
        guard let toc = packet.first else { return nil }
        let config = Int(toc >> 3)
        let frameSize: UInt32
        switch config {
        case 0...11: frameSize = [480, 960, 1920, 2880][config % 4]
        case 12...15: frameSize = [480, 960][config % 2]
        default: frameSize = [120, 240, 480, 960][config % 4]
        }
        let count: UInt32
        switch toc & 0x03 {
        case 0: count = 1
        case 1, 2: count = 2
        default:
            guard packet.count >= 2 else { return nil }
            count = UInt32(packet[1] & 0x3F)
        }
        let frames = frameSize * count
        return frames > 0 && frames <= 5760 ? frames : nil
    }
}
