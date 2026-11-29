import Foundation
import Network
import UIKit

/// Network-path reports and app lifecycle for `MeshRuntime`.
extension MeshRuntime {
    /// iOS reports `{}`: on each path update the running node re-reads the
    /// interfaces and routing table itself (noli_mesh_set_network).
    func startPathMonitor() {
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let network = path.status == .satisfied ? "available" : "unavailable"
            self.lock.withLock { self.network = network }
            self.worker.async {
                self.reportNetwork()
                self.announceNetwork()
            }
        }
        monitor.start(queue: DispatchQueue(label: "codes.noli.mobile.runtime.path", qos: .utility))
        pathMonitor = monitor
    }

    func reportNetwork() {
        let current = lock.withLock { handle }
        guard current != 0 else { return }
        do {
            try MeshCore.setNetwork(current, json: "{}")
            lock.withLock {
                networkReports += 1
                lastNetworkError = nil
            }
        } catch let failure as MeshFailure {
            lock.withLock { lastNetworkError = "\(failure.code): \(failure.message)" }
        } catch {
            lock.withLock { lastNetworkError = "internal" }
        }
    }

    /// Calls `listener` on the worker after each network-path update has been
    /// reported to the node, until `view` detaches: JavaScript then wakes the
    /// machines waiting for a retry.
    func observeNetwork(view: Int, _ listener: @escaping () -> Void) {
        lock.withLock { networkListeners[view] = listener }
    }

    /// Worker. Tells every view the device network changed. Not in the
    /// background: JavaScript wakes nothing there, and its return to the
    /// foreground wakes waiting machines anyway.
    func announceNetwork() {
        let listeners: [() -> Void] = lock.withLock {
            lifecycle == "foreground" ? Array(networkListeners.values) : []
        }
        for listener in listeners { listener() }
    }

    /// Main thread, before the path monitor starts. The gate `announceNetwork`
    /// reads starts from where the app is: a cold start in the background
    /// must not announce the monitor's first report as a network change.
    /// The node itself is suspended once it is open (`reconcileLifecycle`).
    @MainActor
    func gateNetworkToTheApp() {
        guard applicationState() == .background else { return }
        lock.withLock { if lifecycle == "foreground" { lifecycle = "background" } }
    }

    /// Main thread; once per runtime.
    @MainActor
    func observeLifecycle() {
        guard observers.isEmpty else { return }
        let center = NotificationCenter.default
        observers = [
            center.addObserver(
                forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
            ) { [weak self] _ in self?.enterBackground() },
            center.addObserver(
                forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
            ) { [weak self] _ in self?.enterForeground() }
        ]
    }

    /// Main thread. Brings the node in line with the app's current state, for
    /// transitions that happened before the observers were registered or
    /// before the node opened. A background transition handled while no node
    /// was open set `lifecycle` without suspending anything, so only a suspend
    /// that reached this handle, or one queued behind its open, counts.
    @MainActor
    func reconcileLifecycle() {
        let (current, suspended, open) = lock.withLock { (lifecycle, suspendedHandle, handle) }
        let inBackground = current == "background" || current == "suspending"
        let nodeSuspended = current == "suspending" || (open != 0 && suspended == open)
        switch applicationState() {
        case .background where !nodeSuspended:
            enterBackground()
        case .active, .inactive:
            if inBackground { enterForeground() }
        default:
            break
        }
    }

    /// Main thread. Suspends inside a background task so the stop finishes
    /// within the time iOS allows; the core keeps stopping past the deadline
    /// and resume waits for it.
    func enterBackground() {
        let application = UIApplication.shared
        var task = UIBackgroundTaskIdentifier.invalid
        task = application.beginBackgroundTask(withName: "Noli mesh suspend") {
            application.endBackgroundTask(task)
            task = .invalid
        }
        let remaining = application.backgroundTimeRemaining
        let budget = remaining.isFinite ? max(1, remaining - 2) * 1000 : Double(Self.suspendTimeoutMs)
        let timeout = UInt32(min(Double(Self.suspendTimeoutMs), budget))
        lock.withLock { lifecycle = "suspending" }
        worker.async {
            let current = self.lock.withLock { self.handle }
            if current != 0 {
                // `unavailable` means the stop goes on past the deadline: this node was told either way.
                try? MeshCore.suspend(current, timeoutMs: timeout)
                self.lock.withLock { self.suspendedHandle = current }
            }
            // Unless the app came back meanwhile (its resume is queued next).
            self.lock.withLock { if self.lifecycle == "suspending" { self.lifecycle = "background" } }
            DispatchQueue.main.async {
                if task != .invalid {
                    application.endBackgroundTask(task)
                    task = .invalid
                }
            }
        }
    }

    func enterForeground() {
        lock.withLock { lifecycle = "foreground" }
        worker.async {
            let current = self.lock.withLock { self.handle }
            guard current != 0 else { return }
            try? MeshCore.resume(current)
            self.lock.withLock { self.suspendedHandle = 0 }
        }
    }
}
