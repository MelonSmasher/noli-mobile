import Foundation
import Network

/// How the transport reaches Mesh Core: the node's dials and readiness
/// wait. Each call may block (a dial for up to 10 s, a wait for up to its
/// timeout); the transport calls them on per-machine lane threads only.
public protocol MeshDialer: AnyObject {
    /// An owned stream descriptor to a paired machine. `forwarded` marks it
    /// for the machine as bridged from a port other apps can open.
    func dial(instanceId: String, forwarded: Bool) throws -> Int32
    func waitReady(instanceId: String, timeoutMs: UInt32) throws
    /// Whether the linked Mesh Core has `noli_mesh_dial_forwarded`.
    var forwardedDialAvailable: Bool { get }
}

/// What a listener does with an accepted connection.
public enum MeshListenerMode: String, Sendable {
    /// Closed at once.
    case refusing
    /// Bridged to one forwarded dial.
    case forwarding
}

public struct MeshListenerInfo: Equatable, Sendable {
    public let instanceId: String
    public let port: UInt16
    public let mode: MeshListenerMode
    /// After a rebind: the port before it, when it changed.
    public let previousPort: UInt16?
}

/// The transport's phase, epoch and listeners, read together.
public struct MeshTransportSnapshot: Equatable, Sendable {
    public let foreground: Bool
    public let epoch: UInt64
    public let listeners: [MeshListenerInfo]
}

/// A change the transport made on its own, without being asked.
public struct MeshMachineEvent: Equatable, Sendable {
    public let listener: MeshListenerInfo
    /// `denied`: the machine refused this phone (revoked there).
    /// `guard_lost`: a session answer came back without the forwarded guard.
    /// `rebound`: the listener died while bound and was bound again on
    /// another port (`listener.previousPort` is the one it left).
    public let reason: String
}

/// Every paired machine's loopback listener, and the rules for when one may
/// forward (`.noli-port/PORT-PLAN.md` §5.2):
///
/// - A listener is bound once per process, starts refusing, and stays
///   bound. Only `rebind()` on resume moves it, to the same port if it can.
/// - It forwards only in the foreground, only with a forwarded dial in the
///   linked Mesh Core, and only after a fresh `POST /api/mesh/session` grant
///   in the current epoch that carries `forwardedGuard: true`. A later
///   session answer without the guard, or a machine that denies this phone,
///   sends it back to refusing and closes its connections.
/// - The epoch moves at every background and foreground. A wait, exchange
///   or dial that started in an older epoch is abandoned: its result is
///   discarded and a descriptor it returns late is closed.
public final class MeshTransport: @unchecked Sendable {
    public struct Options: Sendable {
        /// Forwarded dials in flight per machine.
        public var laneLimit = 16
        /// Waits and exchanges in flight per machine, on lanes of their own: other
        /// apps opening a listener's port can fill the dial lanes, never these,
        /// so the session refresh that notices a lost guard always gets through.
        public var controlLaneLimit = 8
        /// Forwarded connections open per machine.
        public var connectionLimit = 64
        public var exchange = MeshExchangeLimits()

        public init() {}
    }

    private final class Machine {
        let instanceId: String
        let listener: MeshListener
        var mode: MeshListenerMode = .refusing
        /// The epoch of the last guarded session grant, or 0.
        var guardEpoch: UInt64 = 0
        /// Session exchanges started, and the newest one whose answer was applied:
        /// answers apply in the order the requests were made, never older over newer.
        var sessionsStarted: UInt64 = 0
        var sessionApplied: UInt64 = 0
        var forwarders: [ObjectIdentifier: MeshForwarder] = [:]

        init(instanceId: String, listener: MeshListener) {
            self.instanceId = instanceId
            self.listener = listener
        }
    }

    private weak var dialer: MeshDialer?
    private let options: Options
    private let onEvent: (MeshMachineEvent) -> Void
    /// Forwarded dials.
    public let lanes: MeshLanes
    /// Waits and exchanges: the follower's own calls.
    public let controlLanes: MeshLanes

    private let lock = NSLock()
    private var machines: [String: Machine] = [:]
    private var epoch: UInt64 = 1
    private var foreground = true
    /// Serialises binds and rebinds, which wait on Network.framework.
    private let bindLock = NSLock()
    /// Tests only: runs after a listener stopped forwarding, before its connections close.
    private var beforeClosing: (() -> Void)?

    var beforeClosingForTests: (() -> Void)? {
        get { lock.withLock { beforeClosing } }
        set { lock.withLock { beforeClosing = newValue } }
    }

    public init(dialer: MeshDialer, options: Options = Options(), onEvent: @escaping (MeshMachineEvent) -> Void) {
        self.dialer = dialer
        self.options = options
        self.onEvent = onEvent
        self.lanes = MeshLanes(limit: options.laneLimit)
        self.controlLanes = MeshLanes(limit: options.controlLaneLimit)
    }

    /// Calls in flight for `instanceId`, on both kinds of lane.
    public func inFlight(_ instanceId: String) -> Int {
        lanes.inFlight(instanceId) + controlLanes.inFlight(instanceId)
    }

    public var currentEpoch: UInt64 { lock.withLock { epoch } }

    public var isForeground: Bool { lock.withLock { foreground } }

    // MARK: - Listeners

    /// Binds `instanceId`'s listener, refusing, on a port of its own; a
    /// machine already bound keeps its listener and port.
    public func bind(_ instanceId: String) throws -> MeshListenerInfo {
        try MeshInstance.require(instanceId)
        return try bindLock.withLock {
            if let existing = lock.withLock({ machines[instanceId] }) {
                // A listener a failed rebind left unbound gets a port again.
                if existing.listener.port == 0 { try existing.listener.bind(port: 0) }
                return lock.withLock { info(existing, previousPort: nil) }
            }
            let listener = MeshListener(instanceId: instanceId, failed: { [weak self] in
                // Off the listener's queue: the rebind waits for the new listener's own state there.
                DispatchQueue.global(qos: .userInitiated).async { self?.recover(instanceId) }
            }, accept: { [weak self] connection in
                self?.accepted(connection, by: instanceId)
            })
            try listener.bind(port: 0)
            let machine = Machine(instanceId: instanceId, listener: listener)
            return lock.withLock {
                machines[instanceId] = machine
                return info(machine, previousPort: nil)
            }
        }
    }

    public func listeners() -> [MeshListenerInfo] {
        lock.withLock { sortedListeners() }
    }

    /// Switches a bound listener. Forwarding is refused unless every rule
    /// above holds; refusing always succeeds and closes its connections.
    public func setForwarding(_ instanceId: String, _ forwarding: Bool) throws -> MeshListenerInfo {
        try MeshInstance.require(instanceId)
        let available = dialer?.forwardedDialAvailable ?? false
        let (result, closing): (MeshListenerInfo, [MeshForwarder]) = try lock.withLock {
            guard let machine = machines[instanceId] else {
                throw MeshFailure(code: "state", message: "That machine has no listener yet.")
            }
            if !forwarding {
                machine.mode = .refusing
                return (info(machine, previousPort: nil), openForwarders(machine))
            }
            guard available else { throw MeshFailure.forwardedDialUnavailable }
            guard foreground else { throw MeshFailure.background }
            guard machine.guardEpoch == epoch else { throw MeshFailure.noGuard }
            machine.mode = .forwarding
            return (info(machine, previousPort: nil), [])
        }
        if !closing.isEmpty { lock.withLock { beforeClosing }?() }
        for forwarder in closing { forwarder.close() }
        return result
    }

    // MARK: - Lifecycle

    /// The app went to the background: synchronously, every listener
    /// refuses, every bridged connection closes (including any another
    /// thread is closing at the same time), every guard lapses and work in
    /// flight is abandoned. Returns the new epoch and the listeners, read
    /// together.
    @discardableResult
    public func enterBackground() -> MeshTransportSnapshot {
        let (now, closing): (MeshTransportSnapshot, [MeshForwarder]) = lock.withLock {
            epoch += 1
            foreground = false
            var closing: [MeshForwarder] = []
            for machine in machines.values {
                machine.mode = .refusing
                closing += lapse(machine)
            }
            return (currentSnapshot(), closing)
        }
        for forwarder in closing { forwarder.close() }
        return now
    }

    /// Where the transport is, read in one step: a JavaScript runtime that
    /// starts late never sees a phase from one epoch with listeners from another.
    public func snapshot() -> MeshTransportSnapshot {
        lock.withLock { currentSnapshot() }
    }

    /// Lock held.
    private func currentSnapshot() -> MeshTransportSnapshot {
        MeshTransportSnapshot(foreground: foreground, epoch: epoch, listeners: sortedListeners())
    }

    /// The node forgot `instanceId` (or, with nil, was reset to a new
    /// identity): whatever that machine granted no longer counts. Its
    /// listener stays bound and refuses, its connections close, and session
    /// answers still in flight change nothing.
    public func invalidate(_ instanceId: String?) {
        let closing: [MeshForwarder] = lock.withLock {
            let affected = instanceId.map { machines[$0].map { [$0] } ?? [] } ?? Array(machines.values)
            var closing: [MeshForwarder] = []
            for machine in affected {
                machine.mode = .refusing
                closing += lapse(machine)
            }
            return closing
        }
        for forwarder in closing { forwarder.close() }
    }

    /// The app is back. With `rebind`, every listener is cancelled and bound
    /// again, on the same port when it can be (iOS: a resumed listener may be
    /// dead while it reports ready). Listeners stay refusing until a fresh
    /// guarded session lets each forward.
    ///
    /// `requestedAt` is `currentEpoch` read when the foreground was observed.
    /// The transition commits only if no background came since (the epoch is
    /// unchanged at commit), so a foreground queued behind a busy worker can
    /// never reopen the transport after a later background. Returns the new
    /// epoch and the listeners, each with its previous port when it moved,
    /// or nil when the transition was stale.
    public func enterForeground(rebind: Bool, requestedAt: UInt64) -> (epoch: UInt64, listeners: [MeshListenerInfo])? {
        guard lock.withLock({ epoch == requestedAt && !foreground }) else { return nil }
        var moved: [String: UInt16] = [:]
        if rebind {
            bindLock.withLock {
                let all = lock.withLock { Array(machines.values) }
                for machine in all {
                    let previous = machine.listener.port
                    let now = (try? machine.listener.rebind()) ?? 0
                    if now != previous { moved[machine.instanceId] = previous }
                }
            }
        }
        return lock.withLock {
            // Stale, or the transport never left the foreground (a replayed start):
            // nothing to commit, and nothing in flight is abandoned.
            guard epoch == requestedAt, !foreground else { return nil }
            epoch += 1
            foreground = true
            let listeners = machines.values
                .map { info($0, previousPort: moved[$0.instanceId]) }
                .sorted { $0.instanceId < $1.instanceId }
            return (epoch, listeners)
        }
    }

    /// A listener died while bound: bind it again, on its port if it can be.
    /// If the port moved, the follower hears `rebound` with the port it left.
    private func recover(_ instanceId: String) {
        let event: MeshMachineEvent? = bindLock.withLock {
            guard let machine = lock.withLock({ machines[instanceId] }) else { return nil }
            let previous = machine.listener.port
            let now = (try? machine.listener.rebind()) ?? 0
            guard now != previous else { return nil }
            return lock.withLock { MeshMachineEvent(listener: info(machine, previousPort: previous), reason: "rebound") }
        }
        if let event { onEvent(event) }
    }

    func failListenerForTests(_ instanceId: String) {
        recover(instanceId)
    }

    // MARK: - Calls on a machine's lane

    /// `noli_mesh_wait_ready` for one machine, on its lane.
    public func waitReady(_ instanceId: String, timeoutMs: UInt32, completion: @escaping (Result<Void, MeshFailure>) -> Void) {
        guard MeshInstance.isValid(instanceId) else { return completion(.failure(.invalidInstance)) }
        let started = currentEpoch
        let admitted = controlLanes.run(instanceId) { [weak self] in
            guard let self, let dialer = self.dialer else { return completion(.failure(.notStarted)) }
            let result = Result { try dialer.waitReady(instanceId: instanceId, timeoutMs: timeoutMs) }
                .mapError(Self.failure)
            completion(self.currentEpoch == started ? result : .failure(.cancelled))
        }
        if !admitted { completion(.failure(.busy)) }
    }

    /// One allowed request over an unforwarded dial, on the machine's lane.
    /// A session answer updates the machine's guard.
    public func exchange(
        _ instanceId: String,
        _ request: MeshExchangeRequest,
        completion: @escaping (Result<MeshExchangeResponse, MeshFailure>) -> Void
    ) {
        guard MeshInstance.isValid(instanceId) else { return completion(.failure(.invalidInstance)) }
        let started = currentEpoch
        // Numbered when it starts, so only answers newer than the last applied one count.
        let sequence: UInt64 = request.isSession ? lock.withLock {
            guard let machine = machines[instanceId] else { return 0 }
            machine.sessionsStarted += 1
            return machine.sessionsStarted
        } : 0
        let admitted = controlLanes.run(instanceId) { [weak self] in
            guard let self, let dialer = self.dialer else { return completion(.failure(.notStarted)) }
            let result: Result<MeshExchangeResponse, MeshFailure> = Result {
                let descriptor = MeshDescriptor(try dialer.dial(instanceId: instanceId, forwarded: false))
                defer { descriptor.close() }
                // A dial that completes after a background sends nothing: the stream carries this phone's identity.
                guard self.currentEpoch == started else { throw MeshFailure.cancelled }
                return try MeshExchange.perform(
                    descriptor: descriptor,
                    request: request,
                    limits: self.options.exchange,
                    isCancelled: { self.currentEpoch != started }
                )
            }.mapError(Self.failure)
            completion(self.settleExchange(instanceId, request, result, epoch: started, sequence: sequence))
        }
        if !admitted { completion(.failure(.busy)) }
    }

    // MARK: - Tests and teardown

    /// Forwarded connections open for `instanceId`.
    public func openConnections(_ instanceId: String) -> Int {
        lock.withLock { machines[instanceId]?.forwarders.count ?? 0 }
    }

    func forwardersForTests(_ instanceId: String) -> [MeshForwarder] {
        lock.withLock { machines[instanceId].map { Array($0.forwarders.values) } ?? [] }
    }

    func machineListenerForTests(_ instanceId: String) -> MeshListener? {
        lock.withLock { machines[instanceId]?.listener }
    }

    /// Closes every listener and connection (tests: the app keeps them for the process).
    public func shutdown() {
        let all: [Machine] = lock.withLock {
            let all = Array(machines.values)
            machines.removeAll()
            return all
        }
        for machine in all {
            machine.listener.cancel()
            for forwarder in machine.forwarders.values { forwarder.close() }
        }
    }

    // MARK: - Private

    private func info(_ machine: Machine, previousPort: UInt16?) -> MeshListenerInfo {
        MeshListenerInfo(
            instanceId: machine.instanceId,
            port: machine.listener.port,
            mode: machine.mode,
            previousPort: previousPort
        )
    }

    /// Lock held. The machine's grant lapses and its listener refuses; returns
    /// the connections to close and, if it was forwarding, the event to send.
    private func revoke(_ machine: Machine, reason: String) -> ([MeshForwarder], MeshMachineEvent?) {
        let wasForwarding = machine.mode == .forwarding
        machine.mode = .refusing
        let closing = lapse(machine)
        guard wasForwarding else { return (closing, nil) }
        return (closing, MeshMachineEvent(listener: info(machine, previousPort: nil), reason: reason))
    }

    /// Lock held. The machine's grant lapses, and so does every session answer
    /// still in flight: only a session asked from now on can grant again.
    /// Returns the connections to close.
    private func lapse(_ machine: Machine) -> [MeshForwarder] {
        machine.guardEpoch = 0
        machine.sessionApplied = machine.sessionsStarted
        return openForwarders(machine)
    }

    /// Lock held. The machine's open connections. They stay listed until they
    /// have closed (`forget`), so any later teardown finds and waits for them.
    private func openForwarders(_ machine: Machine) -> [MeshForwarder] {
        Array(machine.forwarders.values)
    }

    /// Lock held.
    private func sortedListeners() -> [MeshListenerInfo] {
        machines.values.map { info($0, previousPort: nil) }.sorted { $0.instanceId < $1.instanceId }
    }

    private static func failure(_ error: Error) -> MeshFailure {
        error as? MeshFailure ?? MeshFailure(code: "internal", message: "The Mesh call failed unexpectedly.")
    }

    /// Applies a finished exchange to the machine's guard, unless the epoch moved.
    private func settleExchange(
        _ instanceId: String,
        _ request: MeshExchangeRequest,
        _ result: Result<MeshExchangeResponse, MeshFailure>,
        epoch started: UInt64,
        sequence: UInt64
    ) -> Result<MeshExchangeResponse, MeshFailure> {
        var event: MeshMachineEvent?
        var closing: [MeshForwarder] = []
        // Parsed before the lock: the body is the machine's, of any shape.
        let guarded = request.isSession && (try? result.get()).map { $0.status == 200 && Self.carriesGuard($0.body) } == true
        let outcome: Result<MeshExchangeResponse, MeshFailure> = lock.withLock {
            guard epoch == started else { return .failure(.cancelled) }
            guard let machine = machines[instanceId] else { return result }
            switch result {
            case .success where request.isSession:
                // Older than an answer already applied, asked before a denial or a forget, or
                // sent before the machine was bound: it grants nothing, and the caller must
                // not act on it either.
                guard sequence > machine.sessionApplied else { return .failure(.cancelled) }
                machine.sessionApplied = sequence
                if guarded {
                    machine.guardEpoch = epoch
                } else if machine.mode == .forwarding {
                    // The machine answered without the guard: whatever it granted before no longer counts.
                    (closing, event) = revoke(machine, reason: "guard_lost")
                } else {
                    machine.guardEpoch = 0
                }
            case .failure(let failure) where failure.code == "denied":
                (closing, event) = revoke(machine, reason: "denied")
                event = MeshMachineEvent(listener: info(machine, previousPort: nil), reason: "denied")
            default:
                break
            }
            return result
        }
        for forwarder in closing { forwarder.close() }
        if let event { onEvent(event) }
        return outcome
    }

    /// Whether a session grant's JSON carries `forwardedGuard: true`, exactly.
    static func carriesGuard(_ body: String) -> Bool {
        guard let data = body.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let raw = object["forwardedGuard"] as? NSNumber,
              // JSONSerialization reads 1 as an NSNumber too; only the literal true counts.
              CFGetTypeID(raw) == CFBooleanGetTypeID()
        else { return false }
        return raw.boolValue
    }

    /// A connection accepted by `instanceId`'s listener.
    private func accepted(_ connection: NWConnection, by instanceId: String) {
        let started: UInt64? = lock.withLock {
            guard foreground, let machine = machines[instanceId], machine.mode == .forwarding,
                  machine.guardEpoch == epoch, machine.forwarders.count < options.connectionLimit
            else { return nil }
            return epoch
        }
        guard let started else {
            connection.cancel()
            return
        }
        let forwarder = MeshForwarder(connection: connection) { [weak self] closed in
            self?.forget(closed, of: instanceId)
        }
        let registered: Bool = lock.withLock {
            guard epoch == started, let machine = machines[instanceId], machine.mode == .forwarding else { return false }
            machine.forwarders[ObjectIdentifier(forwarder)] = forwarder
            return true
        }
        guard registered else {
            connection.cancel()
            return
        }
        forwarder.start()
        let admitted = lanes.run(instanceId) { [weak self] in
            self?.dialForwarded(forwarder, for: instanceId, epoch: started)
        }
        if !admitted { forwarder.close() }
    }

    private func dialForwarded(_ forwarder: MeshForwarder, for instanceId: String, epoch started: UInt64) {
        guard let dialer else { return forwarder.close() }
        // Nothing is dialled for a connection that closed, or after a background, while it waited for a lane.
        guard !forwarder.isClosed, currentEpoch == started else { return forwarder.close() }
        let dialled: Result<MeshDescriptor, MeshFailure> = Result {
            MeshDescriptor(try dialer.dial(instanceId: instanceId, forwarded: true))
        }.mapError(Self.failure)
        switch dialled {
        case .success(let descriptor):
            let current: Bool = lock.withLock {
                epoch == started && machines[instanceId]?.mode == .forwarding
            }
            if current {
                forwarder.attach(descriptor)
            } else {
                // Late: the app went to the background or the listener stopped forwarding meanwhile.
                descriptor.close()
                forwarder.close()
            }
        case .failure(let failure) where failure.code == "denied":
            // A denial counts only in the epoch its dial started in: a stale one
            // must not revoke a grant the machine made since.
            var current = false
            var event: MeshMachineEvent?
            var closing: [MeshForwarder] = []
            lock.withLock {
                guard epoch == started, let machine = machines[instanceId] else { return }
                current = true
                let revoked = revoke(machine, reason: "denied")
                closing = revoked.0.filter { $0 !== forwarder }
                event = revoked.1
            }
            if current {
                forwarder.reject(denied: true)
            } else {
                forwarder.close()
            }
            for other in closing { other.close() }
            if let event { onEvent(event) }
        case .failure:
            forwarder.close()
        }
    }

    private func forget(_ forwarder: MeshForwarder, of instanceId: String) {
        lock.withLock { _ = machines[instanceId]?.forwarders.removeValue(forKey: ObjectIdentifier(forwarder)) }
    }
}
