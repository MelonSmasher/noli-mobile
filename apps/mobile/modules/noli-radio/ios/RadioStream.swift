import AVFoundation
import Foundation

/// A live stream played by the radio itself: one HTTPS
/// connection whose bytes `RadioDecoder` decodes once, played by an
/// `AVAudioPlayerNode`. The visualizer reads that same PCM through a tap on the
/// node, installed only while a trace is on screen, so a closed player sheet,
/// a backgrounded app or reduced motion costs nothing beyond playback.
/// AVPlayer's `MTAudioProcessingTap` never sees progressive streams: they
/// expose no tappable track.
///
/// Everything but the controls' entry points runs on `queue`; the controls
/// wait for it (`sync`) so the audio session never deactivates under running I/O.
final class RadioStream: NSObject, RadioOutput, URLSessionDataDelegate, @unchecked Sendable {
    /// Decoded audio kept scheduled ahead of the output, and what starts it.
    static let aheadSeconds = 1.0
    /// Frames per decoded buffer (about 90 ms at 44.1 kHz).
    static let bufferFrames: AVAudioFrameCount = 4096
    /// Undecoded bytes past which the connection is held (flow control); it reads again below half.
    static let highWater = 8 << 20
    /// Bytes read before the stream must have shown its format.
    static let sniffLimit = 256 << 10

    /// The stream's URL, or the one its playlist named.
    private var url: URL
    private let samples: RadioSamples
    private let events: (OutputEvent) -> Void
    private let queue = DispatchQueue(label: "codes.noli.mobile.radio.stream", qos: .userInitiated)
    private var session: URLSession?
    private var task: URLSessionDataTask?
    private var decoder: RadioDecoding?
    private let makeDecoder: (StreamFormat) throws -> RadioDecoding
    /// URL protocols tried before the system's: nil but in tests, which answer requests themselves.
    private let protocolClasses: [AnyClass]?
    /// A playlist's text while it arrives, and how many playlists led here.
    private var playlist: [UInt8]?
    private var playlistHops = 0
    /// A response's first bytes, held until there are four to check for Ogg.
    private var head: Data?
    private let startEngine: (AVAudioEngine) throws -> Void
    private let engine = AVAudioEngine()
    private let node = AVAudioPlayerNode()
    private var connected = false
    private var free: [AVAudioPCMBuffer] = []
    private var scheduledFrames: AVAudioFrameCount = 0
    private var scheduledBuffers = 0
    /// Advances when the node is flushed, so the old buffers' completions only return them to `free`.
    private var epoch = 0
    private var wantsPlay = true
    private var started = false
    private var suspended = false
    /// Why the source stopped (nil: still reading; "" the stream ended).
    private var sourceEnd: String?
    private var reported = false
    private var closed = false
    private var wantsTap = false
    private var tapping = false
    private var readBytes = 0
    private let playedLock = NSLock()
    private var playedFrames: Double = 0
    private var rate: Double = 0
    private var configurationObserver: NSObjectProtocol?

    /// `makeDecoder`, `startEngine` and `protocolClasses` are the real ones but in tests.
    init(
        url: URL, volume: Float, sampling: Bool, samples: RadioSamples,
        makeDecoder: @escaping (StreamFormat) throws -> RadioDecoding = RadioStream.decoder(for:),
        startEngine: @escaping (AVAudioEngine) throws -> Void = { try $0.start() },
        protocolClasses: [AnyClass]? = nil,
        events: @escaping (OutputEvent) -> Void
    ) {
        self.url = url
        self.samples = samples
        self.makeDecoder = makeDecoder
        self.protocolClasses = protocolClasses
        self.startEngine = startEngine
        self.events = events
        super.init()
        wantsTap = sampling
        engine.attach(node)
        node.volume = volume
        configurationObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
        ) { [weak self] _ in
            self?.queue.async { self?.configurationChanged() }
        }
    }

    /// Opens the connection. Separate from init so the player holds the stream before its first event.
    func start() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        configuration.timeoutIntervalForRequest = 30
        configuration.networkServiceType = .avStreaming
        // No cookies either way, across redirects too: the radio's requests carry no credentials.
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpCookieStorage = nil
        if let protocolClasses { configuration.protocolClasses = protocolClasses + (configuration.protocolClasses ?? []) }
        let delegateQueue = OperationQueue()
        delegateQueue.underlyingQueue = queue
        delegateQueue.maxConcurrentOperationCount = 1
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: delegateQueue)
        queue.sync {
            self.session = session
            connect(to: url)
        }
    }

    /// The decoder for a response's format; a playlist is read here, never decoded.
    static func decoder(for format: StreamFormat) throws -> RadioDecoding {
        switch format {
        case .audioFile(let type): return try RadioDecoder(typeHint: type)
        case .ogg: return OggDecoder()
        case .playlist: throw DecoderFailure.unsupported("a playlist")
        }
    }

    /// A request on the radio's own cookie-free session (on `queue`).
    private func connect(to url: URL) {
        guard let session else { return }
        self.url = url
        var request = URLRequest(url: url)
        request.setValue("0", forHTTPHeaderField: "Icy-MetaData")
        let task = session.dataTask(with: request)
        self.task = task
        task.resume()
    }

    // MARK: Controls (main thread)

    func play() {
        queue.sync {
            wantsPlay = true
            if started { startOutput() }
            pump()
        }
    }

    func pause() {
        queue.sync {
            wantsPlay = false
            node.pause()
            engine.pause()
        }
    }

    func close() {
        if let configurationObserver { NotificationCenter.default.removeObserver(configurationObserver) }
        queue.sync {
            closed = true
            task?.cancel()
            session?.invalidateAndCancel()
            session = nil
            removeTap()
            epoch += 1
            node.stop()
            engine.stop()
        }
    }

    func setVolume(_ volume: Float) {
        queue.async { self.node.volume = volume }
    }

    func setSampling(_ enabled: Bool) {
        queue.async {
            self.wantsTap = enabled
            self.updateTap()
        }
    }

    var elapsed: Double {
        playedLock.withLock { rate > 0 ? playedFrames / rate : 0 }
    }

    private func unsupported(_ what: String) {
        guard !reported else { return }
        reported = true
        closed = true
        task?.cancel()
        session?.invalidateAndCancel()
        session = nil
        emit(.unsupported(DecoderFailure.unsupported(what).description))
    }

    private func emit(_ event: OutputEvent) {
        DispatchQueue.main.async { self.events(event) }
    }

    private func finish(_ message: String) {
        sourceEnd = message
        task?.cancel()
        pump()
    }

    /// A decoder or output failure: nothing more can play. Reported once,
    /// with the connection, decoder and engine torn down and pumping stopped.
    private func fail(_ message: String) {
        guard !reported else { return }
        reported = true
        closed = true
        decoder = nil
        task?.cancel()
        session?.invalidateAndCancel()
        session = nil
        removeTap()
        epoch += 1
        node.stop()
        engine.stop()
        emit(.finished(message))
    }

    // MARK: Output (queue)

    private func connectIfNeeded(_ decoder: RadioDecoding) {
        guard !connected, let format = decoder.output else { return }
        connected = true
        engine.connect(node, to: engine.mainMixerNode, format: format)
        engine.prepare()
        playedLock.withLock { rate = format.sampleRate }
        samples.prepare(rate: format.sampleRate)
        updateTap()
    }

    /// Decodes until `aheadSeconds` are scheduled, starts the output once they
    /// are, and reports running dry. Nothing is decoded while paused.
    private func pump() {
        guard !closed else { return }
        if let decoder, let format = decoder.output, wantsPlay {
            schedule(decoder, format)
            let target = AVAudioFrameCount(format.sampleRate * Self.aheadSeconds)
            if !started, scheduledBuffers > 0, scheduledFrames >= target || sourceEnd != nil {
                started = true
                startOutput()
            }
            if suspended, decoder.pendingBytes < Self.highWater / 2 {
                suspended = false
                task?.resume()
            }
        }
        guard scheduledBuffers == 0, wantsPlay else { return }
        if let sourceEnd {
            guard !reported else { return }
            reported = true
            emit(.finished(sourceEnd.isEmpty ? nil : sourceEnd))
        } else if started {
            started = false
            node.pause()
            emit(.buffering)
        }
    }

    private func schedule(_ decoder: RadioDecoding, _ format: AVAudioFormat) {
        let target = AVAudioFrameCount(format.sampleRate * Self.aheadSeconds)
        while scheduledFrames < target {
            guard let buffer = free.popLast() ?? AVAudioPCMBuffer(pcmFormat: format, frameCapacity: Self.bufferFrames)
            else { return }
            let frames: AVAudioFrameCount
            do {
                frames = try decoder.decode(into: buffer)
            } catch {
                free.append(buffer)
                fail(String(describing: error))
                return
            }
            guard frames > 0 else {
                free.append(buffer)
                return
            }
            scheduledFrames += frames
            scheduledBuffers += 1
            let scheduledIn = epoch
            node.scheduleBuffer(buffer, completionCallbackType: .dataConsumed) { [weak self] _ in
                self?.queue.async { self?.consumed(buffer, frames: frames, epoch: scheduledIn) }
            }
        }
    }

    private func consumed(_ buffer: AVAudioPCMBuffer, frames: AVAudioFrameCount, epoch scheduledIn: Int) {
        free.append(buffer)
        guard scheduledIn == epoch, !closed else { return }
        scheduledFrames -= frames
        scheduledBuffers -= 1
        playedLock.withLock { playedFrames += Double(frames) }
        pump()
    }

    private func startOutput() {
        do {
            if !engine.isRunning { try startEngine(engine) }
            node.play()
            emit(.playing)
        } catch {
            fail("The audio output could not start: \(error.localizedDescription)")
        }
    }

    /// A new route or format (headphones, Bluetooth, another app's session):
    /// the engine stopped itself. The scheduled second is dropped and playback
    /// continues from the packets after it, restarting the engine (`pump`).
    private func configurationChanged() {
        guard !closed, connected else { return }
        epoch += 1
        node.stop()
        scheduledFrames = 0
        scheduledBuffers = 0
        started = false
        pump()
    }
}

/// The connection (on `queue`).
extension RadioStream {
    func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        // A response already queued when the stream closed reports nothing.
        guard !closed else {
            completionHandler(.cancel)
            return
        }
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            completionHandler(.cancel)
            finish("The station answered HTTP \(http.statusCode).")
            return
        }
        guard let format = RadioDecoder.format(mimeType: response.mimeType, url: response.url ?? url) else {
            completionHandler(.cancel)
            unsupported(response.mimeType ?? "this stream's format")
            return
        }
        if format == .playlist {
            guard playlistHops < RadioPlaylist.maxHops else {
                completionHandler(.cancel)
                unsupported("a playlist of playlists")
                return
            }
            playlist = []
            completionHandler(.allow)
            return
        }
        do {
            decoder = try makeDecoder(format)
            head = Data()
            completionHandler(.allow)
        } catch {
            completionHandler(.cancel)
            unsupported(response.mimeType ?? "this stream's format")
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard !closed else { return }
        if playlist != nil {
            playlist?.append(contentsOf: data)
            if playlist?.count ?? 0 > RadioPlaylist.maxBytes { unsupported("a playlist over 64 KiB") }
            return
        }
        // Ogg sent as another type (an Ogg FLAC stream labelled audio/flac) still starts with its
        // pattern: the first four bytes are held until they can be checked.
        var data = data
        if let held = head {
            let bytes = held + data
            guard bytes.count >= 4 else {
                head = bytes
                return
            }
            head = nil
            data = bytes
            if !(decoder is OggDecoder), bytes.starts(with: Array("OggS".utf8)), let ogg = try? makeDecoder(.ogg) {
                decoder = ogg
            }
        }
        guard let decoder else { return }
        readBytes += data.count
        do {
            try decoder.feed(data)
        } catch DecoderFailure.unsupported(let what) where !decoder.isReady {
            unsupported(what)
            return
        } catch {
            if decoder.isReady {
                fail(String(describing: error))
            } else {
                unsupported(response(dataTask))
            }
            return
        }
        if !decoder.isReady {
            if readBytes > Self.sniffLimit { unsupported(response(dataTask)) }
            return
        }
        connectIfNeeded(decoder)
        if decoder.pendingBytes > Self.highWater, !suspended {
            suspended = true
            dataTask.suspend()
        }
        pump()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard !closed, sourceEnd == nil else { return }
        if let error = error as? URLError, error.code == .cancelled { return }
        if let text = playlist, error == nil {
            playlist = nil
            follow(text)
            return
        }
        sourceEnd = error?.localizedDescription ?? ""
        if !wantsPlay { emit(.dropped) }
        pump()
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        // The radio plays credential-free HTTPS only, wherever the station redirects.
        let target = request.url
        completionHandler(target?.scheme == "https" && target?.user == nil && target?.password == nil ? request : nil)
    }

    /// Plays the stream a playlist names, over the same session: HTTPS only, as everywhere.
    private func follow(_ text: [UInt8]) {
        switch RadioPlaylist.read(String(decoding: text, as: UTF8.self)) {
        case .stream(let next):
            guard next.scheme == "https", next.user == nil, next.password == nil else {
                unsupported("a playlist that names no HTTPS stream")
                return
            }
            playlistHops += 1
            readBytes = 0
            connect(to: next)
        case .hls:
            unsupported("an HLS stream")
        case .empty:
            unsupported("a playlist that names no stream")
        }
    }

    private func response(_ task: URLSessionTask) -> String {
        task.response?.mimeType ?? "this stream's format"
    }
}

/// The visualizer's tap on the node (on `queue`).
extension RadioStream {
    private func updateTap() {
        let should = wantsTap && connected && !closed
        if should, !tapping {
            tapping = true
            node.installTap(onBus: 0, bufferSize: 1024, format: nil) { [samples] buffer, _ in
                samples.write(buffer)
            }
            radioLog.info("visualizer tap on")
        } else if !should {
            removeTap()
        }
    }

    private func removeTap() {
        guard tapping else { return }
        tapping = false
        node.removeTap(onBus: 0)
        radioLog.info("visualizer tap off")
    }
}
