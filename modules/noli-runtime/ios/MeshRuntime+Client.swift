import Foundation

/// The Rust client facade (`NoliClient`, noli-client-mobile) for `MeshRuntime`.
///
/// One per process: constructed right after the node opens and kept for the
/// process lifetime. It dials paired servers through the node by its handle;
/// the node's keys never reach it. Values crossing it are dialect JSON
/// (64-bit integers as decimal strings); its failures are UiError JSON.
///
/// Each view (JavaScript runtime) is facade consumer `js-<view>`, attached on
/// its first stream use and detached when the view goes away.
///
/// Every facade call that waits is owned by the view that asked, and ends
/// with `cancelled` when that view detaches: its reply is released at once
/// and its task cancelled. `call` and `nextBatch` run through `RustFutures`,
/// which cancels the Rust future with the task (the published UniFFI 0.32.2
/// Swift binding would keep it until it resolved), so nothing of a detached
/// view waits on. `nextMachines` never parks in Rust per view: one owner
/// loop follows the facade's machine revisions and views wait here. A
/// command the facade already admitted runs to its end inside the facade;
/// only its result is dropped.
extension MeshRuntime {
    /// A facade machine snapshot (`machines` in the mobile schema).
    struct Machines {
        let revision: UInt64
        let json: String
    }

    struct MachineWaiter {
        let view: Int
        let after: UInt64
        let reply: (Result<String?, MeshFailure>) -> Void
    }

    /// A facade call in flight for `view`. Its task never holds `reply`, so
    /// a call that outlives its view retains nothing of it.
    struct ViewCall {
        let view: Int
        let reply: (Result<String?, MeshFailure>) -> Void
        var task: Task<Void, Never>?
    }

    static let clientName = "Noli"

    static func consumer(_ view: Int) -> String { "js-\(view)" }

    // MARK: - Lifetime

    /// Worker only. Constructs the facade on node `handle` unless it runs;
    /// its failure is a `client_error`.
    func installClient(handle: UInt64, device: String) throws {
        if lock.withLock({ client != nil }) { return }
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let created: NoliClient
        do {
            created = try NoliClient(config: ClientConfig(
                meshHandle: handle,
                clientName: Self.clientName,
                clientVersion: version,
                device: device
            ))
        } catch {
            throw MeshFailure.client(error)
        }
        let initial = (try? created.machines()).flatMap(Self.machines(from:))
        let status: String? = lock.withLock {
            client = created
            latestMachines = initial
            return latest?.json
        }
        followMachines(created, after: initial?.revision ?? 0)
        if let status { feedServers(fromStatus: status) }
    }

    /// Shuts the facade down (tests only: the app keeps it for the process
    /// lifetime). Parked machine calls end with null, as a stopped client's do.
    func shutdownClient() async {
        let (stopped, parked): (NoliClient?, [MachineWaiter]) = lock.withLock {
            let taken = (client, machineWaiters)
            client = nil
            latestMachines = nil
            machineWaiters = []
            fedServers = nil
            pendingServers = nil
            feedingServers = false
            consumers = []
            return taken
        }
        for waiter in parked { waiter.reply(.success(nil)) }
        await stopped?.shutdown()
    }

    func requireClient() throws -> NoliClient {
        guard let client = lock.withLock({ client }) else { throw MeshFailure.notStarted }
        return client
    }

    // MARK: - Paired servers

    /// Hands status `servers` to the facade when they differ from the set it
    /// was last given. One `setServers` runs at a time, off the caller's
    /// thread; a newer set waiting for it replaces an older one.
    func feedServers(fromStatus json: String) {
        guard let servers = Self.pairedServers(fromStatus: json) else { return }
        let target: NoliClient? = lock.withLock {
            guard let client, servers != fedServers else { return nil }
            fedServers = servers
            pendingServers = servers
            guard !feedingServers else { return nil }
            feedingServers = true
            return client
        }
        if let target { runServerFeed(target) }
    }

    private func runServerFeed(_ target: NoliClient) {
        Task.detached {
            while true {
                let next: [PairedServer]? = self.lock.withLock {
                    // A replaced client stops here; the next one feeds itself.
                    guard self.client === target else { return nil }
                    guard let next = self.pendingServers else {
                        self.feedingServers = false
                        return nil
                    }
                    self.pendingServers = nil
                    return next
                }
                guard let next else { return }
                do {
                    try await target.setServers(servers: next)
                } catch {
                    // Not applied: the next status change feeds it again.
                    self.lock.withLock {
                        if self.client === target, self.fedServers == next { self.fedServers = nil }
                    }
                }
            }
        }
    }

    /// Hands the facade a server list directly. The status feed uses the
    /// same facade call; tests use this to name servers Mesh Core never paired.
    func setServers(_ servers: [PairedServer]) async throws {
        let client = try requireClient()
        do {
            try await client.setServers(servers: servers)
        } catch {
            throw MeshFailure.client(error)
        }
    }

    /// Status `servers` (`instance_id`, `name`) as the facade's paired servers, in instance-id order.
    static func pairedServers(fromStatus json: String) -> [PairedServer]? {
        guard let object = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
              let servers = object["servers"] as? [[String: Any]]
        else { return nil }
        return servers
            .compactMap { server -> PairedServer? in
                guard let id = server["instance_id"] as? String, !id.isEmpty else { return nil }
                return PairedServer(instanceId: id, nameOverride: server["name"] as? String, hostname: nil)
            }
            .sorted { $0.instanceId < $1.instanceId }
    }

    // MARK: - Machines

    func currentMachines() throws -> String {
        let client = try requireClient()
        do {
            return try client.machines()
        } catch {
            throw MeshFailure.client(error)
        }
    }

    /// Calls `reply` with the first machine snapshot newer than revision
    /// `after`, at once or when the facade publishes one; with null once the
    /// facade has stopped; or with `cancelled` when `view` detaches.
    func nextMachines(after: String, view: Int, reply: @escaping (Result<String?, MeshFailure>) -> Void) {
        guard let revision = UInt64(after), String(revision) == after else {
            // Not a canonical decimal: the facade refuses it at once, with its own error.
            guard let client = lock.withLock({ client }) else { return reply(.failure(.notStarted)) }
            return track(view: view, client: client, reply: reply) { try await $0.nextMachines(after: after) }
        }
        let immediate: Result<String?, MeshFailure>? = lock.withLock {
            guard client != nil else { return .failure(.notStarted) }
            if let latestMachines, latestMachines.revision > revision { return .success(latestMachines.json) }
            machineWaiters.append(MachineWaiter(view: view, after: revision, reply: reply))
            return nil
        }
        if let immediate { reply(immediate) }
    }

    /// `nextMachines` for Swift callers (tests).
    func nextMachines(after: String, view: Int) async throws -> String? {
        try await withCheckedThrowingContinuation { continuation in
            nextMachines(after: after, view: view) { continuation.resume(with: $0) }
        }
    }

    /// The one long poll on the facade's machine revisions, for every view.
    private func followMachines(_ target: NoliClient, after start: UInt64) {
        Task.detached {
            var after = start
            while true {
                let json: String?
                do {
                    json = try await target.nextMachines(after: String(after))
                } catch {
                    guard self.lock.withLock({ self.client === target }) else { return }
                    try? await Task.sleep(nanoseconds: 1_000_000_000)
                    continue
                }
                // nil: the facade has shut down. A snapshot without a revision
                // would break the schema; following it could only spin.
                guard let json, let snapshot = Self.machines(from: json) else { return }
                after = snapshot.revision
                let ready: [MachineWaiter] = self.lock.withLock {
                    guard self.client === target else { return [] }
                    self.latestMachines = snapshot
                    let ready = self.machineWaiters.filter { $0.after < snapshot.revision }
                    self.machineWaiters.removeAll { $0.after < snapshot.revision }
                    return ready
                }
                for waiter in ready { waiter.reply(.success(snapshot.json)) }
            }
        }
    }

    static func machines(from json: String) -> Machines? {
        guard let object = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
              let text = object["revision"] as? String,
              let revision = UInt64(text)
        else { return nil }
        return Machines(revision: revision, json: json)
    }

    // MARK: - Calls

    /// Runs `call` on machine `machineId` for `view` and replies with its
    /// result, or with `cancelled` as soon as `view` detaches.
    func call(
        machineId: String,
        call: String,
        view: Int,
        reply: @escaping (Result<String?, MeshFailure>) -> Void
    ) {
        let (current, hook) = lock.withLock { (client, beforeCall) }
        guard let client = current else { return reply(.failure(.notStarted)) }
        track(view: view, client: client, reply: reply) { client in
            await hook?()
            return try await RustFutures.call(client, machineId: machineId, call: call)
        }
    }

    /// `call` for Swift callers (tests).
    func call(machineId: String, call: String, view: Int) async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            self.call(machineId: machineId, call: call, view: view) { result in
                continuation.resume(with: result.map { $0 ?? "" })
            }
        }
    }

    /// Facade calls `view` is waiting for (tests).
    func calls(of view: Int) -> Int {
        lock.withLock {
            viewCalls.values.filter { $0.view == view }.count + machineWaiters.filter { $0.view == view }.count
        }
    }

    /// Runs `body` on the facade as a call owned by `view`: `reply` gets its
    /// result, unless `view` detaches first (see `detachFromClient`).
    func track(
        view: Int,
        client: NoliClient,
        reply: @escaping (Result<String?, MeshFailure>) -> Void,
        body: @escaping @Sendable (NoliClient) async throws -> String?
    ) {
        let id: Int = lock.withLock {
            nextWaiter += 1
            viewCalls[nextWaiter] = ViewCall(view: view, reply: reply, task: nil)
            return nextWaiter
        }
        let task = Task.detached {
            let result: Result<String?, MeshFailure>
            do {
                result = .success(try await body(client))
            } catch let failure as MeshFailure {
                result = .failure(failure)
            } catch {
                result = .failure(.client(error))
            }
            // Gone when its view detached and the call already ended `cancelled`.
            self.lock.withLock { self.viewCalls.removeValue(forKey: id) }?.reply(result)
        }
        let ended: Bool = lock.withLock {
            guard viewCalls[id] != nil else { return true }
            viewCalls[id]?.task = task
            return false
        }
        // Its view went away while the task was being created.
        if ended { task.cancel() }
    }

    // MARK: - Streams

    /// Opens a stream for `view`'s consumer, resuming a durable one after
    /// the committed checkpoint `from`; returns its id.
    func openStream(view: Int, machineId: String, request: String, from: String? = nil) throws -> String {
        let client = try attachedClient(view).get()
        do {
            return try client.open(consumer: Self.consumer(view), machineId: machineId, request: request, from: from)
        } catch {
            throw MeshFailure.client(error)
        }
    }

    func closeStream(view: Int, machineId: String, streamId: String) throws {
        let client = try requireClient()
        do {
            try client.close(consumer: Self.consumer(view), machineId: machineId, streamId: streamId)
        } catch {
            throw MeshFailure.client(error)
        }
    }

    /// Calls `reply` with `view`'s batch after `applied` once there is one,
    /// with null once the facade has stopped, or with `cancelled` when
    /// `view` detaches (which detaches its consumer and so ends the Rust call).
    func nextBatch(applied: String, view: Int, reply: @escaping (Result<String?, MeshFailure>) -> Void) {
        let client: NoliClient
        switch attachedClient(view) {
        case .success(let attached): client = attached
        case .failure(let failure): return reply(.failure(failure))
        }
        let consumer = Self.consumer(view)
        track(view: view, client: client, reply: reply) {
            try await RustFutures.nextBatch($0, consumer: consumer, applied: applied)
        }
    }

    /// `nextBatch` for Swift callers (tests).
    func nextBatch(applied: String, view: Int) async throws -> String? {
        try await withCheckedThrowingContinuation { continuation in
            nextBatch(applied: applied, view: view) { continuation.resume(with: $0) }
        }
    }

    /// The facade with `view`'s consumer attached (on its first stream use).
    private func attachedClient(_ view: Int) -> Result<NoliClient, MeshFailure> {
        lock.withLock {
            guard let client else { return .failure(.notStarted) }
            guard !consumers.contains(view) else { return .success(client) }
            do {
                try client.attach(consumer: Self.consumer(view))
            } catch {
                return .failure(.client(error))
            }
            consumers.insert(view)
            return .success(client)
        }
    }

    /// `view` went away: its facade calls end `cancelled` (their replies
    /// released, their tasks cancelled) and its consumer detaches, closing
    /// its streams and waking its parked batch call in Rust.
    func detachFromClient(_ view: Int) {
        let machineCalls: [MachineWaiter] = lock.withLock {
            let mine = machineWaiters.filter { $0.view == view }
            machineWaiters.removeAll { $0.view == view }
            return mine
        }
        let calls: [ViewCall] = lock.withLock {
            let ids = viewCalls.filter { $0.value.view == view }.map(\.key)
            return ids.compactMap { viewCalls.removeValue(forKey: $0) }
        }
        let attached: NoliClient? = lock.withLock { consumers.remove(view) != nil ? client : nil }
        for waiter in machineCalls { waiter.reply(.failure(.cancelled)) }
        for call in calls {
            call.task?.cancel()
            call.reply(.failure(.cancelled))
        }
        attached?.detach(consumer: Self.consumer(view))
    }
}
