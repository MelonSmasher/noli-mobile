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

        // A connection to a refusing listener is closed at once.
        let (status, reply) = try await loopbackGET(port: listener.port)
        XCTAssertNil(status, "a refusing listener answered: \(reply)")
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
    private func loopbackGET(port: UInt16) async throws -> (Int?, String) {
        let url = try XCTUnwrap(URL(string: "http://127.0.0.1:\(port)/"))
        var request = URLRequest(url: url)
        request.timeoutInterval = 5
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            return ((response as? HTTPURLResponse)?.statusCode, utf8(data))
        } catch {
            return (nil, "\(error)")
        }
    }
}

private func utf8(_ data: Data) -> String {
    String(bytes: data, encoding: .utf8) ?? "<not UTF-8>"
}

extension Result {
    var failureCode: String? {
        if case .failure(let error) = self { return (error as? MeshFailure)?.code }
        return nil
    }
}
