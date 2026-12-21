import Foundation

/// One request the app makes and reads itself over an unforwarded dial.
///
/// An unforwarded stream carries this phone's Mesh identity: the paired
/// server may answer on it from that identity alone (noli_mesh.h). So only
/// the requests the route follower needs before a listener may forward are
/// allowed, and the check lives here, in native code:
///
/// - `POST /api/mesh/session`: the session grant;
/// - `GET` and `POST /api/mesh/update`: the server's update status and request;
/// - `GET /.well-known/noli/environment`: the server's descriptor.
public struct MeshExchangeRequest: Equatable, Sendable {
    public let method: String
    public let path: String
    public let body: String?

    public static let sessionPath = "/api/mesh/session"
    public static let updatePath = "/api/mesh/update"
    public static let descriptorPath = "/.well-known/noli/environment"

    /// Method and path pairs an exchange may use, exactly.
    public static let allowed: Set<String> = [
        "POST \(sessionPath)",
        "GET \(updatePath)",
        "POST \(updatePath)",
        "GET \(descriptorPath)"
    ]

    /// Larger bodies are refused before anything is dialled.
    public static let maxBodyBytes = 16 * 1024

    public init(method: String, path: String, body: String?) throws {
        guard Self.allowed.contains("\(method) \(path)") else { throw MeshFailure.notAllowed }
        if let body {
            guard method == "POST" else {
                throw MeshFailure(code: "invalid_argument", message: "Only a POST exchange carries a body.")
            }
            guard body.utf8.count <= Self.maxBodyBytes else {
                throw MeshFailure(code: "invalid_argument", message: "The exchange body is too large.")
            }
        }
        self.method = method
        self.path = path
        self.body = body
    }

    public var isSession: Bool { method == "POST" && path == Self.sessionPath }

    /// The request bytes: HTTP/1.1 with `Connection: close`. The stream is
    /// never half-closed after it, because a Mesh stream carries no
    /// half-close: a shutdown would end the whole stream.
    public var encoded: [UInt8] {
        let payload = Array((body ?? "").utf8)
        var head = "\(method) \(path) HTTP/1.1\r\n"
        head += "Host: mesh.invalid\r\n"
        head += "Accept: application/json\r\n"
        head += "Content-Length: \(payload.count)\r\n"
        if body != nil { head += "Content-Type: application/json\r\n" }
        head += "Connection: close\r\n\r\n"
        return Array(head.utf8) + payload
    }
}

public struct MeshExchangeResponse: Equatable, Sendable {
    public let status: Int
    public let body: String

    public init(status: Int, body: String) {
        self.status = status
        self.body = body
    }
}

public struct MeshExchangeLimits: Sendable {
    /// The whole answer: status line, headers and body.
    public var responseBytes: Int
    /// From the first byte written until the answer is complete.
    public var timeoutMs: Int

    public init(responseBytes: Int = 256 * 1024, timeoutMs: Int = 15000) {
        self.responseBytes = responseBytes
        self.timeoutMs = timeoutMs
    }
}

/// HTTP/1.1 over a dialled descriptor: write the request, read one answer.
public enum MeshExchange {
    static let chunk = 32 * 1024
    static let pollSliceMs: Int32 = 100

    /// Sends `request` and reads the answer within `limits`. Polls in short
    /// slices so `isCancelled` (the app went to the background) ends it
    /// promptly. The caller still owns and closes `descriptor`.
    public static func perform(
        descriptor: MeshDescriptor,
        request: MeshExchangeRequest,
        limits: MeshExchangeLimits = MeshExchangeLimits(),
        isCancelled: () -> Bool = { false }
    ) throws -> MeshExchangeResponse {
        guard descriptor.setNonBlocking() else { throw MeshFailure.protocolError("The Mesh stream is closed.") }
        let deadline = DispatchTime.now().uptimeNanoseconds + UInt64(max(0, limits.timeoutMs)) * 1_000_000
        return try withoutActuallyEscaping(isCancelled) { check in
            let io = BoundedIO(fd: descriptor.value, deadline: deadline, isCancelled: check)
            try io.writeAll(request.encoded)
            var parser = HTTPResponseParser(limit: limits.responseBytes)
            var buffer = [UInt8](repeating: 0, count: chunk)
            while true {
                let count = try io.read(into: &buffer)
                if count == 0 { return try parser.finish() }
                if let response = try parser.feed(buffer[0..<count]) { return response }
            }
        }
    }
}

/// Non-blocking reads and writes on one descriptor, bounded by a deadline
/// and a cancellation check between short polls.
private struct BoundedIO {
    let fd: Int32
    let deadline: UInt64
    let isCancelled: () -> Bool

    /// Before every step, not only when one would block: a machine that keeps
    /// the stream readable cannot outrun the deadline.
    func check() throws {
        if isCancelled() { throw MeshFailure.cancelled }
        guard DispatchTime.now().uptimeNanoseconds < deadline else { throw MeshFailure.timedOut }
    }

    /// Waits until `events` are ready, the deadline passes or the call is cancelled.
    func wait(_ events: Int16) throws {
        while true {
            try check()
            let now = DispatchTime.now().uptimeNanoseconds
            let remaining = deadline > now ? (deadline - now) / 1_000_000 + 1 : 1
            let left = Int32(min(UInt64(MeshExchange.pollSliceMs), remaining))
            var entry = pollfd(fd: fd, events: events, revents: 0)
            let ready = poll(&entry, 1, left)
            if ready > 0 { return }
            if ready < 0 && errno != EINTR && errno != EAGAIN {
                throw MeshFailure.protocolError("The Mesh stream failed.")
            }
        }
    }

    func writeAll(_ bytes: [UInt8]) throws {
        var written = 0
        while written < bytes.count {
            try check()
            let count = Posix.write(fd, bytes, from: written)
            if count > 0 {
                written += count
            } else if count < 0 && (errno == EAGAIN || errno == EINTR) {
                try wait(Int16(POLLOUT))
            } else {
                throw MeshFailure.protocolError("The paired machine closed the Mesh stream.")
            }
        }
    }

    /// Bytes read into `buffer`, or 0 at the end of the stream.
    func read(into buffer: inout [UInt8]) throws -> Int {
        while true {
            try check()
            let count = Posix.read(fd, into: &buffer)
            if count >= 0 { return count }
            guard errno == EAGAIN || errno == EINTR else {
                throw MeshFailure.protocolError("The paired machine closed the Mesh stream.")
            }
            try wait(Int16(POLLIN))
        }
    }
}

/// `read(2)` and `write(2)` on byte arrays, without unwrapping buffer pointers.
enum Posix {
    /// `write(2)` of `bytes[from...]`; -1 with `errno` set on failure.
    static func write(_ fd: Int32, _ bytes: [UInt8], from offset: Int) -> Int {
        bytes.withUnsafeBytes { raw in
            guard let base = raw.baseAddress, offset < raw.count else { return 0 }
            return Darwin.write(fd, base.advanced(by: offset), raw.count - offset)
        }
    }

    /// `read(2)` into the whole of `buffer`; -1 with `errno` set on failure.
    static func read(_ fd: Int32, into buffer: inout [UInt8]) -> Int {
        buffer.withUnsafeMutableBytes { raw in
            guard let base = raw.baseAddress else { return -1 }
            return Darwin.read(fd, base, raw.count)
        }
    }
}

/// An incremental HTTP/1.1 response reader: Content-Length, chunked, or
/// close-delimited bodies, informational answers skipped, and a hard cap on
/// everything it buffers.
struct HTTPResponseParser {
    let limit: Int
    private var data: [UInt8] = []

    // Progress kept across feeds, so each byte is looked at a bounded number of
    // times however finely the answer arrives.
    /// Where the current head starts (past any 1xx answers).
    private var headStart = 0
    /// Where to resume looking for the end of the head.
    private var headScan = 0
    private var head: Head?
    /// Chunked bodies: where the next chunk-size line starts, and what was decoded.
    private var chunkCursor = 0
    /// Where to resume looking for the end of the line at `chunkCursor`.
    private var lineScan = 0
    /// A chunk whose size line was read, waiting for its data: where its data starts, and its size.
    private var chunkPending: (start: Int, size: Int)?
    private var chunked: [UInt8] = []
    private var lastChunkSeen = false

    init(limit: Int) {
        self.limit = limit
        data.reserveCapacity(min(limit, 64 * 1024))
    }

    private struct Head {
        let status: Int
        let bodyStart: Int
        let contentLength: Int?
        let chunked: Bool
    }

    /// Adds bytes; returns the response once it is complete.
    mutating func feed(_ bytes: ArraySlice<UInt8>) throws -> MeshExchangeResponse? {
        guard data.count + bytes.count <= limit else { throw MeshFailure.tooLarge }
        data.append(contentsOf: bytes)
        return try parse(atEOF: false)
    }

    /// The stream ended: the response as it stands, if it is complete.
    mutating func finish() throws -> MeshExchangeResponse {
        guard let response = try parse(atEOF: true) else {
            throw MeshFailure.protocolError("The paired machine closed the Mesh stream before answering.")
        }
        return response
    }

    private static func cutShort() -> MeshFailure {
        MeshFailure.protocolError("The paired machine's answer was cut short.")
    }

    private mutating func parse(atEOF: Bool) throws -> MeshExchangeResponse? {
        while head == nil {
            guard let found = try nextHead(atEOF: atEOF) else { return nil }
            // 1xx answers (other than a protocol switch, which no allowed path asks for) precede the real one.
            guard found.status >= 200 else {
                if found.status == 101 { throw MeshFailure.protocolError("The paired machine switched protocols.") }
                headStart = found.bodyStart
                headScan = found.bodyStart
                continue
            }
            head = found
            chunkCursor = found.bodyStart
            lineScan = found.bodyStart
        }
        guard let head else { return nil }
        guard let body = try body(of: head, atEOF: atEOF) else {
            if atEOF { throw Self.cutShort() }
            return nil
        }
        return MeshExchangeResponse(status: head.status, body: try Self.text(body))
    }

    /// The body's bytes once complete, by its framing; nil while more must arrive.
    private mutating func body(of head: Head, atEOF: Bool) throws -> ArraySlice<UInt8>? {
        if head.status == 204 || head.status == 304 { return [] }
        if head.chunked { return try dechunk() ? chunked[...] : nil }
        if let length = head.contentLength {
            // Too large as soon as the head says so: the body could never fit after it.
            guard length <= limit - head.bodyStart else { throw MeshFailure.tooLarge }
            guard data.count - head.bodyStart >= length else { return nil }
            return data[head.bodyStart..<(head.bodyStart + length)]
        }
        // Delimited by the end of the stream (the request asked for Connection: close).
        return atEOF ? data[head.bodyStart...] : nil
    }

    /// A body as UTF-8; anything else is not an answer this app reads.
    private static func text<C: Collection>(_ bytes: C) throws -> String where C.Element == UInt8 {
        // Foundation would drop a byte order mark that Android keeps: neither platform reads one.
        guard !bytes.starts(with: [0xEF, 0xBB, 0xBF]) else {
            throw MeshFailure.protocolError("The paired machine's answer starts with a byte order mark.")
        }
        guard let decoded = String(bytes: bytes, encoding: .utf8) else {
            throw MeshFailure.protocolError("The paired machine's answer is not UTF-8.")
        }
        return decoded
    }

    /// Status lines, headers and chunk sizes: bytes, read one to one.
    private static func latin1<C: Collection>(_ bytes: C) -> String where C.Element == UInt8 {
        String(bytes: bytes, encoding: .isoLatin1) ?? ""
    }

    private static let crlf: [UInt8] = [13, 10]
    private static let headEnd: [UInt8] = [13, 10, 13, 10]

    private static func find(_ needle: [UInt8], in data: [UInt8], from: Int) -> Int? {
        guard data.count >= needle.count, from <= data.count - needle.count else { return nil }
        var index = max(0, from)
        while index <= data.count - needle.count {
            if data[index] == needle[0] && data[index..<(index + needle.count)].elementsEqual(needle) { return index }
            index += 1
        }
        return nil
    }

    /// The next head once its blank line arrived. The search resumes where it
    /// stopped (less the needle's length, which may straddle two feeds).
    private mutating func nextHead(atEOF: Bool) throws -> Head? {
        guard let end = Self.find(Self.headEnd, in: data, from: headScan) else {
            headScan = max(headStart, data.count - Self.headEnd.count + 1)
            if atEOF { throw Self.cutShort() }
            return nil
        }
        let lines = Self.latin1(data[headStart..<end]).components(separatedBy: "\r\n")
        guard let statusLine = lines.first, !Self.hasBareLineBreak(statusLine) else {
            throw MeshFailure.protocolError("The answer has no status line.")
        }
        let parts = statusLine.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: false)
        guard parts.count >= 2, parts[0] == "HTTP/1.1" || parts[0] == "HTTP/1.0", parts[1].count == 3,
              let status = Int(parts[1]), (100...599).contains(status)
        else {
            throw MeshFailure.protocolError("The answer is not HTTP/1.1.")
        }
        let framing = try Framing(headers: lines.dropFirst())
        return Head(
            status: status,
            bodyStart: end + 4,
            contentLength: framing.chunked ? nil : framing.contentLength,
            chunked: framing.chunked
        )
    }

    /// How a body is delimited, from its headers.
    private struct Framing {
        var contentLength: Int?
        var chunked = false

        init<Lines: Sequence>(headers: Lines) throws where Lines.Element == String {
            for line in headers {
                // A field name is a token right up to its colon: no folded lines, no bare CR or LF
                // and no space before the colon, any of which another reader could frame another way.
                guard HTTPResponseParser.isFieldLine(line), let colon = line.firstIndex(of: ":") else {
                    throw MeshFailure.protocolError("The answer has a malformed header.")
                }
                let name = line[..<colon].lowercased()
                let value = HTTPResponseParser.trimmingSpaceAndTab(line[line.index(after: colon)...])
                if name == "content-length" {
                    guard !value.isEmpty, value.utf8.allSatisfy({ (48...57).contains($0) }), let length = Int(value),
                          contentLength == nil || contentLength == length
                    else {
                        throw MeshFailure.protocolError("The answer has an invalid Content-Length.")
                    }
                    contentLength = length
                } else if name == "transfer-encoding" {
                    // Exactly one `chunked`: anything else frames the body ambiguously.
                    guard value.lowercased() == "chunked", !chunked else {
                        throw MeshFailure.protocolError("The answer uses a transfer coding this app does not read.")
                    }
                    chunked = true
                }
            }
            if chunked && contentLength != nil {
                throw MeshFailure.protocolError("The answer frames its body two ways.")
            }
        }
    }

    /// Decodes whole chunks from `chunkCursor` on; true once the last chunk
    /// and its trailers arrived. Chunk sizes are bounded by the response limit
    /// before any offset arithmetic, so a peer's size can never overflow it.
    /// A line's end is looked for from where the last search stopped, and a
    /// size line is read once, so each byte is looked at a bounded number of times.
    private mutating func dechunk() throws -> Bool {
        while !lastChunkSeen {
            if chunkPending == nil {
                guard let lineEnd = nextLineEnd() else { return false }
                let size = try Self.chunkSize(data[chunkCursor..<lineEnd])
                // The chunk and its CRLF must fit in what the limit leaves after its size line: one
                // that cannot is refused now, not once the limit is reached or the exchange times out.
                guard size == 0 || size <= limit - (lineEnd + 2) - 2 else { throw MeshFailure.tooLarge }
                chunkCursor = lineEnd + 2
                lineScan = chunkCursor
                if size == 0 {
                    lastChunkSeen = true
                    break
                }
                chunkPending = (chunkCursor, size)
            }
            guard let (start, size) = chunkPending else { return false }
            guard data.count - start >= size + 2 else { return false }
            guard data[start + size] == 13, data[start + size + 1] == 10 else {
                throw MeshFailure.protocolError("The answer has a malformed chunk.")
            }
            chunked.append(contentsOf: data[start..<(start + size)])
            chunkPending = nil
            chunkCursor = start + size + 2
            lineScan = chunkCursor
        }
        return try trailersEnded()
    }

    /// Trailers, read by the same rules as headers, then an empty line: true once that line arrived.
    private mutating func trailersEnded() throws -> Bool {
        while let lineEnd = nextLineEnd() {
            if lineEnd == chunkCursor { return true }
            guard Self.isFieldLine(Self.latin1(data[chunkCursor..<lineEnd])) else {
                throw MeshFailure.protocolError("The answer has a malformed trailer.")
            }
            chunkCursor = lineEnd + 2
            lineScan = chunkCursor
        }
        return false
    }

    /// The end of the line at `chunkCursor`, resuming the search where it stopped.
    private mutating func nextLineEnd() -> Int? {
        guard let end = Self.find(Self.crlf, in: data, from: max(chunkCursor, lineScan)) else {
            lineScan = max(chunkCursor, data.count - Self.crlf.count + 1)
            return nil
        }
        return end
    }

    /// A chunk-size line: hex digits, then optional extensions after a `;`.
    private static func chunkSize(_ line: ArraySlice<UInt8>) throws -> Int {
        // Extensions are visible ASCII, spaces and tabs only: no bare CR or LF, no control bytes.
        guard line.allSatisfy({ (0x20...0x7E).contains($0) || $0 == 0x09 }) else {
            throw MeshFailure.protocolError("The answer has a malformed chunk.")
        }
        let sizePart = latin1(line).split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false).first ?? ""
        let sizeText = trimmingSpaceAndTab(sizePart)
        guard !sizeText.isEmpty, sizeText.utf8.count <= 8, sizeText.utf8.allSatisfy(isHex),
              let size = Int(sizeText, radix: 16)
        else {
            throw MeshFailure.protocolError("The answer has a malformed chunk.")
        }
        return size
    }

    /// HTTP's optional whitespace only (space and tab), as Android trims it: nothing else counts.
    static func trimmingSpaceAndTab<S: StringProtocol>(_ text: S) -> String {
        let isSpace: (Character) -> Bool = { $0 == " " || $0 == "\t" }
        guard let first = text.firstIndex(where: { !isSpace($0) }),
              let last = text.lastIndex(where: { !isSpace($0) })
        else { return "" }
        return String(text[first...last])
    }

    /// A field (header or trailer) line: a token name right up to its colon, and no bare CR or LF.
    static func isFieldLine(_ line: String) -> Bool {
        guard !hasBareLineBreak(line), let colon = line.firstIndex(of: ":"), colon != line.startIndex else { return false }
        return line[..<colon].unicodeScalars.allSatisfy(isTokenScalar)
    }

    static func hasBareLineBreak(_ line: String) -> Bool {
        line.unicodeScalars.contains { $0 == "\r" || $0 == "\n" }
    }

    /// RFC 9110 `tchar`.
    static func isTokenScalar(_ scalar: Unicode.Scalar) -> Bool {
        guard scalar.isASCII else { return false }
        let value = scalar.value
        return (48...57).contains(value) || (65...90).contains(value) || (97...122).contains(value) ||
            "!#$%&'*+-.^_`|~".unicodeScalars.contains(scalar)
    }

    private static func isHex(_ byte: UInt8) -> Bool {
        (48...57).contains(byte) || (65...70).contains(byte) || (97...102).contains(byte)
    }
}
