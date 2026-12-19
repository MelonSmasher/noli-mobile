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
    /// The port it had before, when it moved: after a rebind on resume that
    /// landed on another port, or after the listener failed (`unbound`).
    /// Never 0.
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
    /// `unbound`: the listener failed while bound. It refuses, its grant is
    /// gone, and its port reads 0 until `bind` binds it again, on the same
    /// port if it can (`listener.previousPort` is the one it had). Its open
    /// connections close when `bind` (or `setForwarding(false)`) is called.
    public let reason: String
}

/// Every paired machine's loopback listener, and the rules for when one may
/// forward (`.noli-port/PORT-PLAN.md` §5.2):
///
/// - A listener is bound once per process, starts refusing, and stays
///   bound. Only `rebind()` on resume moves it, to the same port if it can.
///   One that fails while bound is reported `unbound` and stays unbound
///   until `bind` is called for it again.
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
        /// apps opening a listener's port can fill the dial lanes, never these.
        /// The follower's own waits share them, so it keeps one wait per machine.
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
        /// Moves whenever everything the machine granted lapses (a denial, a
        /// forget, a reset, a background). A denial, or a forwarded dial, only
        /// counts in the generation it started in.
        var generation: UInt64 = 1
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
    /// The port each listener had before a rebind moved it, kept until a foreground reports it:
    /// a foreground that did not commit (a background came first) leaves it to the next one.
    private var unreportedMoves: [String: UInt16] = [:]
    /// Forgets in progress, by machine, and resets or disconnects in progress (every machine):
    /// while one is pending, no session answer grants anything.
    private var fenced: [String: Int] = [:]
    private var fencedAll = 0
    /// Serialises binds and rebinds, which wait on Network.framework.
    private let bindLock = NSLock()
    /// Tests only: runs after a listener stopped forwarding, before its connections close.
    private var beforeClosing: (() -> Void)?

    var beforeClosingForTests: (() -> Void)? {
        get { lock.withLock { beforeClosing } }
        set { lock.withLock { beforeClosing = newValue } }
    }

    /// Tests only: runs after each listener a foreground rebound, outside every lock.
    private var afterRebind: ((String) -> Void)?

    var afterRebindForTests: ((String) -> Void)? {
        get { lock.withLock { afterRebind } }
        set { lock.withLock { afterRebind = newValue } }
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
    /// machine already bound keeps its listener and port. One left unbound
    /// (it failed, or a rebind could not bind it) is bound again, on its last
    /// port if it can be.
    public func bind(_ instanceId: String) throws -> MeshListenerInfo {
        try MeshInstance.require(instanceId)
        return try bindLock.withLock {
            if let existing = lock.withLock({ machines[instanceId] }) {
                if existing.listener.port == 0 {
                    // Bound again after a failure, whether or not the transport has heard of it yet:
                    // what was granted under the old listener lapses, and its connections close (the
                    // follower suspended the registration before binding again).
                    let closing: [MeshForwarder] = lock.withLock {
                        existing.mode = .refusing
                        return lapse(existing)
                    }
                    for forwarder in closing { forwarder.close() }
                    _ = try existing.listener.restore()
                }
                return try bound(existing)
            }
            let listener = MeshListener(instanceId: instanceId, failed: { [weak self] port, incarnation in
                self?.unbound(instanceId, previousPort: port, incarnation: incarnation)
            }, accept: { [weak self] connection in
                self?.accepted(connection, by: instanceId)
            })
            try listener.bind(port: 0)
            let machine = Machine(instanceId: instanceId, listener: listener)
            lock.withLock { machines[instanceId] = machine }
            return try bound(machine)
        }
    }

    /// The machine's listener, if it is still bound: one that failed before the machine was listed
    /// stays listed, refusing and unbound, and the next `bind` binds it again.
    private func bound(_ machine: Machine) throws -> MeshListenerInfo {
        let current: MeshListenerInfo = lock.withLock {
            let current = info(machine, previousPort: nil)
            // JavaScript reads the port it is on now: a move not yet reported is old news.
            if current.port != 0 { unreportedMoves[machine.instanceId] = nil }
            return current
        }
        guard current.port != 0 else { throw MeshFailure.bindFailed }
        return current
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
            guard machine.listener.port != 0 else { throw MeshFailure.bindFailed }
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
        let closing: [MeshForwarder] = lock.withLock { lapseAll(instanceId) }
        for forwarder in closing { forwarder.close() }
    }

    /// A forget of `instanceId`, or a reset or disconnect (nil), is about to be queued: what the
    /// machines it covers granted lapses now, and until `unfence` no session answer grants again.
    public func fence(_ instanceId: String?) {
        let closing: [MeshForwarder] = lock.withLock {
            if let instanceId { fenced[instanceId, default: 0] += 1 } else { fencedAll += 1 }
            return lapseAll(instanceId)
        }
        for forwarder in closing { forwarder.close() }
    }

    /// The fenced operation ran (or failed). In one step, every answer asked while it was pending
    /// lapses and the fence lifts: only a session asked from now on grants.
    public func unfence(_ instanceId: String?) {
        let closing: [MeshForwarder] = lock.withLock {
            let closing = lapseAll(instanceId)
            if let instanceId {
                let left = (fenced[instanceId] ?? 1) - 1
                fenced[instanceId] = left > 0 ? left : nil
            } else {
                fencedAll = max(0, fencedAll - 1)
            }
            return closing
        }
        for forwarder in closing { forwarder.close() }
    }

    /// Lock held. `instanceId`'s grant lapses (nil: every machine's) and its listener refuses.
    private func lapseAll(_ instanceId: String?) -> [MeshForwarder] {
        let affected = instanceId.map { machines[$0].map { [$0] } ?? [] } ?? Array(machines.values)
        var closing: [MeshForwarder] = []
        for machine in affected {
            machine.mode = .refusing
            closing += lapse(machine)
        }
        return closing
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
        guard foregroundWouldCommit(requestedAt: requestedAt) else { return nil }
        var moved: [String: UInt16] = [:]
        if rebind {
            let current: Bool = bindLock.withLock {
                let all = lock.withLock { Array(machines.values) }
                for machine in all {
                    // A background that came meanwhile wins: no more listeners are touched for a stale resume.
                    guard foregroundWouldCommit(requestedAt: requestedAt) else { return false }
                    // An unbound listener's previous port is the one it last had.
                    let previous = machine.listener.port != 0 ? machine.listener.port : machine.listener.lastBoundPort
                    let now = (try? machine.listener.rebind()) ?? 0
                    if now != previous && previous != 0 {
                        // The first port not yet reported is the one JavaScript knows.
                        lock.withLock {
                            if unreportedMoves[machine.instanceId] == nil { unreportedMoves[machine.instanceId] = previous }
                        }
                    }
                    lock.withLock { afterRebind }?(machine.instanceId)
                }
                return true
            }
            guard current else { return nil }
        }
        return lock.withLock {
            // Stale, or the transport never left the foreground (a replayed start):
            // nothing to commit, and nothing in flight is abandoned.
            guard epoch == requestedAt, !foreground else { return nil }
            epoch += 1
            foreground = true
            let moved = unreportedMoves
            unreportedMoves = [:]
            let listeners = machines.values
                .map { machine in
                    let previous = moved[machine.instanceId].flatMap { $0 != machine.listener.port ? $0 : nil }
                    return info(machine, previousPort: previous)
                }
                .sorted { $0.instanceId < $1.instanceId }
            return (epoch, listeners)
        }
    }

    /// Whether a foreground observed at `requestedAt` would still commit: no
    /// background came since, and the transport is in the background. The
    /// runtime checks it before resuming the node for that foreground.
    public func foregroundWouldCommit(requestedAt: UInt64) -> Bool {
        lock.withLock { epoch == requestedAt && !foreground }
    }

    /// `instanceId`'s listener failed while bound (on the listener's queue; its port already reads 0).
    /// Nothing is bound again here, so a port that may still be live is never given up and taken
    /// again behind the follower's back. The machine refuses and its grant lapses; its open
    /// connections stay up until the follower binds again or stops forwarding, so they never drop
    /// before it has suspended the registration. A report for a listener already replaced is stale.
    private func unbound(_ instanceId: String, previousPort: UInt16, incarnation: UInt64) {
        let event: MeshMachineEvent? = lock.withLock {
            guard let machine = machines[instanceId], machine.listener.incarnation == incarnation,
                  machine.listener.port == 0
            else { return nil }
            machine.mode = .refusing
            _ = lapse(machine)
            // In the background nobody acts on it: the next foreground binds every listener again
            // and reports where each is.
            guard foreground else { return nil }
            let previous: UInt16? = previousPort == 0 ? nil : previousPort
            return MeshMachineEvent(listener: info(machine, previousPort: previous), reason: "unbound")
        }
        if let event { onEvent(event) }
    }

    func unboundForTests(_ instanceId: String, previousPort: UInt16, incarnation: UInt64) {
        unbound(instanceId, previousPort: previousPort, incarnation: incarnation)
    }

    func failListenerForTests(_ instanceId: String) {
        lock.withLock { machines[instanceId]?.listener }?.failForTests()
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
        // Numbered when it starts, so only answers newer than the last applied one count,
        // and tied to the epoch and generation it started in.
        let started: Started = lock.withLock {
            guard let machine = machines[instanceId] else { return Started(epoch: epoch, generation: 0, sequence: 0) }
            guard request.isSession else { return Started(epoch: epoch, generation: machine.generation, sequence: 0) }
            machine.sessionsStarted += 1
            return Started(
                epoch: epoch, generation: machine.generation, sequence: machine.sessionsStarted,
                bound: machine.listener.port != 0
            )
        }
        let admitted = controlLanes.run(instanceId) { [weak self] in
            guard let self, let dialer = self.dialer else { return completion(.failure(.notStarted)) }
            let result: Result<MeshExchangeResponse, MeshFailure> = Result {
                let descriptor = MeshDescriptor(try dialer.dial(instanceId: instanceId, forwarded: false))
                defer { descriptor.close() }
                // A dial that completes after a background sends nothing: the stream carries this phone's identity.
                guard self.currentEpoch == started.epoch else { throw MeshFailure.cancelled }
                return try MeshExchange.perform(
                    descriptor: descriptor,
                    request: request,
                    limits: self.options.exchange,
                    isCancelled: { self.currentEpoch != started.epoch }
                )
            }.mapError(Self.failure)
            completion(self.settleExchange(instanceId, request, result, started: started))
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
            for forwarder in lock.withLock({ openForwarders(machine) }) { forwarder.close() }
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

    /// Lock held. The machine refused this phone: everything it granted
    /// lapses (`lapse`). Returns the connections to close and the event to
    /// send: always for a forwarded dial, which has no caller to tell, and
    /// for an exchange only if the listener was forwarding.
    private func deny(_ machine: Machine, announce always: Bool = false) -> ([MeshForwarder], MeshMachineEvent?) {
        let wasForwarding = machine.mode == .forwarding
        machine.mode = .refusing
        let closing = lapse(machine)
        guard wasForwarding || always else { return (closing, nil) }
        return (closing, MeshMachineEvent(listener: info(machine, previousPort: nil), reason: "denied"))
    }

    /// Lock held. A session answer without the guard: the grant it had goes
    /// and the listener refuses, but sessions asked after this one still
    /// count, since their answers are newer. Returns the connections to
    /// close and, if it was forwarding, the event to send.
    private func withdrawGuard(_ machine: Machine) -> ([MeshForwarder], MeshMachineEvent?) {
        let wasForwarding = machine.mode == .forwarding
        machine.mode = .refusing
        machine.guardEpoch = 0
        // Dials made under the withdrawn grant are stale: their connections close here.
        machine.generation += 1
        let closing = openForwarders(machine)
        guard wasForwarding else { return (closing, nil) }
        return (closing, MeshMachineEvent(listener: info(machine, previousPort: nil), reason: "guard_lost"))
    }

    /// Lock held. The machine's grant lapses, and so does every session answer
    /// still in flight, and every denial or forwarded dial already started:
    /// only a session asked from now on can grant again. Returns the
    /// connections to close.
    private func lapse(_ machine: Machine) -> [MeshForwarder] {
        machine.guardEpoch = 0
        machine.sessionApplied = machine.sessionsStarted
        machine.generation += 1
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

    /// Where an exchange started: its epoch, the machine's generation, and
    /// (a session) its number.
    private struct Started {
        let epoch: UInt64
        let generation: UInt64
        let sequence: UInt64
        /// Whether the listener was bound when it was asked: one asked while unbound grants nothing.
        var bound = true
    }

    /// What a session exchange's result says about the guard.
    private enum SessionAnswer {
        /// A 200 that carries `forwardedGuard: true`.
        case granted
        /// An answer without the guard, including one too large or malformed to read.
        case withheld
        /// No answer (a dial that failed, a timeout, a cancel): nothing changes. A stream that
        /// drops after the request went out reads as `protocol`, an answer it could not read.
        case none

        init(_ result: Result<MeshExchangeResponse, MeshFailure>) {
            switch result {
            case .success(let response):
                self = response.status == 200 && MeshTransport.carriesGuard(response.body) ? .granted : .withheld
            case .failure(let failure) where failure.code == "protocol" || failure.code == "too_large":
                self = .withheld
            case .failure:
                self = .none
            }
        }
    }

    /// Applies a finished exchange to the machine's guard, unless the epoch moved.
    private func settleExchange(
        _ instanceId: String,
        _ request: MeshExchangeRequest,
        _ result: Result<MeshExchangeResponse, MeshFailure>,
        started: Started
    ) -> Result<MeshExchangeResponse, MeshFailure> {
        var event: MeshMachineEvent?
        var closing: [MeshForwarder] = []
        // Parsed before the lock: the body is the machine's, of any shape.
        let answer = request.isSession ? SessionAnswer(result) : .none
        let outcome: Result<MeshExchangeResponse, MeshFailure> = lock.withLock {
            guard epoch == started.epoch else { return .failure(.cancelled) }
            guard let machine = machines[instanceId] else { return result }
            if case .failure(let failure) = result, failure.code == "denied" {
                // A denial counts for the grants it was asked under. One from before a forget, a
                // reset or another denial is stale: the caller must not take it as this machine's word.
                guard machine.generation == started.generation else { return .failure(.cancelled) }
                (closing, event) = deny(machine)
                return result
            }
            if case .none = answer { return result }
            guard let applied = apply(answer, to: machine, sequence: started.sequence, asked: started.bound) else {
                return result.flatMap { _ in .failure(.cancelled) }
            }
            (closing, event) = applied
            return result
        }
        for forwarder in closing { forwarder.close() }
        if let event { onEvent(event) }
        return outcome
    }

    /// Lock held. Applies a session answer and returns what it closes and announces; nil when it is
    /// out of date (older than one already applied, asked before a denial, forget or reset, sent before
    /// the machine was bound, or a grant asked while a forget, reset or disconnect is pending).
    private func apply(
        _ answer: SessionAnswer,
        to machine: Machine,
        sequence: UInt64,
        asked bound: Bool
    ) -> ([MeshForwarder], MeshMachineEvent?)? {
        // No grant while a forget, reset or disconnect is pending, or for a session asked or answered
        // while the listener was unbound (also while `bind` was still binding it again).
        let fencedNow = fencedAll > 0 || fenced[machine.instanceId] != nil || machine.listener.port == 0 || !bound
        if case .granted = answer, fencedNow { return nil }
        guard sequence > machine.sessionApplied else { return nil }
        machine.sessionApplied = sequence
        if case .granted = answer {
            machine.guardEpoch = epoch
            return ([], nil)
        }
        // Whatever the machine granted before no longer counts.
        return withdrawGuard(machine)
    }

    /// Whether a session grant's JSON carries `forwardedGuard: true`, exactly, in a strictly valid
    /// document, read the same way as on Android.
    static func carriesGuard(_ body: String) -> Bool {
        StrictJSON.topLevelTrue(body, key: "forwardedGuard")
    }

    /// A connection accepted by `instanceId`'s listener.
    private func accepted(_ connection: NWConnection, by instanceId: String) {
        let forwarder = MeshForwarder(connection: connection) { [weak self] closed in
            self?.forget(closed, of: instanceId)
        }
        // Checked and listed in one step: a teardown either sees it or it is refused.
        let admittedAt: (epoch: UInt64, generation: UInt64)? = lock.withLock {
            guard foreground, let machine = machines[instanceId], machine.mode == .forwarding,
                  machine.guardEpoch == epoch, machine.forwarders.count < options.connectionLimit
            else { return nil }
            machine.forwarders[ObjectIdentifier(forwarder)] = forwarder
            return (epoch, machine.generation)
        }
        guard let admittedAt else {
            connection.cancel()
            return
        }
        forwarder.start()
        let admitted = lanes.run(instanceId) { [weak self] in
            self?.dialForwarded(forwarder, for: instanceId, epoch: admittedAt.epoch, generation: admittedAt.generation)
        }
        if !admitted { forwarder.close() }
    }

    /// Lock held. Whether `instanceId` still forwards under the grant a call
    /// started with: same epoch, same generation.
    private func isCurrent(_ instanceId: String, _ started: UInt64, _ generation: UInt64) -> Bool {
        guard epoch == started, let machine = machines[instanceId] else { return false }
        return machine.mode == .forwarding && machine.generation == generation
    }

    private func dialForwarded(_ forwarder: MeshForwarder, for instanceId: String, epoch started: UInt64, generation: UInt64) {
        guard let dialer else { return forwarder.close() }
        // Nothing is dialled for a connection that closed while it waited for a lane, or once its
        // grant is gone (a background, a refusing or failed listener, a forget or a denial): the
        // stream would only be closed again. One whose listener failed stays up, unbridged.
        guard !forwarder.isClosed, lock.withLock({ isCurrent(instanceId, started, generation) }) else {
            return closeUnlessUnbound(forwarder, for: instanceId, epoch: started)
        }
        let dialled: Result<MeshDescriptor, MeshFailure> = Result {
            MeshDescriptor(try dialer.dial(instanceId: instanceId, forwarded: true))
        }.mapError(Self.failure)
        switch dialled {
        case .success(let descriptor):
            switch lock.withLock({ landing(forwarder, for: instanceId, epoch: started, generation: generation) }) {
            case .attach:
                forwarder.attach(descriptor)
            case .keepUnbridged:
                descriptor.close()
            case .close:
                // Late: a background, a refusing listener, a forget or a denial came meanwhile.
                descriptor.close()
                forwarder.close()
            }
        case .failure(let failure) where failure.code == "denied":
            forwardedDenied(forwarder, for: instanceId, epoch: started, generation: generation)
        case .failure:
            closeUnlessUnbound(forwarder, for: instanceId, epoch: started)
        }
    }

    /// Closes a connection whose dial came to nothing, unless its listener failed meanwhile: then
    /// it stays up, unbridged, until the follower binds again or stops forwarding.
    private func closeUnlessUnbound(_ forwarder: MeshForwarder, for instanceId: String, epoch started: UInt64) {
        if !lock.withLock({ keepsUnbridged(forwarder, for: instanceId, epoch: started) }) { forwarder.close() }
    }

    /// Lock held. Whether `forwarder`'s listener failed since it was accepted, in this epoch.
    private func keepsUnbridged(_ forwarder: MeshForwarder, for instanceId: String, epoch started: UInt64) -> Bool {
        guard epoch == started, let machine = machines[instanceId], machine.listener.port == 0 else { return false }
        return machine.forwarders[ObjectIdentifier(forwarder)] != nil
    }

    /// A forwarded dial came back denied. It counts only under the grant its dial started with: a
    /// stale one must not revoke a grant the machine made since.
    private func forwardedDenied(_ forwarder: MeshForwarder, for instanceId: String, epoch started: UInt64, generation: UInt64) {
        var current = false
        var event: MeshMachineEvent?
        var closing: [MeshForwarder] = []
        lock.withLock {
            guard epoch == started, let machine = machines[instanceId], machine.generation == generation else { return }
            current = true
            let denied = deny(machine, announce: true)
            closing = denied.0.filter { $0 !== forwarder }
            event = denied.1
        }
        // The others close first, and the follower hears it, before answering this one waits a
        // moment for its client.
        for other in closing { other.close() }
        if let event { onEvent(event) }
        if current {
            forwarder.reject(denied: true)
        } else {
            closeUnlessUnbound(forwarder, for: instanceId, epoch: started)
        }
    }

    /// What becomes of a forwarded dial that completed.
    private enum Landing {
        case attach
        /// Its listener failed meanwhile: the connection stays up, unbridged, until the follower
        /// binds again or stops forwarding, so it never drops before the registration is suspended.
        case keepUnbridged
        case close
    }

    /// Lock held.
    private func landing(_ forwarder: MeshForwarder, for instanceId: String, epoch started: UInt64, generation: UInt64) -> Landing {
        if isCurrent(instanceId, started, generation) { return .attach }
        return keepsUnbridged(forwarder, for: instanceId, epoch: started) ? .keepUnbridged : .close
    }

    private func forget(_ forwarder: MeshForwarder, of instanceId: String) {
        lock.withLock { _ = machines[instanceId]?.forwarders.removeValue(forKey: ObjectIdentifier(forwarder)) }
    }
}
