import Foundation

/// Lifecycle announcements in epoch order. The background and the
/// foreground are announced from different threads, so one computed before
/// a newer one can reach the gate after it: that one is dropped, and
/// JavaScript never sees the phase go back to an older epoch.
public final class MeshEpochGate: @unchecked Sendable {
    private let lock = NSLock()
    private var last: UInt64 = 0

    public init() {}

    /// Runs `send` if `epoch` is newer than every epoch sent before. The gate
    /// is held while it runs, so sends happen in the order they were admitted.
    @discardableResult
    public func send(_ epoch: UInt64, _ body: () -> Void) -> Bool {
        lock.withLock {
            guard epoch > last else { return false }
            last = epoch
            body()
            return true
        }
    }
}
