import Foundation
@testable import NoliMeshTransport
import XCTest

/// Two machines' instance ids.
let machineA = String(repeating: "a", count: 64)
let machineB = String(repeating: "b", count: 64)

/// A stand-in for Mesh Core's dials: each dial is one AF_UNIX socketpair, as
/// in the real library. The transport gets one end (owned, as Mesh Core
/// hands it over); the test plays the paired machine on the other.
final class FakeDialer: MeshDialer, @unchecked Sendable {
    struct Dial {
        let instanceId: String
        let forwarded: Bool
        /// The machine's end, closed by the test.
        let peer: Int32
        /// The end the transport was handed (and must close exactly once).
        let handed: Int32
    }

    private let lock = NSLock()
    private var recorded: [Dial] = []
    private var gates: [String: DispatchSemaphore] = [:]
    private var failures: [String: MeshFailure] = [:]
    private var forwardedGates: [String: DispatchSemaphore] = [:]
    private var forwardedFailures: [String: MeshFailure] = [:]
    private var nextGates: [String: DispatchSemaphore] = [:]
    private var heldNext: [String: DispatchSemaphore] = [:]
    /// Runs on a thread of its own for each dial, with the machine's end.
    var serve: ((Dial) -> Void)?
    var forwardedDialAvailable = true
    var waitReadyResult: Result<Void, MeshFailure> = .success(())

    var dials: [Dial] { lock.withLock { recorded } }

    /// Dials waiting at a `hold` gate right now: the dial has begun.
    private var waitingCount = 0
    var waiting: Int { lock.withLock { waitingCount } }

    /// Forwarded dials waiting at a `holdForwarded` gate right now.
    private var forwardedWaitingCount = 0
    var forwardedWaiting: Int { lock.withLock { forwardedWaitingCount } }

    /// Makes `instanceId`'s next dials wait until `release(instanceId)`.
    func hold(_ instanceId: String) {
        lock.withLock { gates[instanceId] = DispatchSemaphore(value: 0) }
    }

    func release(_ instanceId: String, count: Int = 1) {
        let gate = lock.withLock { gates[instanceId] }
        for _ in 0..<count { gate?.signal() }
    }

    func fail(_ instanceId: String, with failure: MeshFailure?) {
        lock.withLock { failures[instanceId] = failure }
    }

    /// Makes only `instanceId`'s next unforwarded dial wait, until `releaseHeld(instanceId)`;
    /// the dials after it go through.
    func holdNext(_ instanceId: String) {
        lock.withLock { nextGates[instanceId] = DispatchSemaphore(value: 0) }
    }

    func releaseHeld(_ instanceId: String) {
        lock.withLock { heldNext.removeValue(forKey: instanceId) }?.signal()
    }

    /// Like `hold`, `release` and `fail`, for forwarded dials only.
    func holdForwarded(_ instanceId: String) {
        lock.withLock { forwardedGates[instanceId] = DispatchSemaphore(value: 0) }
    }

    func releaseForwarded(_ instanceId: String) {
        lock.withLock { forwardedGates[instanceId] }?.signal()
    }

    func failForwarded(_ instanceId: String, with failure: MeshFailure?) {
        lock.withLock { forwardedFailures[instanceId] = failure }
    }

    func dial(instanceId: String, forwarded: Bool) throws -> Int32 {
        if forwarded, let gate = lock.withLock({ forwardedGates[instanceId] }) {
            lock.withLock { forwardedWaitingCount += 1 }
            gate.wait()
            lock.withLock { forwardedWaitingCount -= 1 }
        }
        if forwarded, let failure = lock.withLock({ forwardedFailures[instanceId] }) { throw failure }
        let next: DispatchSemaphore? = forwarded ? nil : lock.withLock {
            guard let gate = nextGates.removeValue(forKey: instanceId) else { return nil }
            heldNext[instanceId] = gate
            waitingCount += 1
            return gate
        }
        if let next {
            next.wait()
            lock.withLock { waitingCount -= 1 }
        }
        if let gate = lock.withLock({ gates[instanceId] }) {
            lock.withLock { waitingCount += 1 }
            gate.wait()
            lock.withLock { waitingCount -= 1 }
        }
        if let failure = lock.withLock({ failures[instanceId] }) { throw failure }
        var ends: [Int32] = [0, 0]
        guard socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0 else {
            throw MeshFailure(code: "internal", message: "socketpair failed")
        }
        for end in ends { noSigPipe(end) }
        let dial = Dial(instanceId: instanceId, forwarded: forwarded, peer: ends[1], handed: ends[0])
        lock.withLock { recorded.append(dial) }
        if let serve {
            Thread { serve(dial) }.start()
        }
        return ends[0]
    }

    func waitReady(instanceId: String, timeoutMs: UInt32) throws {
        if let gate = lock.withLock({ gates[instanceId] }) { gate.wait() }
        try waitReadyResult.get()
    }
}

func noSigPipe(_ fd: Int32) {
    var on: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
}

/// This host's IPv4 addresses on interfaces that are up and not loopback.
func nonLoopbackIPv4Addresses() -> [String] {
    var first: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&first) == 0 else { return [] }
    defer { freeifaddrs(first) }
    var found: [String] = []
    var cursor = first
    while let entry = cursor {
        defer { cursor = entry.pointee.ifa_next }
        let flags = Int32(entry.pointee.ifa_flags)
        guard let address = entry.pointee.ifa_addr, address.pointee.sa_family == sa_family_t(AF_INET),
              flags & IFF_UP != 0, flags & IFF_LOOPBACK == 0
        else { continue }
        var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        if getnameinfo(address, socklen_t(address.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
            found.append(String(cString: host))
        }
    }
    return found
}

/// A TCP listener on every IPv4 interface (0.0.0.0), on a port the system picks.
func anyInterfaceListener() throws -> (fd: Int32, port: UInt16) {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { throw POSIXError(.EIO) }
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = 0
    address.sin_addr.s_addr = INADDR_ANY
    var size = socklen_t(MemoryLayout<sockaddr_in>.size)
    let bound = withUnsafeMutablePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { pointer in
            // A backlog for every interface: connections are never accepted, only queued.
            bind(fd, pointer, size) == 0 && listen(fd, SOMAXCONN) == 0 && getsockname(fd, pointer, &size) == 0
        }
    }
    guard bound else {
        let code = errno
        close(fd)
        throw POSIXError(POSIXErrorCode(rawValue: code) ?? .EADDRNOTAVAIL)
    }
    return (fd, UInt16(bigEndian: address.sin_port))
}

/// Whether a TCP connection to `host`:`port` is accepted within a second (one that hangs is not).
func accepts(_ host: String, _ port: UInt16) -> Bool {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { return false }
    defer { close(fd) }
    noSigPipe(fd)
    _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = port.bigEndian
    address.sin_addr.s_addr = inet_addr(host)
    let started = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    if started == 0 { return true }
    guard errno == EINPROGRESS else { return false }
    var waiting = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
    guard poll(&waiting, 1, 1000) == 1 else { return false }
    var failure: Int32 = 0
    var size = socklen_t(MemoryLayout<Int32>.size)
    return getsockopt(fd, SOL_SOCKET, SO_ERROR, &failure, &size) == 0 && failure == 0
}

/// A blocking TCP client on 127.0.0.1 with receive and send timeouts.
func connectLoopback(_ port: UInt16, timeout seconds: Int = 5) throws -> Int32 {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { throw POSIXError(.EIO) }
    noSigPipe(fd)
    var time = timeval(tv_sec: seconds, tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &time, socklen_t(MemoryLayout<timeval>.size))
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &time, socklen_t(MemoryLayout<timeval>.size))
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = port.bigEndian
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    let status = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    guard status == 0 else {
        let code = errno
        close(fd)
        throw POSIXError(POSIXErrorCode(rawValue: code) ?? .EIO)
    }
    return fd
}

func setReceiveTimeout(_ fd: Int32, milliseconds: Int) {
    var time = timeval(tv_sec: milliseconds / 1000, tv_usec: Int32((milliseconds % 1000) * 1000))
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &time, socklen_t(MemoryLayout<timeval>.size))
}

/// Writes every byte (blocking); false if the peer went away.
@discardableResult
func writeAll(_ fd: Int32, _ bytes: [UInt8]) -> Bool {
    var offset = 0
    while offset < bytes.count {
        let count = Posix.write(fd, bytes, from: offset)
        if count > 0 {
            offset += count
        } else if count < 0 && errno == EINTR {
            continue
        } else {
            return false
        }
    }
    return true
}

enum ReadEnd: Equatable {
    /// The peer closed (EOF or reset).
    case closed
    /// Nothing arrived within the receive timeout.
    case timedOut
}

/// Reads until `count` bytes arrived or the stream ended or timed out.
func readBytes(_ fd: Int32, count wanted: Int) -> ([UInt8], ReadEnd?) {
    var out: [UInt8] = []
    while out.count < wanted {
        var buffer = [UInt8](repeating: 0, count: min(64 * 1024, wanted - out.count))
        let count = Posix.read(fd, into: &buffer)
        if count > 0 {
            out += buffer[0..<count]
        } else if count == 0 {
            return (out, .closed)
        } else if errno == EINTR {
            continue
        } else if errno == EAGAIN || errno == EWOULDBLOCK {
            return (out, .timedOut)
        } else {
            return (out, .closed)
        }
    }
    return (out, nil)
}

/// Reads until the stream ends; returns the bytes and how it ended.
func readToEnd(_ fd: Int32) -> ([UInt8], ReadEnd) {
    let (bytes, end) = readBytes(fd, count: Int.max)
    return (bytes, end ?? .closed)
}

/// A result one thread sets and another reads.
final class ResultBox: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Result<MeshExchangeResponse, MeshFailure>?

    func set(_ result: Result<MeshExchangeResponse, MeshFailure>) { lock.withLock { value = result } }
    func get() -> Result<MeshExchangeResponse, MeshFailure>? { lock.withLock { value } }
}

/// Bytes as UTF-8 text, for assertions.
func utf8<C: Collection>(_ bytes: C) -> String where C.Element == UInt8 {
    String(bytes: bytes, encoding: .utf8) ?? "<not UTF-8>"
}

func randomBytes(_ count: Int) -> [UInt8] {
    var generator = SystemRandomNumberGenerator()
    return (0..<count).map { _ in UInt8.random(in: 0...255, using: &generator) }
}

/// Writes `block` in non-blocking mode until the descriptor stays
/// unwritable for `patience`, or `cap` bytes went through. Returns the bytes
/// written and whether it stalled.
func fillUntilStalled(_ fd: Int32, cap: Int = 64 * 1024 * 1024, patience: Int32 = 1000) -> (written: Int, stalled: Bool) {
    let flags = fcntl(fd, F_GETFL)
    _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK)
    defer { _ = fcntl(fd, F_SETFL, flags) }
    let block = [UInt8](repeating: 7, count: 64 * 1024)
    var written = 0
    while written < cap {
        let count = Posix.write(fd, block, from: 0)
        if count > 0 {
            written += count
            continue
        }
        guard count < 0, errno == EAGAIN || errno == EINTR else { return (written, false) }
        var entry = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
        if poll(&entry, 1, patience) == 0 { return (written, true) }
    }
    return (written, false)
}

/// Open descriptors in this process.
func openDescriptorCount() -> Int {
    (0..<getdtablesize()).filter { fcntl($0, F_GETFD) != -1 }.count
}

/// Polls `condition` until it holds or `timeout` passes.
func eventually(_ timeout: TimeInterval = 5, _ condition: () -> Bool) -> Bool {
    let end = Date().addingTimeInterval(timeout)
    while Date() < end {
        if condition() { return true }
        Thread.sleep(forTimeInterval: 0.01)
    }
    return condition()
}

/// Whether `fd` is still open in this process.
func isOpen(_ fd: Int32) -> Bool { fcntl(fd, F_GETFD) != -1 }

/// A grant as Noli answers `POST /api/mesh/session`.
func grantResponse(guarded: Bool, guardValue: String = "true") -> String {
    let body = guarded
        ? "{\"bearerToken\":\"t\",\"protocolVersions\":[2],\"serverVersion\":\"0.2.0\",\"forwardedGuard\":\(guardValue)}"
        : "{\"bearerToken\":\"t\",\"protocolVersions\":[2],\"serverVersion\":\"0.2.0\"}"
    return "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: \(body.utf8.count)\r\n" +
        "connection: close\r\n\r\n\(body)"
}

/// Reads one request on the machine's end: its head and a Content-Length body.
func readRequest(_ fd: Int32) -> String {
    setReceiveTimeout(fd, milliseconds: 5000)
    var head: [UInt8] = []
    var byte: [UInt8] = [0]
    while !head.containsHeadEnd, Posix.read(fd, into: &byte) == 1 { head += byte }
    let text = utf8(head)
    let length = text.components(separatedBy: "\r\n")
        .first { $0.lowercased().hasPrefix("content-length:") }
        .flatMap { Int($0.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)) } ?? 0
    return text + utf8(readBytes(fd, count: length).0)
}

/// Serves one HTTP request on the machine's end: reads the head, answers `response`, closes.
func answer(_ dial: FakeDialer.Dial, with response: String, alreadyRead: Bool) {
    if !alreadyRead { _ = readRequest(dial.peer) }
    writeAll(dial.peer, Array(response.utf8))
    close(dial.peer)
}

/// Serves one HTTP request on the machine's end: reads the head, answers `response`, closes.
func answer(_ dial: FakeDialer.Dial, with response: String) {
    var request: [UInt8] = []
    var buffer = [UInt8](repeating: 0, count: 4096)
    setReceiveTimeout(dial.peer, milliseconds: 5000)
    while !request.containsHeadEnd {
        let count = Posix.read(dial.peer, into: &buffer)
        if count <= 0 { break }
        request += buffer[0..<count]
        // A POST's body follows the head; the tests' bodies are small and arrive with it.
    }
    writeAll(dial.peer, Array(response.utf8))
    close(dial.peer)
}

extension Array where Element == UInt8 {
    var containsHeadEnd: Bool {
        guard count >= 4 else { return false }
        for index in 0...(count - 4) where self[index] == 13 && self[index + 1] == 10 && self[index + 2] == 13 && self[index + 3] == 10 {
            return true
        }
        return false
    }
}

/// Runs a transport exchange and waits for it.
func exchange(
    _ transport: MeshTransport,
    _ instanceId: String,
    _ method: String,
    _ path: String,
    _ body: String? = nil,
    timeout: TimeInterval = 10
) -> Result<MeshExchangeResponse, MeshFailure> {
    let done = DispatchSemaphore(value: 0)
    var outcome: Result<MeshExchangeResponse, MeshFailure> = .failure(MeshFailure(code: "test", message: "timed out"))
    do {
        let request = try MeshExchangeRequest(method: method, path: path, body: body)
        transport.exchange(instanceId, request) { result in
            outcome = result
            done.signal()
        }
    } catch {
        return .failure(error as? MeshFailure ?? MeshFailure(code: "test", message: "\(error)"))
    }
    _ = done.wait(timeout: .now() + timeout)
    return outcome
}

/// A transport whose machine `instanceId` is bound and forwarding (after a guarded grant).
func forwardingTransport(
    _ dialer: FakeDialer,
    machines: [String] = [machineA],
    options: MeshTransport.Options = MeshTransport.Options(),
    events: @escaping (MeshMachineEvent) -> Void = { _ in }
) throws -> MeshTransport {
    let transport = MeshTransport(dialer: dialer, options: options, onEvent: events)
    let previous = dialer.serve
    dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
    for machine in machines {
        _ = try transport.bind(machine)
        let granted = exchange(transport, machine, "POST", MeshExchangeRequest.sessionPath, "{}")
        guard case .success(let response) = granted, response.status == 200 else {
            throw MeshFailure(code: "test", message: "no grant: \(granted)")
        }
        _ = try transport.setForwarding(machine, true)
    }
    dialer.serve = previous
    return transport
}
