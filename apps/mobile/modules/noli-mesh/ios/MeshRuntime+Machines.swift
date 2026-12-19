import Foundation

/// The node as the transport's dialer: Mesh Core's dials and readiness wait
/// on the runtime's open handle.
final class NodeDialer: MeshDialer, @unchecked Sendable {
    weak var runtime: MeshRuntime?

    func dial(instanceId: String, forwarded: Bool) throws -> Int32 {
        guard let current = try runtime?.requireHandle() else { throw MeshFailure.notStarted }
        return forwarded
            ? try MeshCore.dialForwarded(current, instanceId: instanceId)
            : try MeshCore.dial(current, instanceId: instanceId)
    }

    func waitReady(instanceId: String, timeoutMs: UInt32) throws {
        guard let current = try runtime?.requireHandle() else { throw MeshFailure.notStarted }
        try MeshCore.waitReady(current, instanceId: instanceId, timeoutMs: timeoutMs)
    }

    var forwardedDialAvailable: Bool { MeshCore.forwardedDialAvailable }
}

/// The transport as JavaScript uses it: listeners, their modes, readiness
/// waits and exchanges.
extension MeshRuntime {

    /// Binds a machine's listener (refusing) once per process. Off the main
    /// thread: the bind waits for Network.framework.
    func bindListener(_ instanceId: String) async throws -> MeshListenerInfo {
        // The transport learns where the app is before its first listener exists.
        await MainActor.run { self.observeLifecycle() }
        return try await offMain { try self.transport.bind(instanceId) }
    }

    func setForwarding(_ instanceId: String, _ forwarding: Bool) throws -> MeshListenerInfo {
        try transport.setForwarding(instanceId, forwarding)
    }

    func listeners() -> [MeshListenerInfo] {
        transport.listeners()
    }

    func waitReady(_ instanceId: String, timeoutMs: UInt32, reply: @escaping (Result<Void, MeshFailure>) -> Void) {
        transport.waitReady(instanceId, timeoutMs: timeoutMs, completion: reply)
    }

    func exchange(
        _ instanceId: String,
        method: String,
        path: String,
        body: String?,
        reply: @escaping (Result<MeshExchangeResponse, MeshFailure>) -> Void
    ) {
        let request: MeshExchangeRequest
        do {
            request = try MeshExchangeRequest(method: method, path: path, body: body)
        } catch let failure as MeshFailure {
            return reply(.failure(failure))
        } catch {
            return reply(.failure(MeshFailure(code: "internal", message: "The exchange could not be built.")))
        }
        transport.exchange(instanceId, request, completion: reply)
    }

    func observeMachines(view: Int, _ listener: @escaping (MeshMachineEvent) -> Void) {
        lock.withLock { if liveViews.contains(view) { machineListeners[view] = listener } }
    }

    func announceMachine(_ event: MeshMachineEvent) {
        let listeners = lock.withLock { Array(machineListeners.values) }
        for listener in listeners { listener(event) }
    }

    private func offMain<T>(_ body: @escaping () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(with: Result { try body() })
            }
        }
    }
}
