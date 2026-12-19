import Foundation

/// Per-machine threads for the Mesh calls that block on one machine:
/// `noli_mesh_wait_ready`, `exchange()` and dials. Each call gets a thread of
/// its own, counted against its machine, so a slow or unreachable machine
/// never holds up another machine, the serial lifecycle worker or a
/// background suspend. A machine with `limit` calls in flight refuses more
/// until one ends, which bounds what one machine (or another app opening its
/// port in a loop) can take.
public final class MeshLanes: @unchecked Sendable {
    public let limit: Int
    private let lock = NSLock()
    private var running: [String: Int] = [:]

    public init(limit: Int = 16) {
        self.limit = limit
    }

    /// Runs `work` on a new thread for `instanceId`; false (and nothing runs)
    /// when that machine already has `limit` calls in flight.
    @discardableResult
    public func run(_ instanceId: String, _ work: @escaping () -> Void) -> Bool {
        let admitted: Bool = lock.withLock {
            let current = running[instanceId, default: 0]
            guard current < limit else { return false }
            running[instanceId] = current + 1
            return true
        }
        guard admitted else { return false }
        let thread = Thread { [weak self] in
            work()
            self?.finished(instanceId)
        }
        thread.name = "codes.noli.mobile.mesh.lane"
        thread.qualityOfService = .userInitiated
        thread.start()
        return true
    }

    /// Calls in flight for `instanceId`.
    public func inFlight(_ instanceId: String) -> Int {
        lock.withLock { running[instanceId, default: 0] }
    }

    private func finished(_ instanceId: String) {
        lock.withLock {
            let left = running[instanceId, default: 1] - 1
            running[instanceId] = left > 0 ? left : nil
        }
    }
}
