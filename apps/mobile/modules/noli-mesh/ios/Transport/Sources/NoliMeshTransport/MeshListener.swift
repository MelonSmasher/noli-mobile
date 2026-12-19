import Foundation
import Network

/// One paired machine's loopback listener on 127.0.0.1. It only accepts;
/// what happens to an accepted connection (refused at once, or bridged by a
/// `MeshForwarder`) is the transport's decision.
///
/// It is bound once per process and kept bound, so the port cannot change
/// hands while the app runs. iOS keeps a suspended app's port reserved, but
/// the listener may be dead on resume while `NWListener` still reports
/// `ready`, so `rebind()` cancels it and binds the same port again
/// (`scripts/probes/loopback`). A listener that fails while bound is not
/// bound again here: it reads as unbound (port 0) until `restore()`.
final class MeshListener: @unchecked Sendable {
    static let bindTimeout: DispatchTimeInterval = .seconds(5)
    static let cancelTimeout: DispatchTimeInterval = .seconds(2)

    let instanceId: String
    private let queue: DispatchQueue
    private let accept: (NWConnection) -> Void
    /// The bound listener failed after it was ready, with the port it had (on its queue).
    private let failed: (UInt16) -> Void
    private let lock = NSLock()
    private var listener: NWListener?
    private var boundPort: UInt16 = 0
    /// The last port it was bound on, which `restore()` asks for first.
    private var lastPort: UInt16 = 0
    /// Signalled once a listener that failed while bound has released its port.
    private var released: DispatchSemaphore?

    init(instanceId: String, failed: @escaping (UInt16) -> Void = { _ in }, accept: @escaping (NWConnection) -> Void) {
        self.instanceId = instanceId
        self.queue = DispatchQueue(label: "codes.noli.mobile.mesh.listener")
        self.accept = accept
        self.failed = failed
    }

    var port: UInt16 { lock.withLock { boundPort } }

    /// Binds 127.0.0.1:`port` (0 picks one) and waits until it listens.
    /// Blocks the caller for at most `bindTimeout`.
    @discardableResult
    func bind(port requested: UInt16) throws -> UInt16 {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(
            host: "127.0.0.1",
            port: NWEndpoint.Port(rawValue: requested) ?? .any
        )
        let created: NWListener
        do {
            created = try NWListener(using: parameters)
        } catch {
            throw MeshFailure.bindFailed
        }
        let settled = DispatchSemaphore(value: 0)
        let outcome = Outcome()
        created.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready:
                outcome.settle(.success(created.port?.rawValue ?? 0), settled)
            case .failed:
                // After it was ready, a failure means the listener died while bound.
                if !outcome.settle(.failure(MeshFailure.bindFailed), settled) { self?.died(created) }
            case .waiting:
                // Before ready it cannot start; after ready it is a transient state, not a death.
                outcome.settle(.failure(MeshFailure.bindFailed), settled)
            case .cancelled:
                outcome.settle(.failure(MeshFailure.bindFailed), settled)
            default:
                break
            }
        }
        created.newConnectionHandler = { [weak self] connection in
            guard let self else {
                connection.cancel()
                return
            }
            self.accept(connection)
        }
        created.start(queue: queue)
        guard settled.wait(timeout: .now() + Self.bindTimeout) == .success,
              case .success(let bound)? = outcome.result, bound != 0
        else {
            created.newConnectionHandler = nil
            created.cancel()
            throw MeshFailure.bindFailed
        }
        lock.withLock {
            listener = created
            boundPort = bound
            lastPort = bound
        }
        return bound
    }

    /// The current listener died while bound: it is forgotten and the port
    /// reads 0 (unbound) until `restore()`. A late report, for a listener
    /// already cancelled or replaced, changes nothing.
    private func died(_ dead: NWListener) {
        let port: UInt16? = lock.withLock {
            guard listener === dead else { return nil }
            listener = nil
            defer { boundPort = 0 }
            return boundPort
        }
        guard let port else { return }
        // Its port is released only once it reports `cancelled`: `restore()` waits for that.
        let gone = DispatchSemaphore(value: 0)
        dead.stateUpdateHandler = { state in
            if case .cancelled = state { gone.signal() }
        }
        dead.newConnectionHandler = nil
        lock.withLock { released = gone }
        dead.cancel()
        failed(port)
    }

    /// Cancels the listener and waits (bounded) until its port is released.
    func cancel() {
        let current: NWListener? = lock.withLock {
            let taken = listener
            listener = nil
            return taken
        }
        guard let current else { return }
        // Already cancelled: no further state arrives, so there is nothing to wait for.
        if case .cancelled = current.state { return }
        let done = DispatchSemaphore(value: 0)
        let outcome = Outcome()
        current.stateUpdateHandler = { state in
            if case .cancelled = state { outcome.settle(.success(0), done) }
        }
        current.newConnectionHandler = nil
        current.cancel()
        _ = done.wait(timeout: .now() + Self.cancelTimeout)
    }

    /// Cancels and binds again on the same port; on failure, on a new one.
    /// Returns the port it listens on now.
    func rebind() throws -> UInt16 {
        cancel()
        return try restore()
    }

    /// Binds an unbound listener again: on the port it last had if it can,
    /// otherwise on a new one. Returns the port it listens on now.
    func restore() throws -> UInt16 {
        let (previous, gone): (UInt16, DispatchSemaphore?) = lock.withLock {
            defer { released = nil }
            return (lastPort, released)
        }
        // A listener that failed may still hold the port for a moment.
        if let gone { _ = gone.wait(timeout: .now() + Self.cancelTimeout) }
        if previous != 0, let same = try? bind(port: previous) { return same }
        do {
            return try bind(port: 0)
        } catch {
            lock.withLock { boundPort = 0 }
            throw error
        }
    }

    /// Tests: what a listener that fails while bound reports.
    func failForTests() {
        let current = lock.withLock { listener }
        if let current { died(current) }
    }

    /// A one-shot result for a state handler.
    private final class Outcome: @unchecked Sendable {
        private let lock = NSLock()
        private var settled: Result<UInt16, MeshFailure>?

        var result: Result<UInt16, MeshFailure>? { lock.withLock { settled } }

        /// True if this settled it; false if it was settled already.
        @discardableResult
        func settle(_ value: Result<UInt16, MeshFailure>, _ semaphore: DispatchSemaphore) -> Bool {
            let first: Bool = lock.withLock {
                guard settled == nil else { return false }
                settled = value
                return true
            }
            if first { semaphore.signal() }
            return first
        }
    }
}
