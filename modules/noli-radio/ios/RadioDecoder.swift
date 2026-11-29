import AudioToolbox
import AVFoundation

/// Why the radio's own decoder cannot play a stream. `unsupported` streams are
/// handed to AVPlayer instead; the others are failures of a stream it can read.
enum DecoderFailure: Error, CustomStringConvertible, Equatable {
    case unsupported(String)
    case parse(OSStatus)
    case decode(String)

    var description: String {
        switch self {
        case .unsupported(let what): return "The visualizer cannot decode \(what)."
        case .parse(let status): return "The stream could not be parsed (OSStatus \(status))."
        case .decode(let message): return "The stream could not be decoded: \(message)"
        }
    }
}

/// What `RadioStream` needs of its decoder (a test double can make it fail).
protocol RadioDecoding: AnyObject {
    /// The PCM format `decode` writes, once the stream's format is known.
    var output: AVAudioFormat? { get }
    var isReady: Bool { get }
    /// Bytes parsed but not yet decoded.
    var pendingBytes: Int { get }
    func feed(_ data: Data) throws
    func decode(into buffer: AVAudioPCMBuffer) throws -> AVAudioFrameCount
}

/// A live stream's bytes in, PCM out: `AudioFileStream` finds the packets,
/// `AVAudioConverter` decodes them to float at the stream's own rate, at most
/// two channels. Synchronous and single-threaded (the stream's queue, or a
/// test), so it can be fed known bytes and checked without a network or a
/// clock. Packets wait here compressed: nothing is decoded before it is due to
/// play.
final class RadioDecoder: RadioDecoding {
    /// Packets one conversion pass hands the converter.
    private static let packetsPerPass = 64

    private var stream: AudioFileStreamID?
    private var parseError: OSStatus = noErr
    private(set) var output: AVAudioFormat?
    private var converter: AVAudioConverter?
    /// The converter's input format, kept here: the converter's own property
    /// takes its lock, which its input block already holds.
    private var input: AVAudioFormat?
    private var sourceFormat = AudioStreamBasicDescription()

    /// Compressed bytes not yet decoded, and their packets (offsets into `bytes`).
    private var bytes: [UInt8] = []
    private var packets: [AudioStreamPacketDescription] = []
    private var consumedBytes = 0
    private var consumedPackets = 0
    private var largestPacket = 0
    private var compressed: AVAudioCompressedBuffer?
    private var linear: AVAudioPCMBuffer?

    /// Bytes parsed but not yet decoded.
    var pendingBytes: Int { bytes.count - consumedBytes }
    var isReady: Bool { output != nil }

    init(typeHint: AudioFileTypeID) throws {
        let status = AudioFileStreamOpen(
            Unmanaged.passUnretained(self).toOpaque(), decoderProperty, decoderPackets, typeHint, &stream
        )
        guard status == noErr else { throw DecoderFailure.parse(status) }
    }

    deinit {
        if let stream { AudioFileStreamClose(stream) }
    }

    private static let mimeTypes: [String: AudioFileTypeID] = [
        "audio/mpeg": kAudioFileMP3Type, "audio/mp3": kAudioFileMP3Type, "audio/mpeg3": kAudioFileMP3Type,
        "audio/x-mpeg": kAudioFileMP3Type, "audio/x-mp3": kAudioFileMP3Type,
        "audio/aac": kAudioFileAAC_ADTSType, "audio/aacp": kAudioFileAAC_ADTSType,
        "audio/x-aac": kAudioFileAAC_ADTSType, "audio/x-aacp": kAudioFileAAC_ADTSType,
        "audio/x-caf": kAudioFileCAFType, "audio/wav": kAudioFileWAVEType, "audio/x-wav": kAudioFileWAVEType,
        "audio/wave": kAudioFileWAVEType, "audio/flac": kAudioFileFLACType, "audio/x-flac": kAudioFileFLACType
    ]
    private static let extensions: [String: AudioFileTypeID] = [
        "mp3": kAudioFileMP3Type, "aac": kAudioFileAAC_ADTSType, "caf": kAudioFileCAFType
    ]
    /// Containers `AudioFileStream` cannot parse (Ogg) and playlists, by MIME type fragment or extension.
    private static let foreignTypes = ["ogg", "opus", "mpegurl", "scpls", "video/", "text/"]
    private static let foreignExtensions: Set<String> = ["ogg", "oga", "opus", "m3u", "m3u8", "pls"]

    /// The `AudioFileStream` type for a response's MIME type (or, failing
    /// that, the URL's extension), 0 to let it sniff, or nil for containers it
    /// cannot parse (Ogg, playlists), which AVPlayer plays instead.
    static func typeHint(mimeType: String?, url: URL) -> AudioFileTypeID? {
        let mime = mimeType?.lowercased() ?? ""
        if let type = mimeTypes[mime] { return type }
        let pathExtension = url.pathExtension.lowercased()
        let foreign = foreignTypes.contains { mime.contains($0) } || foreignExtensions.contains(pathExtension)
        if foreign { return nil }
        return extensions[pathExtension] ?? 0
    }

    /// Parses `data`; complete packets wait for `decode`.
    func feed(_ data: Data) throws {
        guard let stream else { return }
        let status = data.withUnsafeBytes { raw in
            AudioFileStreamParseBytes(stream, UInt32(raw.count), raw.baseAddress, [])
        }
        if parseError != noErr { throw DecoderFailure.unsupported("this stream (OSStatus \(parseError))") }
        guard status == noErr else { throw DecoderFailure.parse(status) }
    }

    /// Decodes into `buffer` (of `output`'s format) up to its capacity; the
    /// frames written, 0 when no packets are waiting.
    func decode(into buffer: AVAudioPCMBuffer) throws -> AVAudioFrameCount {
        guard let converter else { return 0 }
        buffer.frameLength = 0
        var failure: NSError?
        let status = converter.convert(to: buffer, error: &failure) { [self] _, inputStatus in
            guard let input = nextInput() else {
                inputStatus.pointee = .noDataNow
                return nil
            }
            inputStatus.pointee = .haveData
            return input
        }
        if status == .error {
            throw DecoderFailure.decode(failure?.localizedDescription ?? "unknown error")
        }
        compact()
        return buffer.frameLength
    }

    // MARK: Parsing callbacks

    fileprivate func propertyChanged(_ stream: AudioFileStreamID, _ property: AudioFileStreamPropertyID) {
        guard property == kAudioFileStreamProperty_ReadyToProducePackets, output == nil else { return }
        do {
            try prepareConverter(stream)
        } catch {
            parseError = kAudioFileStreamError_UnsupportedDataFormat
        }
    }

    fileprivate func received(
        _ count: UInt32, _ packetCount: UInt32, _ data: UnsafeRawPointer,
        _ descriptions: UnsafeMutablePointer<AudioStreamPacketDescription>?
    ) {
        let base = Int64(bytes.count)
        bytes.append(contentsOf: UnsafeRawBufferPointer(start: data, count: Int(count)))
        guard let descriptions else {
            // Constant bit rate (linear PCM): fixed-size packets.
            let size = max(1, Int(sourceFormat.mBytesPerPacket))
            for index in 0..<(Int(count) / size) {
                packets.append(AudioStreamPacketDescription(
                    mStartOffset: base + Int64(index * size), mVariableFramesInPacket: 0, mDataByteSize: UInt32(size)
                ))
            }
            return
        }
        for index in 0..<Int(packetCount) {
            var packet = descriptions[index]
            packet.mStartOffset += base
            largestPacket = max(largestPacket, Int(packet.mDataByteSize))
            packets.append(packet)
        }
    }

    // MARK: Decoding

    private func prepareConverter(_ stream: AudioFileStreamID) throws {
        var format = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        guard AudioFileStreamGetProperty(stream, kAudioFileStreamProperty_DataFormat, &size, &format) == noErr
        else { throw DecoderFailure.unsupported("this stream's format") }
        format = Self.richestLayer(stream) ?? format
        sourceFormat = format
        guard let source = AVAudioFormat(streamDescription: &format),
              let pcm = AVAudioFormat(
                  commonFormat: .pcmFormatFloat32, sampleRate: format.mSampleRate,
                  channels: AVAudioChannelCount(min(2, max(1, format.mChannelsPerFrame))), interleaved: false
              ),
              let converter = AVAudioConverter(from: source, to: pcm)
        else { throw DecoderFailure.unsupported("this stream's format") }
        converter.downmix = true
        if let cookie = Self.magicCookie(stream) { converter.magicCookie = cookie }
        var upper: UInt32 = 0
        size = UInt32(MemoryLayout<UInt32>.size)
        if AudioFileStreamGetProperty(stream, kAudioFileStreamProperty_PacketSizeUpperBound, &size, &upper) == noErr {
            largestPacket = max(largestPacket, Int(upper))
        }
        self.converter = converter
        input = source
        output = pcm
    }

    /// HE-AAC streams list their SBR layer first; the plain data format would decode at half the rate.
    private static func richestLayer(_ stream: AudioFileStreamID) -> AudioStreamBasicDescription? {
        var size: UInt32 = 0
        guard AudioFileStreamGetPropertyInfo(stream, kAudioFileStreamProperty_FormatList, &size, nil) == noErr,
              size > 0 else { return nil }
        let count = Int(size) / MemoryLayout<AudioFormatListItem>.size
        var items = [AudioFormatListItem](repeating: AudioFormatListItem(), count: count)
        guard AudioFileStreamGetProperty(stream, kAudioFileStreamProperty_FormatList, &size, &items) == noErr
        else { return nil }
        return items.first?.mASBD
    }

    private static func magicCookie(_ stream: AudioFileStreamID) -> Data? {
        var size: UInt32 = 0
        guard AudioFileStreamGetPropertyInfo(stream, kAudioFileStreamProperty_MagicCookieData, &size, nil) == noErr,
              size > 0 else { return nil }
        var cookie = Data(count: Int(size))
        let status = cookie.withUnsafeMutableBytes { raw in
            AudioFileStreamGetProperty(stream, kAudioFileStreamProperty_MagicCookieData, &size, raw.baseAddress!)
        }
        return status == noErr ? cookie : nil
    }

    /// The next waiting packets as converter input, or nil when none wait.
    private func nextInput() -> AVAudioBuffer? {
        let available = packets.count - consumedPackets
        guard available > 0, let input else { return nil }
        if sourceFormat.mFormatID == kAudioFormatLinearPCM {
            return nextLinear(input, available: available)
        }
        let count = min(available, Self.packetsPerPass)
        let size = max(largestPacket, 1)
        if compressed == nil || compressed!.maximumPacketSize < size {
            compressed = AVAudioCompressedBuffer(
                format: input, packetCapacity: AVAudioPacketCount(Self.packetsPerPass),
                maximumPacketSize: size
            )
        }
        guard let buffer = compressed, let descriptions = buffer.packetDescriptions else { return nil }
        var written: Int64 = 0
        for index in 0..<count {
            let packet = packets[consumedPackets + index]
            let length = Int(packet.mDataByteSize)
            bytes.withUnsafeBufferPointer { source in
                buffer.data.advanced(by: Int(written))
                    .copyMemory(from: source.baseAddress!.advanced(by: Int(packet.mStartOffset)), byteCount: length)
            }
            descriptions[index] = AudioStreamPacketDescription(
                mStartOffset: written, mVariableFramesInPacket: packet.mVariableFramesInPacket,
                mDataByteSize: packet.mDataByteSize
            )
            written += Int64(length)
        }
        buffer.packetCount = AVAudioPacketCount(count)
        buffer.byteLength = UInt32(written)
        consume(packets: count, through: packets[consumedPackets + count - 1])
        return buffer
    }

    /// Linear PCM sources (local files in tests): frames copied as they are.
    private func nextLinear(_ format: AVAudioFormat, available: Int) -> AVAudioBuffer? {
        let frames = min(available, 4096)
        if linear == nil {
            linear = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4096)
        }
        guard let buffer = linear else { return nil }
        let frameBytes = Int(sourceFormat.mBytesPerPacket)
        let list = UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList)
        guard let target = list.first?.mData else { return nil }
        let start = Int(packets[consumedPackets].mStartOffset)
        bytes.withUnsafeBufferPointer { source in
            target.copyMemory(from: source.baseAddress!.advanced(by: start), byteCount: frames * frameBytes)
        }
        buffer.frameLength = AVAudioFrameCount(frames)
        list[0].mDataByteSize = UInt32(frames * frameBytes)
        consume(packets: frames, through: packets[consumedPackets + frames - 1])
        return buffer
    }

    private func consume(packets count: Int, through last: AudioStreamPacketDescription) {
        consumedPackets += count
        consumedBytes = Int(last.mStartOffset) + Int(last.mDataByteSize)
    }

    /// Drops decoded bytes once they are most of the store, so it does not grow with the stream.
    private func compact() {
        guard consumedBytes > 65_536, consumedBytes * 2 > bytes.count else { return }
        bytes.removeFirst(consumedBytes)
        packets.removeFirst(consumedPackets)
        let shift = Int64(consumedBytes)
        for index in packets.indices { packets[index].mStartOffset -= shift }
        consumedBytes = 0
        consumedPackets = 0
    }
}

private let decoderProperty: AudioFileStream_PropertyListenerProc = { client, stream, property, _ in
    Unmanaged<RadioDecoder>.fromOpaque(client).takeUnretainedValue().propertyChanged(stream, property)
}

private let decoderPackets: AudioFileStream_PacketsProc = { client, count, packetCount, data, descriptions in
    Unmanaged<RadioDecoder>.fromOpaque(client).takeUnretainedValue().received(count, packetCount, data, descriptions)
}
