import Foundation
import NoliMesh

extension MeshFailure {
    static func abiMismatch(_ linked: UInt32) -> MeshFailure {
        MeshFailure(
            code: "abi_mismatch",
            message: "Mesh Core mobile_c_abi \(linked) is linked; this app was built against \(MeshCore.abiVersion)."
        )
    }

    private static let codeNames: [Int32: String] = [
        NOLI_MESH_E_INVALID_ARGUMENT: "invalid_argument",
        NOLI_MESH_E_HANDLE: "handle",
        NOLI_MESH_E_BUSY: "busy",
        NOLI_MESH_E_STATE: "state",
        NOLI_MESH_E_NOT_PAIRED: "not_paired",
        NOLI_MESH_E_UNAVAILABLE: "unavailable",
        NOLI_MESH_E_UNSUPPORTED: "unsupported",
        NOLI_MESH_E_STORAGE: "storage",
        NOLI_MESH_E_INTERNAL: "internal",
        NOLI_MESH_E_KEY_LOCKED: "key_locked",
        NOLI_MESH_E_KEY_UNAVAILABLE: "key_unavailable",
        NOLI_MESH_E_STATE_UNREADABLE: "state_unreadable",
        NOLI_MESH_E_RESET_INCOMPLETE: "reset_incomplete",
        NOLI_MESH_E_DENIED: "denied"
    ]

    /// The code string for a negative `NOLI_MESH_E_*` value; unknown codes are `internal`.
    static func codeName(_ status: Int32) -> String {
        codeNames[status] ?? "internal"
    }
}

/// Thin, blocking wrappers over `noli_mesh.h`. Every call except
/// `linkedAbiVersion` may block on disk, the node or the network: callers run
/// them on the runtime's worker, its status thread or a machine's lane
/// thread, never the main or JavaScript thread.
enum MeshCore {
    /// The `mobile_c_abi` of the `noli_mesh.h` this module was compiled
    /// against. The linked library must report the same (noli_mesh.h: "Hosts
    /// must refuse to run when it differs from the header they were built
    /// against"); `mesh-core.lock.json` and its verifier pin it.
    static let abiVersion = UInt32(NOLI_MESH_ABI_VERSION)
    private static let errorCapacity = 256

    static var linkedAbiVersion: UInt32 { noli_mesh_abi_version() }

    /// Whether this build links `noli_mesh_dial_forwarded` (mobile_c_abi 2).
    /// `NoliMeshRuntime.podspec` reads the vendored header and sets the flag;
    /// without it no listener can forward.
    static var forwardedDialAvailable: Bool {
        #if NOLI_MESH_FORWARDED_DIAL
        return true
        #else
        return false
        #endif
    }

    /// Runs `body` with a message buffer and turns a negative status into a `MeshFailure`.
    @discardableResult
    static func call(_ body: (UnsafeMutablePointer<CChar>, Int) -> Int32) throws -> Int32 {
        var buffer = [CChar](repeating: 0, count: errorCapacity)
        let status = buffer.withUnsafeMutableBufferPointer { raw in
            raw.baseAddress.map { body($0, raw.count) } ?? NOLI_MESH_E_INTERNAL
        }
        guard status >= 0 else {
            // The library NUL-terminates its message within the buffer.
            let bytes = buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }
            let message = String(bytes: bytes, encoding: .utf8) ?? "Mesh Core failed."
            throw MeshFailure(code: MeshFailure.codeName(status), message: message)
        }
        return status
    }

    static func open(stateDirectory: String, name: String, protector: KeyProtectorBridge) throws -> UInt64 {
        var handle: noli_mesh_handle = 0
        _ = try withUnsafePointer(to: protector.table) { table in
            try call { noli_mesh_open(stateDirectory, name, table, &handle, $0, $1) }
        }
        return handle
    }

    static func close(_ handle: UInt64) throws {
        try call { noli_mesh_close(handle, $0, $1) }
    }

    static func enable(_ handle: UInt64) throws {
        try call { noli_mesh_enable(handle, $0, $1) }
    }

    static func login(_ handle: UInt64) throws {
        try call { noli_mesh_login(handle, $0, $1) }
    }

    static func disconnect(_ handle: UInt64) throws {
        try call { noli_mesh_disconnect(handle, $0, $1) }
    }

    static func setNetwork(_ handle: UInt64, json: String) throws {
        try call { noli_mesh_set_network(handle, json, $0, $1) }
    }

    static func suspend(_ handle: UInt64, timeoutMs: UInt32) throws {
        try call { noli_mesh_suspend(handle, timeoutMs, $0, $1) }
    }

    static func resume(_ handle: UInt64) throws {
        try call { noli_mesh_resume(handle, $0, $1) }
    }

    static func status(_ handle: UInt64) throws -> String {
        var json: UnsafeMutablePointer<CChar>?
        try call { noli_mesh_status(handle, &json, $0, $1) }
        return take(json)
    }

    /// Blocks until the status differs from snapshot `after` (forever, or until the handle closes).
    static func statusWait(_ handle: UInt64, after: UInt64) throws -> (seq: UInt64, json: String) {
        var seq: UInt64 = 0
        var json: UnsafeMutablePointer<CChar>?
        try call { noli_mesh_status_wait(handle, after, NOLI_MESH_WAIT_FOREVER, &seq, &json, $0, $1) }
        return (seq, take(json))
    }

    /// Probes tailnet peers once (bounded to 8 s); results appear in status `peers`.
    static func discover(_ handle: UInt64) throws {
        try call { noli_mesh_discover(handle, $0, $1) }
    }

    /// Starts outgoing pairing with a discovered peer; returns the pairing JSON.
    static func pairStart(_ handle: UInt64, peerId: String) throws -> String {
        try requireCString(peerId)
        var json: UnsafeMutablePointer<CChar>?
        try call { noli_mesh_pair_start(handle, peerId, &json, $0, $1) }
        return take(json)
    }

    static func pairConfirm(_ handle: UInt64, requestId: String) throws {
        try requireCString(requestId)
        try call { noli_mesh_pair_confirm(handle, requestId, $0, $1) }
    }

    static func pairCancel(_ handle: UInt64, requestId: String) throws {
        try requireCString(requestId)
        try call { noli_mesh_pair_cancel(handle, requestId, $0, $1) }
    }

    /// C reads a string only up to its first NUL: one with a NUL inside would reach Mesh Core as
    /// something else, so it is refused, as Android's JNI shim refuses it.
    private static func requireCString(_ text: String) throws {
        guard !text.utf8.contains(0) else {
            throw MeshFailure(code: "invalid_argument", message: "The argument has a NUL in it.")
        }
    }

    /// Removes the pin of a paired server and closes every stream to it. Its grant stays on the server.
    static func forget(_ handle: UInt64, instanceId: String) throws {
        try call { noli_mesh_forget(handle, instanceId, $0, $1) }
    }

    /// Log out and reset: a new identity, no pairings, no enrolment (`noli_mesh_reset`).
    static func reset(_ handle: UInt64) throws {
        try call { noli_mesh_reset(handle, $0, $1) }
    }

    /// Clears status `state_reset` once the user was told this phone has a new identity.
    static func acknowledgeStateReset(_ handle: UInt64) throws {
        try call { noli_mesh_acknowledge_state_reset(handle, $0, $1) }
    }

    /// Deletes every platform key of `protector` and the state in `stateDirectory`
    /// (recovery for `state_unreadable`); `busy` while a node has the directory open.
    static func discardProtectedState(stateDirectory: String, protector: KeyProtectorBridge) throws {
        _ = try withUnsafePointer(to: protector.table) { table in
            try call { noli_mesh_discard_protected_state(stateDirectory, table, $0, $1) }
        }
    }

    /// Waits (bounded by `timeoutMs`, at most 60 s, plus up to 2 s) until the
    /// paired machine is in the network map and online per control.
    static func waitReady(_ handle: UInt64, instanceId: String, timeoutMs: UInt32) throws {
        try call { noli_mesh_wait_ready(handle, instanceId, min(timeoutMs, 60000), $0, $1) }
    }

    /// An unforwarded stream: it carries this phone's identity, so only
    /// `exchange()` uses it (`MeshExchangeRequest.allowed`).
    static func dial(_ handle: UInt64, instanceId: String) throws -> Int32 {
        var fd: Int32 = -1
        do {
            try call { noli_mesh_dial(handle, instanceId, &fd, $0, $1) }
        } catch {
            // The ABI writes -1 on error; never leak a descriptor if it did not.
            if fd >= 0 { Darwin.close(fd) }
            throw error
        }
        return try requireDescriptor(fd)
    }

    /// A forwarded stream: the machine grants nothing on this phone's
    /// identity alone over it. The only dial a loopback listener uses.
    /// A dial that succeeded hands over a descriptor; one without is the library's fault.
    private static func requireDescriptor(_ fd: Int32) throws -> Int32 {
        guard fd >= 0 else {
            throw MeshFailure(code: "internal", message: "The dial succeeded without a descriptor.")
        }
        return fd
    }

    static func dialForwarded(_ handle: UInt64, instanceId: String) throws -> Int32 {
        #if NOLI_MESH_FORWARDED_DIAL
        var fd: Int32 = -1
        do {
            try call { noli_mesh_dial_forwarded(handle, instanceId, &fd, $0, $1) }
        } catch {
            if fd >= 0 { Darwin.close(fd) }
            throw error
        }
        return try requireDescriptor(fd)
        #else
        throw MeshFailure.forwardedDialUnavailable
        #endif
    }

    /// Copies and releases a library-allocated string.
    private static func take(_ pointer: UnsafeMutablePointer<CChar>?) -> String {
        guard let pointer else { return "" }
        defer { noli_mesh_string_free(pointer) }
        return String(cString: pointer)
    }
}
