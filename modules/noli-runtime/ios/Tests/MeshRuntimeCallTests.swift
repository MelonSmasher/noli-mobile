@testable import NoliRuntime
import XCTest

/// Holds a facade call the way a UniFFI 0.32.2 Swift future does: the wait
/// ignores task cancellation and ends only when `open` is called.
private final class Gate: @unchecked Sendable {
    private let lock = NSLock()
    private var waiting: UnsafeContinuation<Void, Never>?
    private var isOpen = false
    private var didEnter = false
    private var cancelled = false

    var entered: Bool { lock.withLock { didEnter } }
    /// Whether the waiting task had been cancelled when the gate let it go.
    var sawCancellation: Bool { lock.withLock { cancelled } }

    func wait() async {
        await withUnsafeContinuation { continuation in
            let now: Bool = lock.withLock {
                didEnter = true
                if isOpen { return true }
                waiting = continuation
                return false
            }
            if now { continuation.resume() }
        }
        let isCancelled = Task.isCancelled
        lock.withLock { cancelled = isCancelled }
    }

    func open() {
        let continuation: UnsafeContinuation<Void, Never>? = lock.withLock {
            isOpen = true
            defer { waiting = nil }
            return waiting
        }
        continuation?.resume()
    }
}

/// Every reply a call delivered.
private final class Replies: @unchecked Sendable {
    private let lock = NSLock()
    private var codes: [String] = []

    var received: [String] { lock.withLock { codes } }

    func record(_ result: Result<String?, MeshFailure>) {
        let code: String
        switch result {
        case .success: code = "success"
        case .failure(let failure): code = failure.code
        }
        lock.withLock { codes.append(code) }
    }
}

/// Something only a call's reply holds: it goes away when the reply does.
private final class ReplyOwner {}

extension MeshRuntimeTests {
    /// A call still waiting in the facade when its JavaScript runtime goes
    /// away ends `cancelled` at once, stops counting against the view and
    /// releases its reply; the facade's own wait (which ignores cancellation)
    /// finishes later and its result goes nowhere.
    func testReloadCancelsAPendingCall() async throws {
        _ = try await runtime.start()
        let gate = Gate()
        runtime.lock.withLock { runtime.beforeCall = { await gate.wait() } }
        defer {
            runtime.lock.withLock { runtime.beforeCall = nil }
            gate.open()
        }
        let view = runtime.attach()
        let replies = Replies()
        weak var heldByReply: ReplyOwner?
        do {
            let owner = ReplyOwner()
            heldByReply = owner
            runtime.call(machineId: "nope", call: Self.serverInfo, view: view) { result in
                withExtendedLifetime(owner) { replies.record(result) }
            }
        }
        let deadline = Date().addingTimeInterval(5)
        while !gate.entered, Date() < deadline {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(gate.entered, "the call never reached the facade")
        XCTAssertEqual(runtime.calls(of: view), 1)
        XCTAssertNotNil(heldByReply)

        let detached = Date()
        runtime.detach(view)
        let settle = Date().addingTimeInterval(1)
        while replies.received.isEmpty, Date() < settle {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(replies.received, ["cancelled"])
        XCTAssertLessThan(Date().timeIntervalSince(detached), 1, "the reply waited for the facade")
        XCTAssertEqual(runtime.calls(of: view), 0)
        XCTAssertNil(heldByReply, "the pending call kept its reply (and the view's promise) alive")

        // The facade's wait ends on its own; nothing more reaches the gone view.
        gate.open()
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertTrue(gate.sawCancellation, "the call's task was not cancelled")
        XCTAssertEqual(replies.received, ["cancelled"])
        XCTAssertEqual(runtime.calls(of: view), 0)
    }
}

extension MeshRuntimeTests {
    /// A view-owned facade wait that is really parked in Rust: `next_machines`
    /// after the current revision waits until the machine set changes, which
    /// never happens here (the gate stays shut). Detaching the view must end
    /// the reply at once and also free the Rust future and its poll entry,
    /// not leave them waiting for a reply that may never come.
    func testDetachFreesAParkedRustFuture() async throws {
        _ = try await runtime.start()
        let client = try XCTUnwrap(runtime.lock.withLock { runtime.client })
        // The owner's first server feed changes the machine revision; let it land.
        let fed = Date().addingTimeInterval(10)
        while runtime.lock.withLock({ runtime.fedServers == nil || runtime.feedingServers }), Date() < fed {
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        try await Task.sleep(nanoseconds: 200_000_000)
        let current = try XCTUnwrap(MeshRuntime.machines(from: client.machines())).revision
        let liveBefore = RustFutures.live
        let pollsBefore = RustFutures.pendingPolls
        let view = runtime.attach()
        let replies = Replies()
        runtime.track(view: view, client: client, reply: replies.record) {
            try await RustFutures.nextMachines($0, after: String(current))
        }
        let parked = Date().addingTimeInterval(5)
        while RustFutures.pendingPolls == pollsBefore, Date() < parked {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(RustFutures.live, liveBefore + 1, "the Rust future was not created")
        XCTAssertEqual(RustFutures.pendingPolls, pollsBefore + 1, "the wait never parked in Rust")
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertTrue(replies.received.isEmpty, "the parked wait resolved by itself")

        runtime.detach(view)
        let freed = Date().addingTimeInterval(2)
        while RustFutures.live > liveBefore || RustFutures.pendingPolls > pollsBefore, Date() < freed {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(replies.received, ["cancelled"])
        XCTAssertEqual(RustFutures.live, liveBefore, "the detached view's Rust future is still alive")
        XCTAssertEqual(RustFutures.pendingPolls, pollsBefore, "the detached view's poll is still waiting")
        XCTAssertEqual(runtime.calls(of: view), 0)
        let after = try XCTUnwrap(MeshRuntime.machines(from: client.machines())).revision
        XCTAssertEqual(after, current, "the machine set changed, so the wait may have ended on its own")
    }

    /// The facade calls `RustFutures` makes still work end to end.
    func testRustFuturesCallTheFacade() async throws {
        _ = try await runtime.start()
        let client = try XCTUnwrap(runtime.lock.withLock { runtime.client })
        do {
            _ = try await RustFutures.call(client, machineId: "nope", call: Self.serverInfo)
            XCTFail("an unknown machine answered")
        } catch let error as NoliClientError {
            guard case .Ui(let json) = error else { return XCTFail("\(error)") }
            XCTAssertTrue(json.contains("\"machine.unknown\""), json)
        }
        let consumer = "rust-futures-test"
        try client.attach(consumer: consumer)
        defer { client.detach(consumer: consumer) }
        let batch = Task { try await RustFutures.nextBatch(client, consumer: consumer, applied: "0") }
        try await Task.sleep(nanoseconds: 200_000_000)
        client.detach(consumer: consumer)
        let value = try await batch.value
        XCTAssertNil(value, "a detached consumer's batch wait ends with null")
        XCTAssertEqual(RustFutures.live, 0)
    }
}
