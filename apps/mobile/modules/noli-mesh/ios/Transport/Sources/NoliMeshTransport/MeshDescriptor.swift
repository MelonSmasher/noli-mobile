import Foundation

/// Sole owner of one stream descriptor from a Mesh dial (one end of an
/// AF_UNIX socketpair). Mesh Core hands it over owned: it must be closed
/// exactly once. Everything that holds a dialled descriptor holds it through
/// this class, and only `close()` (or `take()`, which passes ownership on)
/// ever releases it.
public final class MeshDescriptor: @unchecked Sendable {
    private let lock = NSLock()
    private var fd: Int32

    public init(_ fd: Int32) {
        self.fd = fd
    }

    deinit {
        // A safety net only: every path closes or takes it explicitly.
        close()
    }

    /// The descriptor while it is open, or -1.
    public var value: Int32 { lock.withLock { fd } }

    public var isOpen: Bool { value >= 0 }

    /// Hands the descriptor to a new owner; this object no longer closes it.
    public func take() -> Int32 {
        lock.withLock {
            let taken = fd
            fd = -1
            return taken
        }
    }

    /// Closes it once; later calls do nothing.
    public func close() {
        let taken = take()
        if taken >= 0 { _ = Darwin.close(taken) }
    }

    /// Sets O_NONBLOCK; returns false if the descriptor is closed or refuses.
    @discardableResult
    public func setNonBlocking() -> Bool {
        let current = value
        guard current >= 0 else { return false }
        Self.noSigPipe(current)
        let flags = fcntl(current, F_GETFL)
        return flags >= 0 && fcntl(current, F_SETFL, flags | O_NONBLOCK) == 0
    }

    /// A write to a stream whose far end closed fails with EPIPE instead of raising SIGPIPE.
    /// Mesh Core sets this on the descriptors it hands over; it is set here too, so the app never
    /// depends on that.
    static func noSigPipe(_ fd: Int32) {
        var on: Int32 = 1
        _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    }
}
