import Foundation

/// A failed Mesh call: the C ABI's `NOLI_MESH_E_*` code, or one of the
/// module's own codes, with a static English message. Codes are the strings
/// JavaScript sees (`apps/mobile/modules/noli-mesh/src/errors.ts`).
public struct MeshFailure: Error, Equatable, CustomStringConvertible {
    public let code: String
    public let message: String

    public init(code: String, message: String) {
        self.code = code
        self.message = message
    }

    public var description: String { "\(code): \(message)" }

    public static let notStarted = MeshFailure(code: "not_started", message: "The mesh runtime has not started.")
    public static let tooManyWaiters = MeshFailure(
        code: "too_many_waiters",
        message: "Too many status requests are waiting."
    )
    public static let cancelled = MeshFailure(
        code: "cancelled",
        message: "The app went to the background, or the JavaScript runtime that asked has gone."
    )
    public static let invalidInstance = MeshFailure(
        code: "invalid_argument",
        message: "A paired machine is named by its 64-hex instance id."
    )
    public static let notAllowed = MeshFailure(
        code: "not_allowed",
        message: "Only the Mesh session, update and descriptor requests go over an unforwarded stream."
    )
    public static let timedOut = MeshFailure(
        code: "unavailable",
        message: "The paired machine did not answer in time."
    )
    public static let tooLarge = MeshFailure(
        code: "too_large",
        message: "The paired machine's answer is larger than this app accepts."
    )
    public static let busy = MeshFailure(
        code: "busy",
        message: "Too many requests to this machine are already open."
    )
    public static let background = MeshFailure(
        code: "background",
        message: "Listeners forward only while the app is in the foreground."
    )
    public static let noGuard = MeshFailure(
        code: "no_guard",
        message: "This machine has not granted a session with the forwarded guard since the app came to the foreground."
    )
    public static let forwardedDialUnavailable = MeshFailure(
        code: "unsupported",
        message: "The linked Mesh Core has no forwarded dial."
    )
    public static let denied = MeshFailure(
        code: "denied",
        message: "This machine no longer accepts this device."
    )
    public static let bindFailed = MeshFailure(
        code: "bind_failed",
        message: "A loopback port for the paired machine could not be opened."
    )

    static func protocolError(_ message: String) -> MeshFailure {
        MeshFailure(code: "protocol", message: message)
    }
}

/// A paired machine's instance id: 64 lowercase hex characters (the SHA-256
/// of its application key), as Mesh Core reports it in status `servers`.
public enum MeshInstance {
    public static func isValid(_ instanceId: String) -> Bool {
        let bytes = Array(instanceId.utf8)
        return bytes.count == 64 && bytes.allSatisfy { (0x30...0x39).contains($0) || (0x61...0x66).contains($0) }
    }

    public static func require(_ instanceId: String) throws {
        guard isValid(instanceId) else { throw MeshFailure.invalidInstance }
    }
}
