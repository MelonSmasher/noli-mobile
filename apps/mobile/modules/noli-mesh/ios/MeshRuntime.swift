import Foundation
import Network
import UIKit

/// The process's one Mesh Core node and everything attached to it: the key
/// protector, the status stream, network-path reports, app lifecycle, and
/// the loopback transport (one listener per paired machine) that dials
/// through the node.
///
/// Module instances (one per JavaScript runtime) are views onto it. A reload
/// creates a new view and finds the node and its listeners as they were;
/// nothing closes them when a view goes away, so a reload never starts a
/// second node or moves a port.
///
/// Threads: lifecycle and control calls (open, enable, login, disconnect,
/// suspend, resume, set_network, forget, reset, discovery, pairing) run in
/// order on `worker`; the status stream has its own thread; waits, exchanges
/// and dials run per machine on the transport's lane threads, so a slow
/// machine never holds up another one or a background suspend. None of them
/// is the main or the JavaScript thread. `lock` guards the fields below it
/// and is never held across a Mesh Core call.
final class MeshRuntime: @unchecked Sendable {
    struct Configuration {
        let stateDirectory: URL
        let keychainService: String
        /// Read from UIKit on the main thread when nil.
        let displayName: String?

        /// Application Support/noli-mesh, Keychain service `<bundle id>.noli-mesh`.
        static func product() -> Configuration {
            let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            let bundle = Bundle.main.bundleIdentifier ?? "codes.noli.mobile"
            return Configuration(
                stateDirectory: support.appendingPathComponent("noli-mesh", isDirectory: true),
                keychainService: "\(bundle).noli-mesh",
                displayName: nil
            )
        }
    }

    struct Info {
        let abiVersion: UInt32
        let opens: Int
        let opened: Bool
        let forwardedDial: Bool
    }

    struct Snapshot {
        let seq: UInt64
        let json: String
    }

    /// What the app's lifecycle did to the transport, for JavaScript
    /// (`lifecycle` events). `foreground` comes after the node resumed and
    /// every listener was bound again; each machine then needs a fresh
    /// session before its listener forwards.
    struct LifecycleEvent {
        let phase: String
        let epoch: UInt64
        let listeners: [MeshListenerInfo]
    }

    /// At most this many `nextStatus` calls wait at once, across every view.
    static let maxWaiters = 8
    /// Upper bound for one suspend; the background task's remaining time lowers it.
    static let suspendTimeoutMs: UInt32 = 20000

    static let shared = MeshRuntime(configuration: .product(), protector: nil)

    let configuration: Configuration
    let protectorOverride: KeyProtecting?
    let worker = DispatchQueue(label: "codes.noli.mobile.mesh.worker", qos: .userInitiated)

    let lock = NSLock()
    var handle: UInt64 = 0
    private var bridge: KeyProtectorBridge?
    private var opens = 0
    var latest: Snapshot?
    private var waiters: [Waiter] = []
    var nextWaiter = 0
    var lifecycle = "foreground"
    /// The handle the last suspend was issued to (0 after a resume): what
    /// `lifecycle` says may predate the node, this may not.
    var suspendedHandle: UInt64 = 0
    var networkReports = 0
    var lastNetworkError: String?
    /// The device network as NWPathMonitor last reported it.
    var network = "unknown"
    private var moduleInstances = 0
    private var liveModules = 0
    /// The views attached and not yet detached, as Android's `View.destroyed`: a call or an
    /// observer that arrives for a view already gone is turned away.
    var liveViews = Set<Int>()
    var pathMonitor: NWPathMonitor?
    /// Each live view's listeners, by view.
    var networkListeners: [Int: () -> Void] = [:]
    var machineListeners: [Int: (MeshMachineEvent) -> Void] = [:]
    var lifecycleListeners: [Int: (LifecycleEvent) -> Void] = [:]
    /// Lifecycle announcements go out in epoch order.
    let lifecycleGate = MeshEpochGate()
    // Main thread only.
    var observers: [NSObjectProtocol] = []
    /// Tests only: runs on the worker just before `noli_mesh_open`.
    var beforeOpen: (() -> Void)?
    /// Tests only: runs on the main thread once `start` observes the app, before it queues the open.
    @MainActor var afterObserving: (@MainActor () -> Void)?
    /// Where the app is, read on the main thread; tests substitute it.
    @MainActor var applicationState: @MainActor () -> UIApplication.State = { UIApplication.shared.applicationState }

    /// Every paired machine's loopback listener (`MeshRuntime+Machines.swift`).
    let transport: MeshTransport
    /// The node as the transport's dialer. The transport holds its dialer
    /// weakly, so the runtime keeps it.
    private let nodeDialer: NodeDialer

    private struct Waiter {
        let id: Int
        let view: Int
        let after: UInt64
        let resume: (Result<Snapshot, MeshFailure>) -> Void
    }

    /// `protector` replaces the Keychain protector (tests wrap it to observe what passes through).
    init(configuration: Configuration, protector: KeyProtecting?) {
        self.configuration = configuration
        self.protectorOverride = protector
        // Built here, not lazily: the main thread, the worker and binds all
        // reach the transport, and there must only ever be one.
        let dialer = NodeDialer()
        nodeDialer = dialer
        transport = MeshTransport(dialer: dialer) { [weak dialer] event in
            dialer?.runtime?.announceMachine(event)
        }
        dialer.runtime = self
    }

    // MARK: - Views

    /// Registers a module instance; returns its id for `detach`.
    func attach() -> Int {
        lock.withLock {
            moduleInstances += 1
            liveModules += 1
            liveViews.insert(moduleInstances)
            return moduleInstances
        }
    }

    /// A module instance went away (its JavaScript runtime was torn down):
    /// its waiting status calls end with `cancelled` and its listeners go.
    /// Listeners and their modes stay: they belong to the process.
    func detach(_ view: Int) {
        let cancelled: [Waiter] = lock.withLock {
            // Once per view, however often it is detached.
            if liveViews.remove(view) != nil { liveModules -= 1 }
            networkListeners.removeValue(forKey: view)
            machineListeners.removeValue(forKey: view)
            lifecycleListeners.removeValue(forKey: view)
            let mine = waiters.filter { $0.view == view }
            waiters.removeAll { $0.view == view }
            return mine
        }
        for waiter in cancelled { waiter.resume(.failure(.cancelled)) }
    }

    // MARK: - Commands

    /// Opens the node once per process. Later calls return it with `opened == false`.
    func start() async throws -> Info {
        let name: String
        if let configured = configuration.displayName {
            name = configured
        } else {
            name = await MainActor.run { UIDevice.current.name }
        }
        // Observe the app before opening: a transition while the node opens
        // is then queued behind the open on the worker instead of being lost.
        await MainActor.run {
            self.observeLifecycle()
            self.gateNetworkToTheApp()
            self.afterObserving?()
        }
        let info = try await onWorker { try self.startOnWorker(name: name) }
        // And whatever happened before observation began is caught up here.
        await MainActor.run { self.reconcileLifecycle() }
        return info
    }

    func enable() async throws { try await command(MeshCore.enable) }
    func login() async throws { try await command(MeshCore.login) }
    /// Every machine's grant lapses from before the disconnect is queued until after it ran: after
    /// the node comes back, each machine needs a fresh session before it forwards again.
    func disconnect() async throws {
        transport.fence(nil)
        defer { transport.unfence(nil) }
        try await command(MeshCore.disconnect)
    }

    // Discovery and pairing (outgoing comparison pairing, noli_mesh.h).
    func discover() async throws { try await command(MeshCore.discover) }

    func pairStart(peerId: String) async throws -> String {
        try await onWorker {
            try MeshCore.pairStart(try self.requireHandle(), peerId: peerId)
        }
    }

    func pairConfirm(requestId: String) async throws {
        try await command { try MeshCore.pairConfirm($0, requestId: requestId) }
    }

    func pairCancel(requestId: String) async throws {
        try await command { try MeshCore.pairCancel($0, requestId: requestId) }
    }

    /// Calls `reply` with the first snapshot newer than `after`, at once or
    /// when the status thread publishes one, or with `cancelled` when `view`
    /// detaches. The caller does not wait: a JavaScript promise parked here
    /// holds no reference to its Expo app context, so a reload can tear the
    /// old context down (which detaches its view).
    func nextStatus(after: UInt64, view: Int, reply: @escaping (Result<Snapshot, MeshFailure>) -> Void) {
        let immediate: Result<Snapshot, MeshFailure>? = lock.withLock {
            // A view already detached: nothing would ever end this wait.
            guard liveViews.contains(view) else { return .failure(.cancelled) }
            guard handle != 0 else { return .failure(.notStarted) }
            if let latest, latest.seq > after { return .success(latest) }
            guard waiters.count < Self.maxWaiters else { return .failure(.tooManyWaiters) }
            nextWaiter += 1
            waiters.append(Waiter(id: nextWaiter, view: view, after: after, resume: reply))
            return nil
        }
        if let immediate { reply(immediate) }
    }

    /// `nextStatus` for Swift callers (tests).
    func nextStatus(after: UInt64, view: Int) async throws -> Snapshot {
        try await withCheckedThrowingContinuation { continuation in
            nextStatus(after: after, view: view) { continuation.resume(with: $0) }
        }
    }

    func diagnostics() -> Diagnostics {
        let fds = Self.openFileDescriptors()
        let listeners = transport.listeners()
        let epoch = transport.currentEpoch
        return lock.withLock {
            Diagnostics(
                opens: opens,
                open: handle != 0,
                waiters: waiters.count,
                statusSeq: latest?.seq ?? 0,
                lifecycle: lifecycle,
                networkReports: networkReports,
                lastNetworkError: lastNetworkError,
                network: network,
                openFds: fds,
                moduleInstances: moduleInstances,
                liveModules: liveModules,
                listeners: listeners.count,
                forwarding: listeners.filter { $0.mode == .forwarding }.count,
                epoch: epoch
            )
        }
    }

    /// Stops the transport and closes the node (tests only: the app keeps
    /// both for the process lifetime).
    func shutdown() async throws {
        transport.shutdown()
        try await onWorker {
            let current: UInt64 = self.lock.withLock {
                let current = self.handle
                self.handle = 0
                self.suspendedHandle = 0
                return current
            }
            self.pathMonitor?.cancel()
            self.pathMonitor = nil
            if current != 0 { try MeshCore.close(current) }
            self.lock.withLock { self.bridge = nil }
        }
    }

    // MARK: - Worker

    func onWorker<T>(_ body: @escaping () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { continuation in
            worker.async {
                continuation.resume(with: Result { try body() })
            }
        }
    }

    func command(_ call: @escaping (UInt64) throws -> Void) async throws {
        try await onWorker { try call(try self.requireHandle()) }
    }

    /// The open node's handle, from any thread.
    func requireHandle() throws -> UInt64 {
        let current = lock.withLock { handle }
        guard current != 0 else { throw MeshFailure.notStarted }
        return current
    }

    private func startOnWorker(name: String) throws -> Info {
        let existing: (opens: Int, handle: UInt64)? = lock.withLock { handle != 0 ? (opens, handle) : nil }
        if let existing {
            return Info(
                abiVersion: MeshCore.linkedAbiVersion,
                opens: existing.opens,
                opened: false,
                forwardedDial: MeshCore.forwardedDialAvailable
            )
        }
        let linked = MeshCore.linkedAbiVersion
        guard linked == MeshCore.abiVersion else { throw MeshFailure.abiMismatch(linked) }
        try prepareStateDirectory()
        let bridge = KeyProtectorBridge(
            protectorOverride ?? KeychainKeyProtector(service: configuration.keychainService)
        )
        beforeOpen?()
        let opened = try MeshCore.open(
            stateDirectory: configuration.stateDirectory.path,
            name: name,
            protector: bridge
        )
        let count: Int = lock.withLock {
            handle = opened
            // A node opened again numbers its status from the start.
            latest = nil
            self.bridge = bridge
            opens += 1
            return opens
        }
        startStatusThread(opened)
        startPathMonitor()
        // Cold start: a node the user left on reconnects with its saved enrolment. Best effort, as on
        // Android: the node is open either way, and `start` must still bring it in line with the app.
        if let json = try? MeshCore.status(opened), Self.isEnabled(json) {
            _ = try? MeshCore.enable(opened)
        }
        return Info(abiVersion: linked, opens: count, opened: true, forwardedDial: MeshCore.forwardedDialAvailable)
    }

    private static func isEnabled(_ json: String) -> Bool {
        guard let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return false }
        return object["enabled"] as? Bool ?? false
    }
}

extension MeshRuntime {
    /// What `diagnostics()` reports: counters for reloads, leaks, the network and the listeners.
    struct Diagnostics {
        let opens: Int
        let open: Bool
        let waiters: Int
        let statusSeq: UInt64
        let lifecycle: String
        let networkReports: Int
        let lastNetworkError: String?
        /// "available", "unavailable", or "unknown" before the path monitor reported.
        let network: String
        let openFds: Int
        let moduleInstances: Int
        /// Module instances not yet destroyed (one per live JavaScript runtime).
        let liveModules: Int
        /// Loopback listeners bound, and how many of them forward.
        let listeners: Int
        let forwarding: Int
        let epoch: UInt64
    }

    // MARK: - Status stream

    private func startStatusThread(_ handle: UInt64) {
        let thread = Thread { [weak self] in
            var seq: UInt64 = 0
            while true {
                do {
                    let next = try MeshCore.statusWait(handle, after: seq)
                    seq = next.seq
                    self?.publish(Snapshot(seq: next.seq, json: next.json))
                } catch let failure as MeshFailure where failure.code == "handle" {
                    self?.lost(handle, failure)
                    return
                } catch {
                    Thread.sleep(forTimeInterval: 1)
                }
            }
        }
        thread.name = "codes.noli.mobile.mesh.status"
        thread.qualityOfService = .utility
        thread.start()
    }

    /// Mesh Core no longer knows `opened` (it lost the handle): it is forgotten, so the next start
    /// opens a fresh node, and every wait on its status ends with `failure` rather than never.
    private func lost(_ opened: UInt64, _ failure: MeshFailure) {
        let ended: [Waiter] = lock.withLock {
            guard handle == opened else { return [] }
            handle = 0
            if suspendedHandle == opened { suspendedHandle = 0 }
            latest = nil
            let ended = waiters
            waiters.removeAll()
            return ended
        }
        for waiter in ended { waiter.resume(.failure(failure)) }
    }

    private func publish(_ snapshot: Snapshot) {
        let ready: [Waiter] = lock.withLock {
            latest = snapshot
            let ready = waiters.filter { $0.after < snapshot.seq }
            waiters.removeAll { $0.after < snapshot.seq }
            return ready
        }
        for waiter in ready { waiter.resume(.success(snapshot)) }
    }

    // MARK: - Diagnostics

    private static func openFileDescriptors() -> Int {
        let limit = getdtablesize()
        var count = 0
        for descriptor in 0..<limit where fcntl(descriptor, F_GETFD) != -1 {
            count += 1
        }
        return count
    }
}
