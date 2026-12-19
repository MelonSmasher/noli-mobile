@testable import NoliMeshRuntime
import UIKit
import XCTest

/// App lifecycle: transitions reach the node, including ones that happen
/// before or while it opens.
extension MeshRuntimeTests {
    func waitForLifecycle(_ expected: String) async throws {
        let deadline = Date().addingTimeInterval(30)
        while runtime.diagnostics().lifecycle != expected, Date() < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertEqual(runtime.diagnostics().lifecycle, expected)
    }

    /// The worker finished the foreground: the node resumed and the transport committed it.
    func waitForResume() async throws {
        let deadline = Date().addingTimeInterval(30)
        func resumed() -> Bool {
            runtime.lock.withLock { runtime.suspendedHandle == 0 } && runtime.transport.isForeground
        }
        while !resumed(), Date() < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertTrue(runtime.lock.withLock { runtime.suspendedHandle == 0 }, "the node was not resumed")
        XCTAssertTrue(runtime.transport.isForeground, "the transport did not commit the foreground")
    }

    /// A start that finds the app already in the background (it went there
    /// before the observers existed) suspends the node; back in the
    /// foreground it resumes.
    func testStartFollowsAnAppAlreadyInTheBackground() async throws {
        _ = try await runtime.start()
        await MainActor.run { runtime.applicationState = { .background } }
        _ = try await runtime.start()
        try await waitForLifecycle("background")
        await MainActor.run {
            runtime.applicationState = { .active }
            runtime.reconcileLifecycle()
        }
        try await waitForLifecycle("foreground")
        try await waitForResume()
    }

    /// The app goes to the background while the node is still opening (the
    /// window in which lifecycle observers used to be missing): the
    /// transition is not lost and the node is suspended once it is open.
    /// Uses its own node, so the shared fixture node is closed first and
    /// reopens on its next start.
    func testBackgroundWhileOpeningSuspendsTheNode() async throws {
        try await runtime.shutdown()
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("noli-mesh-opening-\(UUID().uuidString)", isDirectory: true)
        let service = "\(Fixture.service).opening"
        let opening = MeshRuntime(
            configuration: .init(stateDirectory: directory, keychainService: service, displayName: "opening"),
            protector: nil
        )
        defer { _ = try? KeychainKeyProtector(service: service).prune(keep: "") }
        opening.beforeOpen = {
            DispatchQueue.main.sync {
                MainActor.assumeIsolated { opening.applicationState = { .background } }
                NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
            }
        }
        let info = try await opening.start()
        XCTAssertTrue(info.opened)
        let deadline = Date().addingTimeInterval(30)
        while opening.diagnostics().lifecycle != "background", Date() < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertEqual(opening.diagnostics().lifecycle, "background")
        try await opening.shutdown()
    }

    /// The app goes to the background after start observes it but before the
    /// open is queued: that transition finds no node, so it suspends nothing.
    /// It must not count as this node's suspend: once the node is open, it
    /// is suspended. Own node, as above.
    func testBackgroundBeforeTheOpenIsQueuedSuspendsTheNode() async throws {
        try await runtime.shutdown()
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("noli-mesh-early-\(UUID().uuidString)", isDirectory: true)
        let service = "\(Fixture.service).early"
        let early = MeshRuntime(
            configuration: .init(stateDirectory: directory, keychainService: service, displayName: "early"),
            protector: nil
        )
        defer { _ = try? KeychainKeyProtector(service: service).prune(keep: "") }
        await MainActor.run {
            early.afterObserving = {
                early.applicationState = { .background }
                NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
            }
        }
        let info = try await early.start()
        await MainActor.run { early.afterObserving = nil }
        XCTAssertTrue(info.opened)
        let suspended = { early.lock.withLock { early.handle != 0 && early.suspendedHandle == early.handle } }
        let deadline = Date().addingTimeInterval(30)
        while !suspended(), Date() < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertTrue(suspended(), "the node opened in the background and was never suspended")
        XCTAssertEqual(early.diagnostics().lifecycle, "background")
        try await early.shutdown()
    }

    /// A cold start with the app already in the background
    /// reports the path monitor's first update to the node but announces no
    /// network change to JavaScript. Own node, as above; the real start
    /// order, with no gate set by hand.
    func testAColdStartInTheBackgroundAnnouncesNoNetworkChange() async throws {
        try await runtime.shutdown()
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("noli-mesh-cold-\(UUID().uuidString)", isDirectory: true)
        let service = "\(Fixture.service).cold"
        let cold = MeshRuntime(
            configuration: .init(stateDirectory: directory, keychainService: service, displayName: "cold"),
            protector: nil
        )
        defer { _ = try? KeychainKeyProtector(service: service).prune(keep: "") }
        // `afterObserving` runs once start has looked at the app and before it
        // queues the open, which starts the path monitor: the gate must
        // already be closed there, whatever order the first report and the
        // later lifecycle reconcile then run in.
        var gateBeforeMonitor = ""
        await MainActor.run {
            cold.applicationState = { .background }
            cold.afterObserving = { gateBeforeMonitor = cold.lock.withLock { cold.lifecycle } }
        }
        let heard = NSLock()
        var announced = 0
        let view = cold.attach()
        cold.observeNetwork(view: view) { heard.withLock { announced += 1 } }
        _ = try await cold.start()
        await MainActor.run { cold.afterObserving = nil }
        XCTAssertEqual(gateBeforeMonitor, "background")
        let deadline = Date().addingTimeInterval(10)
        while cold.diagnostics().networkReports == 0, Date() < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertGreaterThanOrEqual(cold.diagnostics().networkReports, 1, "the path monitor's report reached the node")
        // The announcement would run on the worker right after that report.
        cold.worker.sync {}
        XCTAssertEqual(heard.withLock { announced }, 0)
        let reports = cold.diagnostics().networkReports
        NSLog("cold background start: \(reports) report(s), \(heard.withLock { announced }) announced")
        cold.detach(view)
        try await cold.shutdown()
    }

    /// Lifecycle notifications reach the node once started.
    func testLifecycleNotificationsAreObserved() async throws {
        _ = try await runtime.start()
        await MainActor.run {
            runtime.applicationState = { .background }
            NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        }
        try await waitForLifecycle("background")
        await MainActor.run {
            runtime.applicationState = { .active }
            NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        }
        try await waitForLifecycle("foreground")
        try await waitForResume()
    }
}
