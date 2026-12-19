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
/// (`scripts/probes/loopback`).
final class MeshListener: @unchecked Sendable {
    static let bindTimeout: DispatchTimeInterval = .seconds(5)
    static let cancelTimeout: DispatchTimeInterval = .seconds(2)

    let instanceId: String
    private let queue: DispatchQueue
    private let accept: (NWConnection) -> Void
    /// The bound listener failed after it was ready (on its queue).
    private let failed: () -> Void
    private let lock = NSLock()
    private var listener: NWListener?
    private var boundPort: UInt16 = 0

    init(instanceId: String, failed: @escaping () -> Void = {}, accept: @escaping (NWConnection) -> Void) {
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
            case .failed, .waiting:
                // After it was ready, a failure means the listener died while bound.
                if !outcome.settle(.failure(MeshFailure.bindFailed), settled) { self?.failed() }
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
        }
        return bound
    }

    /// Cancels the listener and waits (bounded) until its port is released.
    func cancel() {
        let current: NWListener? = lock.withLock {
            let taken = listener
            listener = nil
            return taken
        }
        guard let current else { return }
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
        let previous = port
        cancel()
        if previous != 0, let same = try? bind(port: previous) { return same }
        do {
            return try bind(port: 0)
        } catch {
            lock.withLock { boundPort = 0 }
            throw error
        }
    }

    /// A one-shot result for a state handler.
    private final class Outcome: @unchecked Sendable {
        private let lock = NSLock()
        private(set) var result: Result<UInt16, MeshFailure>?

        /// True if this settled it; false if it was settled already.
        @discardableResult
        func settle(_ value: Result<UInt16, MeshFailure>, _ semaphore: DispatchSemaphore) -> Bool {
            let first: Bool = lock.withLock {
                guard result == nil else { return false }
                result = value
                return true
            }
            if first { semaphore.signal() }
            return first
        }
    }
}
