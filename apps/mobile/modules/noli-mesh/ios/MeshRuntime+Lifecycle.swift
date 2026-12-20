import Foundation
import Network
import UIKit

/// Network-path reports and app lifecycle for `MeshRuntime`.
extension MeshRuntime {
    /// iOS reports `{}`: on each path update the running node re-reads the
    /// interfaces and routing table itself (noli_mesh_set_network).
    func startPathMonitor() {
        // A node opened again after one was lost: the earlier monitor goes.
        pathMonitor?.cancel()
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
        monitor.start(queue: DispatchQueue(label: "codes.noli.mobile.mesh.path", qos: .utility))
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
        lock.withLock { if liveViews.contains(view) { networkListeners[view] = listener } }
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

    /// Main thread; once per runtime. Also brings the transport in line
    /// with an app that is already in the background.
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
        if applicationState() == .background && transport.isForeground {
            transport.enterBackground()
        }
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

    /// Main thread, synchronously (`.noli-port/PORT-PLAN.md` §5.2):
    /// 1. every listener refuses and its bridged connections close;
    /// 2. waits, exchanges and dials in flight are abandoned (the epoch moved);
    /// 3. JavaScript hears `background`;
    /// 4. the node is suspended inside a background task, so the stop
    ///    finishes within the time iOS allows; the core keeps stopping past
    ///    the deadline and resume waits for it.
    func enterBackground() {
        let now = transport.enterBackground()
        announceLifecycle(LifecycleEvent(phase: "background", epoch: now.epoch, listeners: now.listeners))
        let application = UIApplication.shared
        var task = UIBackgroundTaskIdentifier.invalid
        task = application.beginBackgroundTask(withName: "Noli mesh suspend") {
            application.endBackgroundTask(task)
            task = .invalid
        }
        // A deadline, not a duration: the worker may reach the suspend only after
        // work queued before it (a resume's rebinds), and must not overrun the task.
        let remaining = application.backgroundTimeRemaining
        let budget = remaining.isFinite ? max(1, remaining - 2) : Double(Self.suspendTimeoutMs) / 1000
        let deadline = Date().addingTimeInterval(min(Double(Self.suspendTimeoutMs) / 1000, budget))
        lock.withLock { lifecycle = "suspending" }
        worker.async {
            let current = self.lock.withLock { self.handle }
            if current != 0 {
                // At least a moment: the core keeps stopping past it either way.
                let timeout = UInt32(max(1, min(Double(Self.suspendTimeoutMs), deadline.timeIntervalSinceNow * 1000)))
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

    /// Main thread. On the worker, in order: the node resumes; every
    /// listener is cancelled and bound again on the same port, whatever
    /// `NWListener` reports (a resumed listener may be dead while it reports
    /// `ready`), or on a new port if its own cannot be bound; then
    /// JavaScript hears `foreground` with the listeners. Each listener keeps
    /// refusing until its machine grants a fresh session.
    ///
    /// The transport's epoch is read here, on the main thread: if the app goes
    /// to the background again before the worker gets to this transition, the
    /// transport refuses to commit it, so a stale foreground never reopens it.
    func enterForeground() {
        lock.withLock { lifecycle = "foreground" }
        let requestedAt = transport.currentEpoch
        worker.async {
            // A background came since (its suspend is queued behind this, and the foreground that
            // follows it resumes), or the transport never left the foreground: nothing to resume.
            guard self.transport.foregroundWouldCommit(requestedAt: requestedAt) else { return }
            let current = self.lock.withLock { self.handle }
            if current != 0 {
                try? MeshCore.resume(current)
                self.lock.withLock { self.suspendedHandle = 0 }
            }
            guard let (epoch, listeners) = self.transport.enterForeground(rebind: true, requestedAt: requestedAt) else {
                return
            }
            self.announceLifecycle(LifecycleEvent(phase: "foreground", epoch: epoch, listeners: listeners))
        }
    }

    func observeLifecycleEvents(view: Int, _ listener: @escaping (LifecycleEvent) -> Void) {
        lock.withLock { if liveViews.contains(view) { lifecycleListeners[view] = listener } }
    }

    /// Where the app is as the transport sees it, for a JavaScript runtime that starts (or reloads) late.
    func currentLifecycle() -> LifecycleEvent {
        let now = transport.snapshot()
        return LifecycleEvent(phase: now.foreground ? "foreground" : "background", epoch: now.epoch, listeners: now.listeners)
    }

    /// In epoch order: an announcement overtaken by a newer one is dropped.
    private func announceLifecycle(_ event: LifecycleEvent) {
        lifecycleGate.send(event.epoch) {
            let listeners = lock.withLock { Array(lifecycleListeners.values) }
            for listener in listeners { listener(event) }
        }
    }
}
