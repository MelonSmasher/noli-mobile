import Foundation
@testable import NoliMeshTransport
import XCTest

/// The fd ↔ TCP forwarder, through a forwarding listener: bytes, partial
/// writes, backpressure, EOF in each direction, cancellation and descriptor
/// ownership (S2, the module half).
final class ForwarderTests: XCTestCase {
    override func setUp() {
        super.setUp()
        signal(SIGPIPE, SIG_IGN)
    }

    func testBytesCrossBothWaysWithPartialWrites() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        let up = randomBytes(6 * 1024 * 1024)
        let down = randomBytes(6 * 1024 * 1024)
        let machineSaw = expectation(description: "the machine read every byte")
        var received: [UInt8] = []
        dialer.serve = { dial in
            // Both directions at once: neither side may wait for the other to finish.
            let written = DispatchSemaphore(value: 0)
            Thread {
                writeAll(dial.peer, down)
                written.signal()
            }.start()
            received = readBytes(dial.peer, count: up.count).0
            written.wait()
            machineSaw.fulfill()
            // The client closes first; then this end reads EOF and closes.
            _ = readToEnd(dial.peer)
            close(dial.peer)
        }
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        let sender = Thread { writeAll(client, up) }
        sender.start()
        let (back, end) = readBytes(client, count: down.count)
        wait(for: [machineSaw], timeout: 20)
        XCTAssertNil(end)
        XCTAssertEqual(back.count, down.count)
        XCTAssertTrue(back == down, "the bytes from the machine arrive intact and in order")
        XCTAssertTrue(received == up, "the bytes to the machine arrive intact and in order")
        XCTAssertEqual(dialer.dials.filter(\.forwarded).count, 1, "one forwarded dial per connection")
    }

    func testAClientThatStopsReadingStopsTheMachine() throws {
        // fd → TCP is bounded too: a client that stops reading stops the machine's writes.
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        let peerReady = DispatchSemaphore(value: 0)
        var peer: Int32 = -1
        dialer.serve = { dial in
            peer = dial.peer
            peerReady.signal()
        }
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        XCTAssertTrue(writeAll(client, Array("hello".utf8)))
        XCTAssertEqual(peerReady.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(readBytes(peer, count: 5).0, Array("hello".utf8))

        // The machine writes without the client reading: its writes must stall well before 64 MiB.
        let (accepted, stalled) = fillUntilStalled(peer)
        XCTAssertTrue(stalled, "the forwarder must not buffer without bound")
        // Socket buffers on both sides plus one chunk in flight; far below what was offered.
        XCTAssertLessThan(accepted, 32 * 1024 * 1024)

        // Once the client reads, everything arrives.
        let drained = Thread {
            _ = readBytes(client, count: accepted)
        }
        drained.start()
        XCTAssertTrue(eventually(10) { drained.isFinished })
        close(peer)
    }

    func testAMachineThatStopsReadingStopsTheClient() throws {
        // TCP → fd: a machine that stops reading stops the client's writes.
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        let peerReady = DispatchSemaphore(value: 0)
        var peer: Int32 = -1
        dialer.serve = { dial in
            peer = dial.peer
            peerReady.signal()
        }
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        let (accepted, stalled) = fillUntilStalled(client)
        XCTAssertTrue(stalled, "the forwarder must not buffer without bound")
        XCTAssertLessThan(accepted, 32 * 1024 * 1024)
        XCTAssertEqual(peerReady.wait(timeout: .now() + 5), .success)
        let (bytes, _) = readBytes(peer, count: accepted)
        XCTAssertEqual(bytes.count, accepted, "every byte the client wrote reaches the machine once it reads")
        close(peer)
    }

    func testAClientHalfCloseKeepsTheMeshStreamUntilItEnds() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        let peerEOF = expectation(description: "the machine sees no EOF from a half-close")
        dialer.serve = { dial in
            let request = readBytes(dial.peer, count: 7).0
            XCTAssertEqual(request, Array("request".utf8))
            // The client half-closed; a Mesh stream carries no half-close, so nothing ends here.
            setReceiveTimeout(dial.peer, milliseconds: 300)
            let (more, end) = readBytes(dial.peer, count: 1)
            XCTAssertTrue(more.isEmpty)
            XCTAssertEqual(end, .timedOut, "the forwarder must not shut the descriptor down")
            peerEOF.fulfill()
            writeAll(dial.peer, Array("response".utf8))
            close(dial.peer)
        }
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        XCTAssertTrue(writeAll(client, Array("request".utf8)))
        shutdown(client, SHUT_WR)
        let (reply, end) = readToEnd(client)
        wait(for: [peerEOF], timeout: 5)
        XCTAssertEqual(utf8(reply), "response")
        XCTAssertEqual(end, .closed)
        XCTAssertTrue(eventually { transport.openConnections(machineA) == 0 })
    }

    func testAnAnswerBeforeTheWholeUploadStillReachesTheClient() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        let answer = "HTTP/1.1 413 Content Too Large\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
        dialer.serve = { dial in
            // The machine reads the request's start and stops reading: the forwarder's next
            // write fails (EPIPE). It answers only once a forwarder that closes on that failure
            // would have closed.
            _ = readBytes(dial.peer, count: 1024)
            shutdown(dial.handed, SHUT_WR)
            usleep(300_000)
            writeAll(dial.peer, Array(answer.utf8))
            close(dial.peer)
        }
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        let upload = randomBytes(8 * 1024 * 1024)
        Thread { _ = writeAll(client, upload) }.start()
        let (reply, _) = readToEnd(client)
        XCTAssertEqual(utf8(reply), answer, "the machine's answer reaches the client")
        XCTAssertTrue(eventually { transport.openConnections(machineA) == 0 })
    }

    func testAnAnswerThatEndsTheStreamMidUploadReachesTheClient() throws {
        // The machine answers and closes at once, while the client is still sending: the
        // stream's end may come before any write fails. The client still reads the answer.
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        let answer = "HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
        dialer.serve = { dial in
            _ = readBytes(dial.peer, count: 1024)
            writeAll(dial.peer, Array(answer.utf8))
            close(dial.peer)
        }
        for _ in 0..<5 {
            let client = try connectLoopback(transport.listeners()[0].port)
            let upload = randomBytes(4 * 1024 * 1024)
            Thread { _ = writeAll(client, upload) }.start()
            let (reply, _) = readToEnd(client)
            XCTAssertEqual(utf8(reply), answer, "the machine's answer reaches the client")
            close(client)
        }
        XCTAssertTrue(eventually { transport.openConnections(machineA) == 0 })
    }

    func testTheMeshStreamEndingClosesTheClient() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        dialer.serve = { dial in
            _ = readBytes(dial.peer, count: 2)
            writeAll(dial.peer, Array("bye".utf8))
            close(dial.peer)
        }
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        XCTAssertTrue(writeAll(client, Array("hi".utf8)))
        let (reply, end) = readToEnd(client)
        XCTAssertEqual(utf8(reply), "bye", "what was read reaches the client before its EOF")
        XCTAssertEqual(end, .closed)
        XCTAssertTrue(eventually { transport.openConnections(machineA) == 0 })
    }

    func testAConnectionThatAsksNothingClosesAtOnce() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        let peerClosed = expectation(description: "the machine's stream ends")
        dialer.serve = { dial in
            let (_, end) = readToEnd(dial.peer)
            XCTAssertEqual(end, .closed)
            close(dial.peer)
            peerClosed.fulfill()
        }
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        shutdown(client, SHUT_WR)
        wait(for: [peerClosed], timeout: 5)
        XCTAssertEqual(readToEnd(client).1, .closed)
    }

    func testEveryDescriptorClosesExactlyOnce() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        dialer.serve = { dial in
            _ = readBytes(dial.peer, count: 4)
            writeAll(dial.peer, Array("pong".utf8))
            close(dial.peer)
        }
        let port = transport.listeners()[0].port
        // Warm up Network.framework's own descriptors before counting.
        for _ in 0..<3 {
            let client = try connectLoopback(port)
            writeAll(client, Array("ping".utf8))
            _ = readToEnd(client)
            close(client)
        }
        XCTAssertTrue(eventually { transport.openConnections(machineA) == 0 })
        let before = openDescriptorCount()
        // After each connection, once the transport released the descriptor it was
        // handed, a canary takes the lowest free number (usually that one). A second
        // close of the handed number would close the canary.
        var canaries: [Int32] = []
        for _ in 0..<40 {
            let client = try connectLoopback(port)
            writeAll(client, Array("ping".utf8))
            XCTAssertEqual(utf8(readToEnd(client).0), "pong")
            close(client)
            let handed = try XCTUnwrap(dialer.dials.last?.handed)
            XCTAssertTrue(eventually { !isOpen(handed) }, "the handed descriptor was never closed")
            canaries.append(open("/dev/null", O_RDONLY))
        }
        XCTAssertTrue(eventually { transport.openConnections(machineA) == 0 })
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertTrue(canaries.allSatisfy(isOpen), "a descriptor was closed twice")
        XCTAssertGreaterThan(Set(canaries).intersection(dialer.dials.suffix(40).map(\.handed)).count, 0,
                             "the canaries reused the handed numbers, so they watch them")
        canaries.forEach { close($0) }
        XCTAssertTrue(eventually { openDescriptorCount() <= before }, "descriptors leaked: \(openDescriptorCount() - before)")
        XCTAssertEqual(dialer.dials.filter(\.forwarded).count, 43)
    }

    func testBackgroundClosesBridgedConnectionsAndTheirDescriptors() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        let peerEnded = expectation(description: "the machine's stream ends")
        let peerReady = DispatchSemaphore(value: 0)
        dialer.serve = { dial in
            _ = readBytes(dial.peer, count: 1)
            peerReady.signal()
            setReceiveTimeout(dial.peer, milliseconds: 5000)
            XCTAssertEqual(readToEnd(dial.peer).1, .closed)
            close(dial.peer)
            peerEnded.fulfill()
        }
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        writeAll(client, [1])
        XCTAssertEqual(peerReady.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(transport.openConnections(machineA), 1)
        var open = transport.forwardersForTests(machineA)
        XCTAssertEqual(open.count, 1)
        weak var released = open.first
        transport.enterBackground()
        // Synchronous: by the time the background handling returns, no pump can move a byte.
        XCTAssertTrue(open.allSatisfy(\.isClosed))
        open.removeAll()
        wait(for: [peerEnded], timeout: 5)
        XCTAssertEqual(readToEnd(client).1, .closed)
        XCTAssertEqual(transport.openConnections(machineA), 0)
        XCTAssertEqual(transport.listeners()[0].mode, .refusing)
        // Once cancelled, nothing holds the forwarder any more: no cycle outlives it.
        XCTAssertTrue(eventually { released == nil }, "the closed forwarder was never released")
    }

    func testADialThatCompletesLateIsClosed() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        dialer.hold(machineA)
        let peerEnded = expectation(description: "the late stream is closed")
        dialer.serve = { dial in
            setReceiveTimeout(dial.peer, milliseconds: 5000)
            XCTAssertEqual(readToEnd(dial.peer).1, .closed, "a descriptor from an older epoch is closed")
            close(dial.peer)
            peerEnded.fulfill()
        }
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        writeAll(client, [1])
        // The dial has begun (it waits at the gate) before the app goes to the background.
        XCTAssertTrue(eventually { dialer.waiting == 1 })
        transport.enterBackground()
        dialer.release(machineA)
        wait(for: [peerEnded], timeout: 5)
        XCTAssertEqual(readToEnd(client).1, .closed)
        XCTAssertTrue(eventually { transport.inFlight(machineA) == 0 })
    }

    func testADeniedDialAnswers403AndStopsForwarding() throws {
        let dialer = FakeDialer()
        var events: [MeshMachineEvent] = []
        let lock = NSLock()
        let transport = try forwardingTransport(dialer, events: { event in lock.withLock { events.append(event) } })
        defer { transport.shutdown() }
        dialer.fail(machineA, with: MeshFailure.denied)
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        // As a real client does: the request goes out first, and the 403 still arrives.
        writeAll(client, Array("GET /api/orchestration HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".utf8))
        let reply = utf8(readToEnd(client).0)
        XCTAssertTrue(reply.hasPrefix("HTTP/1.1 403 Forbidden\r\n"), reply)
        XCTAssertTrue(reply.hasSuffix(MeshFailure.denied.message))
        XCTAssertTrue(eventually { transport.listeners()[0].mode == .refusing })
        XCTAssertEqual(lock.withLock { events.map(\.reason) }, ["denied"])
        // It stays refusing: a new grant is needed before it may forward again.
        XCTAssertThrowsError(try transport.setForwarding(machineA, true)) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "no_guard")
        }
    }
}
