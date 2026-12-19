import Foundation

/// Node lifecycle beyond on and off (noli_mesh.h): forget a server, log out
/// and reset, acknowledge a state reset, discard unreadable state. Only
/// status crosses to JavaScript; keys and protected state stay here and in
/// the core.
extension MeshRuntime {
    /// Forgets a paired server: its pin goes and its streams close; its grant stays on the server.
    /// Whatever that machine granted this process no longer counts, from before the forget is
    /// queued until after it ran (or failed): its listener refuses until a session asked after it.
    func forget(instanceId: String) async throws {
        let valid = MeshInstance.isValid(instanceId)
        if valid { transport.invalidate(instanceId) }
        // Again once it ran: a grant a session answered while it waited in the queue
        // was for the pairing it removed.
        defer { if valid { transport.invalidate(instanceId) } }
        try await command { try MeshCore.forget($0, instanceId: instanceId) }
    }

    /// Log out and reset: new identity, no pairings or enrolment, best-effort provider logout.
    /// Every listener refuses first: no grant made to the old identity counts afterwards,
    /// also when the reset fails part way (`reset_incomplete` after it committed).
    func reset() async throws {
        transport.invalidate(nil)
        // Again once it ran: a grant answered while it waited in the queue was for the old identity.
        defer { transport.invalidate(nil) }
        try await command(MeshCore.reset)
    }

    func acknowledgeStateReset() async throws { try await command(MeshCore.acknowledgeStateReset) }

    /// The node's status read now (`noli_mesh_status`), not the last published
    /// snapshot: after a command settles, this is what it changed.
    func currentStatus() async throws -> String {
        try await onWorker { try MeshCore.status(try self.requireHandle()) }
    }

    /// Recovery for a start that failed with `state_unreadable`: deletes this
    /// app's platform keys and mesh state so the next start creates a new
    /// identity. Refused (`busy`) while the node is open.
    func discardProtectedState() async throws {
        try await onWorker {
            guard self.lock.withLock({ self.handle }) == 0 else {
                throw MeshFailure(
                    code: "busy",
                    message: "Noli Mesh is open; only state that failed to open can be discarded."
                )
            }
            let bridge = KeyProtectorBridge(
                self.protectorOverride ?? KeychainKeyProtector(service: self.configuration.keychainService)
            )
            try MeshCore.discardProtectedState(
                stateDirectory: self.configuration.stateDirectory.path,
                protector: bridge
            )
        }
    }

    /// Creates the state directory 0700 with file protection until first
    /// unlock and excludes it from backup (core#3: the platform must).
    /// Worker only, before the node opens.
    func prepareStateDirectory() throws {
        var url = configuration.stateDirectory
        do {
            try FileManager.default.createDirectory(
                at: url,
                withIntermediateDirectories: true,
                attributes: [
                    .posixPermissions: 0o700,
                    .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication
                ]
            )
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try url.setResourceValues(values)
        } catch {
            throw MeshFailure(code: "storage", message: "The mesh state directory could not be prepared.")
        }
    }
}
