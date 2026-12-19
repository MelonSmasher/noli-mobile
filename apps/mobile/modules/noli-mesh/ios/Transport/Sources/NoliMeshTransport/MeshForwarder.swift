import Foundation
import Network

/// Bridges one accepted loopback connection to one forwarded Mesh stream.
///
/// The connection is accepted first and nothing is read from it until the
/// dial has produced a descriptor, so nothing is buffered without somewhere
/// to send it. Then two pumps run on one serial queue, each holding at most
/// one 32 KiB chunk, which is the backpressure: a side that stops reading
/// stops the other side's reads.
///
/// - fd → TCP: read a chunk, send it, read the next only once it was sent.
/// - TCP → fd: receive a chunk, write all of it (partial writes continue
///   when the descriptor is writable), receive the next only once written.
///
/// Half-close: a Mesh stream carries none (noli_mesh.h), and a shutdown of
/// the descriptor would end the whole stream. So when the TCP side
/// half-closes, the forwarder stops reading it and keeps reading the
/// descriptor until that ends, then closes both. A connection that ends
/// before it sent a byte asked for nothing, so it is closed at once. When the
/// descriptor ends first, what was read reaches TCP, then TCP gets its FIN
/// and both close.
///
/// A machine may answer before it read the whole upload (a 401, a 413) and
/// stop reading. A write to the descriptor then fails, so the forwarder stops
/// sending but keeps receiving from the client, discarding it, so a client
/// that goes away is still noticed; the descriptor is read until it ends, so
/// the answer reaches TCP.
///
/// When the descriptor ends, TCP gets its FIN, and the forwarder waits
/// briefly for the client to finish before closing: closing over bytes the
/// client is still sending would reset the connection and could lose the
/// answer.
///
/// The descriptor is owned from `attach` on and closed exactly once, in the
/// cancel handler of the last dispatch source watching it.
public final class MeshForwarder: @unchecked Sendable {
    static let chunk = 32 * 1024

    public let connection: NWConnection
    let queue: DispatchQueue
    private let onClose: (MeshForwarder) -> Void

    // Queue only.
    private var fd: Int32 = -1
    private var readSource: DispatchSourceRead?
    private var writeSource: DispatchSourceWrite?
    private var readSuspended = false
    /// Every source watching `fd`, kept until its cancel handler ran: only
    /// then may the descriptor close.
    private var sources: [ObjectIdentifier: DispatchSourceProtocol] = [:]
    private var pending: [UInt8] = []
    private var pendingOffset = 0
    private var tcpEnded = false
    /// The descriptor stopped taking the upload: what TCP sends from then on is discarded.
    private var uploadStopped = false
    /// A TCP receive is outstanding.
    private var receiving = false
    /// The descriptor ended and TCP has its FIN: closing waits for the client, briefly.
    private var awaitingClient = false
    private var bytesToMesh = 0
    private var closing = false
    private var closed = false

    /// Read from other threads (tests and the transport's bookkeeping).
    private let stateLock = NSLock()
    private var closedFlag = false
    private var fdClosedFlag = false

    public init(connection: NWConnection, onClose: @escaping (MeshForwarder) -> Void) {
        self.connection = connection
        self.queue = DispatchQueue(label: "codes.noli.mobile.mesh.forwarder")
        self.onClose = onClose
        queue.setSpecific(key: Self.queueKey, value: ObjectIdentifier(self))
    }

    public var isClosed: Bool { stateLock.withLock { closedFlag } }

    /// Whether the descriptor it was handed has been closed (tests).
    public var descriptorClosed: Bool { stateLock.withLock { fdClosedFlag } }

    /// Starts the loopback connection; nothing is read from it yet.
    ///
    /// The handler holds the forwarder until the connection reports
    /// `cancelled`, so neither is released while Network.framework still
    /// closes the socket.
    public func start() {
        if DispatchQueue.getSpecific(key: Self.queueKey) == ObjectIdentifier(self) {
            startOnQueue()
        } else {
            queue.sync { self.startOnQueue() }
        }
    }

    private func startOnQueue() {
        // A forwarder closed before it started never starts: a cancelled connection
        // reports no further state, so the handler below would hold it forever.
        guard !closed else { return }
        connection.stateUpdateHandler = { [self] state in
            switch state {
            case .failed:
                close()
            case .cancelled:
                // Network.framework releases its handlers once cancelled, which
                // ends this handler's hold on the forwarder.
                close()
            default:
                break
            }
        }
        connection.start(queue: queue)
    }

    /// Hands over the dialled stream and starts both pumps. If the forwarder
    /// already closed, the descriptor is closed here instead.
    public func attach(_ descriptor: MeshDescriptor) {
        queue.async { self.adopt(descriptor.take()) }
    }

    /// The dial failed. A refusal by the machine is answered in HTTP, as the
    /// desktop does, so whoever opened the port reads why.
    public func reject(denied: Bool) {
        queue.async {
            guard !self.closed, !self.closing else { return }
            guard denied else {
                self.close()
                return
            }
            self.closing = true
            let text = MeshFailure.denied.message
            let reply = "HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain; charset=utf-8\r\n" +
                "content-length: \(text.utf8.count)\r\nconnection: close\r\n\r\n\(text)"
            self.connection.send(
                content: Data(reply.utf8),
                contentContext: .finalMessage,
                isComplete: true,
                completion: .contentProcessed { _ in self.drainThenClose() }
            )
        }
    }

    /// Ends both sides at once. Safe from any thread and more than once; on
    /// its own queue it runs inline.
    ///
    /// Synchronous: when it returns, both pumps have stopped, so no byte
    /// moves either way after a listener stops forwarding. Only the
    /// descriptor's release waits for its dispatch sources' cancel handlers.
    /// The queue only ever runs short, non-blocking work, and no caller holds
    /// a lock the queue needs.
    public func close() {
        if DispatchQueue.getSpecific(key: Self.queueKey) == ObjectIdentifier(self) {
            closeOnQueue()
        } else {
            queue.sync { self.closeOnQueue() }
        }
    }

    private static let queueKey = DispatchSpecificKey<ObjectIdentifier>()

    // MARK: - Queue

    /// Takes ownership of `raw` and starts both pumps, or closes it if the
    /// forwarder already closed.
    private func adopt(_ raw: Int32) {
        guard raw >= 0 else {
            close()
            return
        }
        guard !closed, !closing else {
            Darwin.close(raw)
            markDescriptorClosed()
            return
        }
        MeshDescriptor.noSigPipe(raw)
        let flags = fcntl(raw, F_GETFL)
        guard flags >= 0, fcntl(raw, F_SETFL, flags | O_NONBLOCK) == 0 else {
            Darwin.close(raw)
            markDescriptorClosed()
            close()
            return
        }
        fd = raw
        let source = DispatchSource.makeReadSource(fileDescriptor: raw, queue: queue)
        source.setEventHandler { [weak self] in self?.readMesh() }
        watch(source)
        readSource = source
        source.activate()
        receiveTCP()
    }

    private func closeOnQueue() {
        guard !closed else { return }
        closed = true
        closing = true
        stateLock.withLock { closedFlag = true }
        if let source = readSource {
            if readSuspended {
                source.resume()
                readSuspended = false
            }
            source.cancel()
        }
        writeSource?.cancel()
        readSource = nil
        writeSource = nil
        if sources.isEmpty { closeDescriptor() }
        connection.cancel()
        onClose(self)
    }

    /// Keeps `source` until its cancel handler ran. The handler holds the
    /// forwarder strongly: the descriptor closes there, so the forwarder must
    /// outlive it even after the transport let go of it.
    private func watch(_ source: DispatchSourceProtocol) {
        let key = ObjectIdentifier(source)
        sources[key] = source
        source.setCancelHandler { [self] in
            sources[key] = nil
            if sources.isEmpty && closed { closeDescriptor() }
        }
    }

    private func closeDescriptor() {
        guard fd >= 0 else { return }
        Darwin.close(fd)
        fd = -1
        markDescriptorClosed()
    }

    private func markDescriptorClosed() {
        stateLock.withLock { fdClosedFlag = true }
    }

    /// After the 403: read what the client sent until it closes, briefly, so
    /// closing with its request unread does not reset the connection and
    /// discard the answer before the client read it.
    private func drainThenClose() {
        guard !closed else { return }
        queue.asyncAfter(deadline: .now() + Self.drainLimit) { [weak self] in self?.close() }
        drain()
    }

    private func drain() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: Self.chunk) { [weak self] _, _, isComplete, error in
            guard let self, !self.closed else { return }
            if isComplete || error != nil {
                self.close()
            } else {
                self.drain()
            }
        }
    }

    static let drainLimit: DispatchTimeInterval = .milliseconds(500)

    /// fd → TCP: one chunk in flight at a time.
    private func readMesh() {
        guard !closing, fd >= 0 else { return }
        var buffer = [UInt8](repeating: 0, count: Self.chunk)
        let count = Posix.read(fd, into: &buffer)
        if count > 0 {
            readSource?.suspend()
            readSuspended = true
            connection.send(content: Data(buffer[0..<count]), completion: .contentProcessed { [weak self] error in
                guard let self, !self.closing else { return }
                if error != nil {
                    self.close()
                    return
                }
                self.readSuspended = false
                self.readSource?.resume()
            })
        } else if count == 0 {
            meshEnded()
        } else if errno != EAGAIN && errno != EINTR {
            close()
        }
    }

    /// The Mesh stream ended: everything read so far was sent, so TCP gets its FIN, then both close.
    private func meshEnded() {
        closing = true
        // A stream at its end stays readable: stop watching it while the FIN goes out.
        if !readSuspended {
            readSource?.suspend()
            readSuspended = true
        }
        // Nothing more goes to a stream that ended, and a write source on it would fire until cancelled.
        writeSource?.cancel()
        writeSource = nil
        connection.send(
            content: nil,
            contentContext: .finalMessage,
            isComplete: true,
            completion: .contentProcessed { [weak self] _ in
                guard let self, !self.closed else { return }
                guard !self.tcpEnded else { return self.close() }
                // Briefly, the client finishes first: closing over bytes it still sends would reset
                // the connection and could lose the answer before it was read. What it sends is
                // discarded meanwhile.
                self.awaitingClient = true
                self.pending = []
                self.pendingOffset = 0
                if !self.receiving { self.receiveTCP() }
                self.queue.asyncAfter(deadline: .now() + Self.drainLimit) { [weak self] in self?.close() }
            }
        )
    }

    /// TCP → fd: the next chunk is asked for only once the last one was written.
    private func receiveTCP() {
        receiving = true
        connection.receive(minimumIncompleteLength: 1, maximumLength: Self.chunk) { [weak self] data, _, isComplete, error in
            guard let self, !self.closed else { return }
            self.receiving = false
            if error != nil {
                self.close()
                return
            }
            if self.closing {
                // The descriptor ended: the client's last bytes are discarded until it finishes,
                // and once TCP has its FIN, that closes both.
                if isComplete {
                    self.tcpEnded = true
                    if self.awaitingClient { self.close() }
                } else {
                    self.receiveTCP()
                }
                return
            }
            if let data, !data.isEmpty {
                self.pending = [UInt8](data)
                self.pendingOffset = 0
            }
            if isComplete { self.tcpEnded = true }
            self.drainToMesh()
        }
    }

    private func drainToMesh() {
        if uploadStopped {
            pending = []
            pendingOffset = 0
        }
        while pendingOffset < pending.count {
            let count = Posix.write(fd, pending, from: pendingOffset)
            if count > 0 {
                pendingOffset += count
                bytesToMesh += count
            } else if count < 0 && errno == EINTR {
                continue
            } else if count < 0 && errno == EAGAIN {
                armWrite()
                return
            } else {
                // The machine stopped reading, perhaps having answered already: stop sending, and
                // let the descriptor's reads carry its answer to the end.
                uploadStopped = true
                pending = []
                pendingOffset = 0
            }
        }
        pending = []
        pendingOffset = 0
        if tcpEnded {
            // Half-close is not carried: keep reading the Mesh stream until it ends,
            // unless the connection never asked for anything.
            if bytesToMesh == 0 { close() }
            return
        }
        receiveTCP()
    }

    private func armWrite() {
        guard writeSource == nil, fd >= 0 else { return }
        let source = DispatchSource.makeWriteSource(fileDescriptor: fd, queue: queue)
        source.setEventHandler { [weak self] in
            guard let self else { return }
            // One-shot: a writable descriptor fires until its source is cancelled, closing or not.
            self.writeSource?.cancel()
            self.writeSource = nil
            guard !self.closing else { return }
            self.drainToMesh()
        }
        watch(source)
        writeSource = source
        source.activate()
    }
}
