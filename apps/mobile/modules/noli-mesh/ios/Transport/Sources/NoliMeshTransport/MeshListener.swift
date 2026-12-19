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
    /// The bound listener failed after it was ready: the port it had and its incarnation (on its queue).
    private let failed: (UInt16, UInt64) -> Void
    private let lock = NSLock()
    private var listener: NWListener?
    private var boundPort: UInt16 = 0
    /// The last port it was bound on, which `restore()` asks for first.
    private var lastPort: UInt16 = 0
    /// Counts the listeners installed: a failure is reported with the one it belongs to.
    private var installed: UInt64 = 0
    /// Signalled once a listener that failed while bound has released its port.
    private var released: DispatchSemaphore?

    init(instanceId: String, failed: @escaping (UInt16, UInt64) -> Void = { _, _ in }, accept: @escaping (NWConnection) -> Void) {
        self.instanceId = instanceId
        self.queue = DispatchQueue(label: "codes.noli.mobile.mesh.listener")
        self.accept = accept
        self.failed = failed
    }

    var port: UInt16 { lock.withLock { boundPort } }

    /// The listener installed now (or last, while unbound): a failure report for an earlier one is stale.
    var incarnation: UInt64 { lock.withLock { installed } }

    /// The last port it was bound on, also while unbound.
    var lastBoundPort: UInt16 { lock.withLock { lastPort } }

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
            self?.changed(created, to: state, outcome: outcome, settled: settled)
        }
        created.newConnectionHandler = { [weak self] connection in
            guard let self else {
                connection.cancel()
                return
            }
            self.accept(connection)
        }
        created.start(queue: queue)
        if settled.wait(timeout: .now() + Self.bindTimeout) == .timedOut {
            // Too late from now on; unless it became ready just now, in which case it is signalled at once.
            if outcome.claim(.failure(MeshFailure.bindFailed)) {
                created.newConnectionHandler = nil
                created.cancel()
                throw MeshFailure.bindFailed
            }
            settled.wait()
        }
        guard case .success(let bound)? = outcome.result, bound != 0 else {
            created.newConnectionHandler = nil
            created.cancel()
            throw MeshFailure.bindFailed
        }
        return bound
    }

    /// A bound or binding listener's state, on its queue.
    private func changed(_ created: NWListener, to state: NWListener.State, outcome: Outcome, settled: DispatchSemaphore) {
        switch state {
        case .ready:
            let port = created.port?.rawValue ?? 0
            guard outcome.claim(.success(port)) else { return }
            // Installed before the binder wakes: a failure that follows is this listener's death.
            if port != 0 { install(created, port: port) }
            settled.signal()
        case .failed:
            // After it was ready, a failure means the listener died while bound.
            if outcome.claim(.failure(MeshFailure.bindFailed)) { settled.signal() } else { died(created) }
        case .waiting, .cancelled:
            // Before ready it cannot start; after ready, waiting is transient and cancelled is ours.
            if outcome.claim(.failure(MeshFailure.bindFailed)) { settled.signal() }
        default:
            break
        }
    }

    private func install(_ created: NWListener, port: UInt16) {
        lock.withLock {
            installed += 1
            listener = created
            boundPort = port
            lastPort = port
        }
    }

    /// The current listener died while bound: it is forgotten and the port reads 0 (unbound) until
    /// `restore()`, which waits for it to release the port. A late report, for a listener already
    /// cancelled or replaced, changes nothing. The transport hears it at once, with its incarnation.
    private func died(_ dead: NWListener) {
        guard let (port, incarnation) = release(dead) else { return }
        failed(port, incarnation)
    }

    /// Forgets `dead` if it is the current listener, and cancels it: its port and incarnation, or nil.
    private func release(_ dead: NWListener) -> (UInt16, UInt64)? {
        let gone = DispatchSemaphore(value: 0)
        let found: (UInt16, UInt64)? = lock.withLock {
            guard listener === dead else { return nil }
            // In the same step: a `restore()` from now on waits for this one's `cancelled`.
            dead.stateUpdateHandler = { state in
                if case .cancelled = state { gone.signal() }
            }
            dead.newConnectionHandler = nil
            listener = nil
            released = gone
            defer { boundPort = 0 }
            return (boundPort, installed)
        }
        if found != nil { dead.cancel() }
        return found
    }

    /// Cancels the listener and waits (bounded) until its port is released. Its port reads 0
    /// from now on; `lastBoundPort` keeps the one it had.
    func cancel() {
        let current: NWListener? = lock.withLock {
            let taken = listener
            listener = nil
            boundPort = 0
            return taken
        }
        guard let current else { return }
        // Already cancelled: no further state arrives, so there is nothing to wait for.
        if case .cancelled = current.state { return }
        let done = DispatchSemaphore(value: 0)
        current.stateUpdateHandler = { state in
            if case .cancelled = state { done.signal() }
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
        if let current = currentForTests { died(current) }
    }

    /// Tests: the listener bound now, to report its failure later.
    var currentForTests: NWListener? { lock.withLock { listener } }

    /// Tests: a failure reported for `stale`, which may no longer be the current listener.
    func failForTests(_ stale: NWListener) {
        died(stale)
    }

    /// Tests: the listener fails, but the report is held back; returns what it would have reported.
    func failQuietlyForTests() -> (UInt16, UInt64)? {
        currentForTests.flatMap(release)
    }

    /// A one-shot result for a bind, claimed by its state handler or by the binder's timeout.
    private final class Outcome: @unchecked Sendable {
        private let lock = NSLock()
        private var settled: Result<UInt16, MeshFailure>?

        var result: Result<UInt16, MeshFailure>? { lock.withLock { settled } }

        /// True if this call decided it; false if it was decided already.
        func claim(_ value: Result<UInt16, MeshFailure>) -> Bool {
            lock.withLock {
                guard settled == nil else { return false }
                settled = value
                return true
            }
        }
    }
}
