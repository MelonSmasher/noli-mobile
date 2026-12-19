@testable import NoliMeshRuntime
import UIKit
import XCTest

/// Listeners, exchanges and the lifecycle sequence on the real NoliMesh
/// library: what the transport does once it is wired to the node and to
/// UIKit's notifications.
extension MeshRuntimeTests {
    private static let unpaired = String(repeating: "d", count: 64)

    func testAListenerOnTheNodeRefusesUntilAGrant() async throws {
        let info = try await runtime.start()
        let listener = try await runtime.bindListener(Self.unpaired)
        XCTAssertEqual(listener.mode, .refusing)
        XCTAssertNotEqual(listener.port, 0)
        let again = try await runtime.bindListener(Self.unpaired)
        XCTAssertEqual(again.port, listener.port, "bound once per process")
        do {
            _ = try runtime.setForwarding(Self.unpaired, true)
            XCTFail("a listener forwarded without a grant")
        } catch let failure as MeshFailure {
            // Without the forwarded dial (mobile_c_abi 1) nothing can forward at all.
            XCTAssertEqual(failure.code, info.forwardedDial ? "no_guard" : "unsupported")
        }
        XCTAssertEqual(info.forwardedDial, MeshCore.abiVersion >= 2)

        // A connection to a refusing listener is accepted, then closed at once with nothing said.
        let probe = try acceptedThenClosed(port: listener.port)
        XCTAssertTrue(probe.accepted, "nothing listens on the port")
        XCTAssertTrue(probe.closed, "the listener kept the connection open")
        XCTAssertEqual(probe.reply, [], "a refusing listener answered")
    }

    func testAnExchangeWithAnUnpairedMachineFailsTyped() async throws {
        _ = try await runtime.start()
        let result: Result<MeshExchangeResponse, MeshFailure> = await withCheckedContinuation { continuation in
            runtime.exchange(Self.unpaired, method: "POST", path: "/api/mesh/session", body: "{}") {
                continuation.resume(returning: $0)
            }
        }
        guard case .failure(let failure) = result else { return XCTFail("an unpaired machine answered") }
        // Mesh off: `state`; on but never paired: `not_paired`.
        XCTAssertTrue(["state", "not_paired", "unavailable"].contains(failure.code), failure.description)

        let refused: Result<MeshExchangeResponse, MeshFailure> = await withCheckedContinuation { continuation in
            runtime.exchange(Self.unpaired, method: "GET", path: "/api/orchestration", body: nil) {
                continuation.resume(returning: $0)
            }
        }
        XCTAssertEqual(refused.failureCode, "not_allowed")
    }

    /// Background: every listener refuses and JavaScript hears it at once.
    /// Foreground: the node resumes, every listener is bound again on its
    /// port, then JavaScript hears it with the listeners.
    func testTheLifecycleSequenceReachesJavaScript() async throws {
        _ = try await runtime.start()
        let port = try await runtime.bindListener(Self.unpaired).port
        let view = runtime.attach()
        defer { runtime.detach(view) }
        let heard = NSLock()
        var events: [MeshRuntime.LifecycleEvent] = []
        runtime.observeLifecycleEvents(view: view) { event in heard.withLock { events.append(event) } }
        await MainActor.run {
            runtime.applicationState = { .background }
            NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        }
        XCTAssertEqual(heard.withLock { events.map(\.phase) }, ["background"], "announced synchronously")
        XCTAssertFalse(runtime.transport.isForeground)
        try await waitForLifecycle("background")
        await MainActor.run {
            runtime.applicationState = { .active }
            NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        }
        let deadline = Date().addingTimeInterval(10)
        while heard.withLock({ events.count }) < 2, Date() < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        let seen = heard.withLock { events }
        XCTAssertEqual(seen.map(\.phase), ["background", "foreground"])
        XCTAssertGreaterThan(seen[1].epoch, seen[0].epoch)
        let rebound = try XCTUnwrap(seen[1].listeners.first { $0.instanceId == Self.unpaired })
        XCTAssertEqual(rebound.port, port, "bound again on the same port")
        XCTAssertEqual(rebound.mode, .refusing)
        XCTAssertTrue(runtime.transport.isForeground)
        XCTAssertEqual(runtime.currentLifecycle().phase, "foreground")
    }

    /// GET / on 127.0.0.1:`port`: the status code, or nil if the connection closed without an answer.
    /// Connects to 127.0.0.1:`port`, sends a request and reads to the end: whether the connection
    /// was accepted at all, whether it then ended (not a read timeout), and what came back.
    private func acceptedThenClosed(port: UInt16) throws -> Probe {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw POSIXError(.EIO) }
        defer { close(fd) }
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
        var time = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &time, socklen_t(MemoryLayout<timeval>.size))
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = port.bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let connected = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0
            }
        }
        guard connected else { return Probe(accepted: false, closed: false, reply: []) }
        let request = Array("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".utf8)
        _ = request.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
        var reply: [UInt8] = []
        var buffer = [UInt8](repeating: 0, count: 1024)
        while true {
            let count = buffer.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
            // 0 is the close; a reset is a close too. A timeout (EAGAIN) is not.
            if count == 0 || (count < 0 && errno == ECONNRESET) { return Probe(accepted: true, closed: true, reply: reply) }
            guard count > 0 else { return Probe(accepted: true, closed: false, reply: reply) }
            reply += buffer[0..<count]
        }
    }
}

private struct Probe {
    let accepted: Bool
    let closed: Bool
    let reply: [UInt8]
}

extension Result {
    var failureCode: String? {
        if case .failure(let error) = self { return (error as? MeshFailure)?.code }
        return nil
    }
}
