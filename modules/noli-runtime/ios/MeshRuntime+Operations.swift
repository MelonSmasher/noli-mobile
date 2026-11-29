import Foundation

/// Machine retries and journaled mutations: `admit` allocates a
/// mutation's operation without sending anything, `dispatch` sends it, and
/// `operationStatus` asks its server what became of it after a restart,
/// never sending it.
extension MeshRuntime {
    /// The user's retry of machine `machineId`: skips a backoff wait or leaves any `failed`.
    func reconnect(machineId: String) throws {
        let client = try requireClient()
        do {
            try client.reconnect(machineId: machineId)
        } catch {
            throw MeshFailure.client(error)
        }
    }

    /// An automatic wakeup for machine `machineId`; the facade retries it
    /// only if it waits for one.
    func wake(machineId: String) throws {
        let client = try requireClient()
        do {
            try client.wake(machineId: machineId)
        } catch {
            throw MeshFailure.client(error)
        }
    }

    /// Admits a mutation without sending it; returns its `operation` JSON.
    func admit(machineId: String, call: String) throws -> String {
        let client = try requireClient()
        do {
            return try client.admit(machineId: machineId, call: call)
        } catch {
            throw MeshFailure.client(error)
        }
    }

    /// Sends an admitted operation for `view` and replies with its result,
    /// or with `cancelled` as soon as `view` detaches (the command, once
    /// sent, still runs; the app settles it with `operationStatus`).
    func dispatch(
        operation: String,
        call: String,
        view: Int,
        reply: @escaping (Result<String?, MeshFailure>) -> Void
    ) {
        guard let client = lock.withLock({ client }) else { return reply(.failure(.notStarted)) }
        track(view: view, client: client, reply: reply) { client in
            try await RustFutures.dispatch(client, operation: operation, call: call)
        }
    }

    /// Asks an operation's server what became of it; never sends it.
    func operationStatus(
        operation: String,
        view: Int,
        reply: @escaping (Result<String?, MeshFailure>) -> Void
    ) {
        guard let client = lock.withLock({ client }) else { return reply(.failure(.notStarted)) }
        track(view: view, client: client, reply: reply) { client in
            try await RustFutures.operationStatus(client, operation: operation)
        }
    }
}
