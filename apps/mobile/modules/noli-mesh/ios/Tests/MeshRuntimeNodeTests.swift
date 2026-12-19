@testable import NoliMeshRuntime
import XCTest

/// Node lifecycle beyond on and off (forget, reset, state-reset
/// acknowledgement, discard) on the real NoliMesh library.
extension MeshRuntimeTests {
    private func instanceId(_ snapshot: MeshRuntime.Snapshot) throws -> String {
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(snapshot.json.utf8)) as? [String: Any])
        return try XCTUnwrap(object["instance_id"] as? String)
    }

    private func expectFailure(_ code: String, _ what: String, _ body: () async throws -> Void) async {
        do {
            try await body()
            XCTFail("\(what) succeeded")
        } catch let failure as MeshFailure {
            XCTAssertEqual(failure.code, code, failure.message)
        } catch {
            XCTFail("\(what) failed with \(error)")
        }
    }

    func testForgettingAnUnpairedServerIsNotPaired() async throws {
        _ = try await runtime.start()
        await expectFailure("not_paired", "forgetting a server never paired") {
            try await self.runtime.forget(instanceId: String(repeating: "b", count: 64))
        }
        // C would read this only up to the NUL, a valid id: it never gets that far.
        await expectFailure("invalid_argument", "an id with a NUL in it") {
            try await self.runtime.forget(instanceId: String(repeating: "b", count: 64) + "\0x")
        }
        // Nor do pairing ids with a NUL in them.
        await expectFailure("invalid_argument", "a pairing peer with a NUL in it") {
            _ = try await self.runtime.pairStart(peerId: "peer\0x")
        }
        await expectFailure("invalid_argument", "a pairing request with a NUL in it") {
            try await self.runtime.pairConfirm(requestId: "request\0x")
        }
        await expectFailure("invalid_argument", "a pairing request with a NUL in it") {
            try await self.runtime.pairCancel(requestId: "request\0x")
        }
    }

    func testDiscardIsRefusedWhileANodeHasTheState() async throws {
        _ = try await runtime.start()
        await expectFailure("busy", "discarding the open node's state") {
            try await self.runtime.discardProtectedState()
        }
        // Another owner on the same directory: the core's lock refuses it too.
        let other = MeshRuntime(
            configuration: .init(
                stateDirectory: Fixture.stateDirectory,
                keychainService: Fixture.service,
                displayName: "x"
            ),
            protector: nil
        )
        await expectFailure("busy", "discarding state another node holds open") {
            try await other.discardProtectedState()
        }
    }

    func testResetReplacesTheIdentity() async throws {
        let view = runtime.attach()
        defer { runtime.detach(view) }
        _ = try await runtime.start()
        let before = try await runtime.nextStatus(after: 0, view: view)
        let old = try instanceId(before)
        // Nothing to acknowledge on a node that was never reset.
        try await runtime.acknowledgeStateReset()
        try await runtime.reset()
        // Read now, the status already carries the new identity: callers decide from it.
        let current = try await runtime.currentStatus()
        let now = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(current.utf8)) as? [String: Any])
        XCTAssertNotEqual(now["instance_id"] as? String, old)
        var snapshot = before
        while try instanceId(snapshot) == old {
            snapshot = try await within(60, "a new identity after reset", view: view) {
                try await self.runtime.nextStatus(after: snapshot.seq, view: view)
            }
        }
        let status = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(snapshot.json.utf8)) as? [String: Any])
        XCTAssertEqual((status["servers"] as? [Any])?.count, 0)
        XCTAssertEqual((status["pairings"] as? [Any])?.count, 0)
        XCTAssertNil(status["state_reset"] as? String, "an explicit reset is not a state reset to acknowledge")
    }
}
