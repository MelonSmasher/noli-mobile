@testable import NoliRuntime
import XCTest

/// The Rust client facade, on the real NoliClientMobile and NoliMesh libraries.
extension MeshRuntimeTests {
    static let serverInfo = #"{"command":{"command":"server.info"},"expected":null}"#

    /// `body`'s result, or `Timeout` after `seconds`; detaching `view` ends whatever it parked.
    func within<T: Sendable>(
        _ seconds: Double,
        _ what: String,
        view: Int,
        _ body: @escaping () async throws -> T
    ) async throws -> T {
        try await withThrowingTaskGroup(of: T.self) { group in
            group.addTask { try await body() }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                self.runtime.detach(view)
                throw Timeout(what: what)
            }
            let first = try await group.next()!
            group.cancelAll()
            return first
        }
    }

    private func object(_ json: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    }

    private func expectCancelled<T>(_ call: Task<T, Error>, _ name: String) async {
        do {
            _ = try await call.value
            XCTFail("\(name) outlived its JavaScript runtime")
        } catch let failure as MeshFailure {
            XCTAssertEqual(failure.code, "cancelled")
        } catch {
            XCTFail("\(name) failed with \(error)")
        }
    }

    // MARK: - One facade, with the node

    func testFacadeStartsWithTheNode() async throws {
        let view = runtime.attach()
        defer { runtime.detach(view) }
        _ = try await runtime.start()
        XCTAssertTrue(runtime.diagnostics().client)

        // Facade failures carry its UiError JSON.
        do {
            _ = try await runtime.call(machineId: "nope", call: Self.serverInfo, view: view)
            XCTFail("a call to an unknown machine succeeded")
        } catch let failure as MeshFailure {
            XCTAssertEqual(failure.code, "client_error")
            XCTAssertEqual(try object(failure.message)["code"] as? String, "machine.unknown")
        }
        XCTAssertEqual(runtime.calls(of: view), 0)

        // A later start (a reload) keeps the one facade; a second is refused in this process.
        let info = try await runtime.start()
        XCTAssertFalse(info.opened)
        XCTAssertTrue(runtime.diagnostics().client)
        let handle = runtime.lock.withLock { runtime.handle }
        XCTAssertThrowsError(try NoliClient(config: ClientConfig(
            meshHandle: handle,
            clientName: "Noli",
            clientVersion: "tests",
            device: "second"
        ))) { error in
            let failure = MeshFailure.client(error)
            XCTAssertEqual(failure.code, "client_error")
            XCTAssertEqual(try? object(failure.message)["code"] as? String, "client.already_running")
        }
    }

    func testFacadeCallsBeforeStartAreTyped() async throws {
        let fresh = MeshRuntime(
            configuration: .init(
                stateDirectory: Fixture.stateDirectory,
                keychainService: Fixture.service,
                displayName: "x"
            ),
            protector: nil
        )
        XCTAssertFalse(fresh.diagnostics().client)
        XCTAssertThrowsError(try fresh.currentMachines()) { XCTAssertEqual($0 as? MeshFailure, .notStarted) }
        do {
            _ = try await fresh.call(machineId: "nope", call: Self.serverInfo, view: 1)
            XCTFail("call before start succeeded")
        } catch let failure as MeshFailure {
            XCTAssertEqual(failure, .notStarted)
        }
        do {
            _ = try await fresh.nextMachines(after: "0", view: 1)
            XCTFail("nextMachines before start succeeded")
        } catch let failure as MeshFailure {
            XCTAssertEqual(failure, .notStarted)
        }
        do {
            _ = try await fresh.nextBatch(applied: "0", view: 1)
            XCTFail("nextBatch before start succeeded")
        } catch let failure as MeshFailure {
            XCTAssertEqual(failure, .notStarted)
        }
    }

    // MARK: - Dialling

    /// A server Mesh Core never paired, named to the facade the way paired
    /// servers are: the dial is refused and the machine never connects.
    func testFacadeRefusesAnUnpairedServer() async throws {
        let view = runtime.attach()
        defer { runtime.detach(view) }
        _ = try await runtime.start()
        // The owner first hands the facade the node's own (empty) server
        // list; feeding before that lands would have it replace ours.
        let fed = Date().addingTimeInterval(10)
        while runtime.lock.withLock({ runtime.fedServers == nil || runtime.feedingServers }), Date() < fed {
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(runtime.lock.withLock { runtime.fedServers }, [], "the owner never fed the node's servers")
        let instance = (0..<32).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
        try await runtime.setServers([PairedServer(instanceId: instance, nameOverride: "unpaired", hostname: nil)])

        var after = "0"
        var refused: [String: Any]?
        var lastSeen: [String: Any]?
        let deadline = Date().addingTimeInterval(30)
        while refused == nil, Date() < deadline {
            let remaining = deadline.timeIntervalSinceNow
            guard remaining > 0 else { break }
            let current = after
            let next: String?
            do {
                next = try await within(remaining, "the unpaired machine's state", view: view) {
                    try await self.runtime.nextMachines(after: current, view: view)
                }
            } catch is Timeout {
                break
            }
            let snapshot = try object(try XCTUnwrap(next, "the facade stopped"))
            after = try XCTUnwrap(snapshot["revision"] as? String)
            let machines = try XCTUnwrap(snapshot["machines"] as? [[String: Any]])
            let machine = machines.first { ($0["machine"] as? [String: Any])?["id"] as? String == instance }
            // A snapshot from before setServers returned doesn't list it yet.
            guard let state = machine?["state"] as? [String: Any] else { continue }
            lastSeen = state
            let name = state["state"] as? String
            XCTAssertNotEqual(name, "connected", "an unpaired server connected")
            if name == "reconnecting" || name == "failed", let code = state["code"] as? String, !code.isEmpty {
                refused = state
            }
        }
        let state = try XCTUnwrap(refused, "no typed refusal within 30 s; last state: \(String(describing: lastSeen))")
        print("unpaired server refused: state=\(state["state"] ?? "") code=\(state["code"] ?? "")")
        try await runtime.setServers([])
    }

    // MARK: - Reload

    /// A destroyed view's parked facade calls end and its consumer detaches;
    /// the reloaded runtime's view works.
    func testReloadCancelsFacadeCallsAndDetachesItsConsumer() async throws {
        _ = try await runtime.start()
        let consumers = runtime.diagnostics().consumers

        let first = runtime.attach()
        let revision = try XCTUnwrap(MeshRuntime.machines(from: try runtime.currentMachines())).revision
        let machines = Task { try await self.runtime.nextMachines(after: String(revision + 1_000_000), view: first) }
        let batch = Task { try await self.runtime.nextBatch(applied: "0", view: first) }
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(runtime.diagnostics().consumers, consumers + 1)
        runtime.detach(first)
        await expectCancelled(machines, "nextMachines")
        await expectCancelled(batch, "nextBatch")
        XCTAssertEqual(runtime.diagnostics().consumers, consumers)

        let second = runtime.attach()
        XCTAssertNotNil(try object(try runtime.currentMachines())["revision"] as? String)
        let snapshot = try await within(30, "a machine snapshot", view: second) {
            try await self.runtime.nextMachines(after: "0", view: second)
        }
        XCTAssertNotNil(try object(try XCTUnwrap(snapshot))["machines"] as? [Any])
        let parked = Task { try await self.runtime.nextBatch(applied: "0", view: second) }
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(runtime.diagnostics().consumers, consumers + 1)
        runtime.detach(second)
        await expectCancelled(parked, "nextBatch")
        XCTAssertEqual(runtime.diagnostics().consumers, consumers)
    }
}
