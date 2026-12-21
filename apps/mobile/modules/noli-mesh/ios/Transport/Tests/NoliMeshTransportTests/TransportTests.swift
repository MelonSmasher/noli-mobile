import Foundation
import Network
@testable import NoliMeshTransport
import XCTest

/// Listener modes, the forwarded guard, epochs, rebinding and per-machine
/// concurrency (`.noli-port/PORT-PLAN.md` §5.2).
final class TransportTests: XCTestCase {
    override func setUp() {
        super.setUp()
        signal(SIGPIPE, SIG_IGN)
    }

    func testAListenerStartsRefusingAndNeverDials() throws {
        let dialer = FakeDialer()
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        let bound = try transport.bind(machineA)
        XCTAssertEqual(bound.mode, .refusing)
        XCTAssertNotEqual(bound.port, 0)
        let client = try connectLoopback(bound.port)
        defer { close(client) }
        writeAll(client, Array("GET / HTTP/1.1\r\n\r\n".utf8))
        let (bytes, end) = readToEnd(client)
        XCTAssertTrue(bytes.isEmpty)
        XCTAssertEqual(end, .closed, "a refusing listener closes each connection at once")
        XCTAssertTrue(dialer.dials.isEmpty, "nothing is dialled for a refusing listener")
    }

    func testAListenerCannotBeReachedFromAnotherInterface() throws {
        // Loopback only: no other host on the network can open a listener's port.
        let transport = try forwardingTransport(FakeDialer())
        defer { transport.shutdown() }
        let port = transport.listeners()[0].port
        XCTAssertTrue(accepts("127.0.0.1", port))
        let addresses = nonLoopbackIPv4Addresses()
        try XCTSkipIf(addresses.isEmpty, "no interface other than loopback to try")
        // The positive control: a listener on every interface must be reachable through an
        // address before that address's refusal proves anything. On a device, Local Network
        // privacy can block the connection whatever listens.
        let control = try anyInterfaceListener()
        defer { close(control.fd) }
        let reachable = addresses.filter { accepts($0, control.port) }
        try XCTSkipIf(
            reachable.isEmpty,
            "a listener on every interface wasn't reachable through \(addresses) either (Local Network access denied, or no route)"
        )
        for address in reachable {
            XCTAssertFalse(accepts(address, port), "reachable on \(address)")
        }
    }

    func testBindingTwiceKeepsOneListener() throws {
        let transport = MeshTransport(dialer: FakeDialer()) { _ in }
        defer { transport.shutdown() }
        let first = try transport.bind(machineA)
        let second = try transport.bind(machineA)
        XCTAssertEqual(first.port, second.port)
        XCTAssertEqual(transport.listeners().count, 1)
        XCTAssertThrowsError(try transport.bind("not-an-instance")) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "invalid_argument")
        }
    }

    func testForwardingNeedsAFreshGuardedGrant() throws {
        let dialer = FakeDialer()
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        _ = try transport.bind(machineA)
        func refused(_ code: String, file: StaticString = #filePath, line: UInt = #line) {
            XCTAssertThrowsError(try transport.setForwarding(machineA, true), file: file, line: line) { error in
                XCTAssertEqual((error as? MeshFailure)?.code, code, file: file, line: line)
            }
            XCTAssertEqual(transport.listeners()[0].mode, .refusing, file: file, line: line)
        }
        refused("no_guard")

        // A grant without the guard, or with anything but the literal true, does not count.
        for answer in [grantResponse(guarded: false), grantResponse(guarded: true, guardValue: "1"),
                       grantResponse(guarded: true, guardValue: "\"true\"")] {
            dialer.serve = { NoliMeshTransportTests.answer($0, with: answer) }
            XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
            refused("no_guard")
        }
        // Another status does not count either.
        dialer.serve = { NoliMeshTransportTests.answer($0, with: "HTTP/1.1 409 Conflict\r\ncontent-length: 2\r\n\r\n{}") }
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 409)
        refused("no_guard")

        // A guarded grant does, in this epoch only.
        dialer.serve = { NoliMeshTransportTests.answer($0, with: grantResponse(guarded: true)) }
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertEqual(try transport.setForwarding(machineA, true).mode, .forwarding)

        transport.enterBackground()
        XCTAssertEqual(transport.listeners()[0].mode, .refusing, "the background stops forwarding")
        refused("background")
        _ = transport.enterForeground(rebind: false, requestedAt: transport.currentEpoch)
        refused("no_guard") // the grant from before the background no longer counts
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertEqual(try transport.setForwarding(machineA, true).mode, .forwarding)
    }

    func testNoForwardingWithoutAForwardedDial() throws {
        let dialer = FakeDialer()
        dialer.forwardedDialAvailable = false
        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        _ = try transport.bind(machineA)
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertThrowsError(try transport.setForwarding(machineA, true)) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "unsupported")
        }
    }

    func testAnAnswerWithoutTheGuardSendsAForwardingListenerBackToRefusing() throws {
        let dialer = FakeDialer()
        var events: [MeshMachineEvent] = []
        let lock = NSLock()
        let transport = try forwardingTransport(dialer, events: { event in lock.withLock { events.append(event) } })
        defer { transport.shutdown() }
        let peerReady = DispatchSemaphore(value: 0)
        dialer.serve = { dial in
            if dial.forwarded {
                peerReady.signal()
                setReceiveTimeout(dial.peer, milliseconds: 5000)
                _ = readToEnd(dial.peer)
                close(dial.peer)
            } else {
                answer(dial, with: grantResponse(guarded: false))
            }
        }
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        writeAll(client, [1])
        XCTAssertEqual(peerReady.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertEqual(transport.listeners()[0].mode, .refusing)
        XCTAssertEqual(readToEnd(client).1, .closed, "its open connections close too")
        XCTAssertEqual(lock.withLock { events.map(\.reason) }, ["guard_lost"])
    }

    func testAnUnreachableMachineKeepsItsMode() throws {
        // Offline is not a verdict: only an answer without the guard, or a denial, changes the mode.
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        dialer.fail(machineA, with: MeshFailure(code: "unavailable", message: "offline"))
        XCTAssertEqual(exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").failureCode, "unavailable")
        XCTAssertEqual(transport.listeners()[0].mode, .forwarding)
    }

    func testADeniedExchangeStopsForwarding() throws {
        let dialer = FakeDialer()
        var events: [MeshMachineEvent] = []
        let lock = NSLock()
        let transport = try forwardingTransport(dialer, events: { event in lock.withLock { events.append(event) } })
        defer { transport.shutdown() }
        dialer.fail(machineA, with: MeshFailure.denied)
        XCTAssertEqual(exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").failureCode, "denied")
        XCTAssertEqual(transport.listeners()[0].mode, .refusing)
        XCTAssertEqual(lock.withLock { events.map(\.reason) }, ["denied"])
    }

    func testWorkFromAnOlderEpochIsAbandoned() throws {
        let dialer = FakeDialer()
        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        _ = try transport.bind(machineA)
        dialer.hold(machineA)
        let done = DispatchSemaphore(value: 0)
        var outcome: Result<MeshExchangeResponse, MeshFailure>?
        transport.exchange(machineA, try MeshExchangeRequest(method: "POST", path: MeshExchangeRequest.sessionPath, body: "{}")) {
            outcome = $0
            done.signal()
        }
        var waited: Result<Void, MeshFailure>?
        let waitDone = DispatchSemaphore(value: 0)
        transport.waitReady(machineA, timeoutMs: 1000) {
            waited = $0
            waitDone.signal()
        }
        XCTAssertTrue(eventually { transport.inFlight(machineA) == 2 })
        transport.enterBackground()
        dialer.release(machineA, count: 2)
        XCTAssertEqual(done.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(waitDone.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(outcome?.failureCode, "cancelled", "an exchange from before the background is discarded")
        XCTAssertEqual(waited?.failureCode, "cancelled")
        _ = transport.enterForeground(rebind: false, requestedAt: transport.currentEpoch)
        XCTAssertThrowsError(try transport.setForwarding(machineA, true), "its grant counts for nothing")
    }

    func testAStaleForegroundNeverReopensTheTransport() throws {
        // Background, foreground observed, background again: the worker then runs the
        // queued foreground late. It must not commit.
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        transport.enterBackground()
        let requestedAt = transport.currentEpoch
        transport.enterBackground()
        XCTAssertNil(transport.enterForeground(rebind: true, requestedAt: requestedAt))
        XCTAssertFalse(transport.isForeground)
        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertThrowsError(try transport.setForwarding(machineA, true)) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "background")
        }
        // The current request commits.
        XCTAssertNotNil(transport.enterForeground(rebind: false, requestedAt: transport.currentEpoch))
        XCTAssertTrue(transport.isForeground)
    }

    func testAStaleDenialDoesNotRevokeANewerGrant() throws {
        let dialer = FakeDialer()
        var events: [MeshMachineEvent] = []
        let lock = NSLock()
        let transport = try forwardingTransport(dialer, events: { event in lock.withLock { events.append(event) } })
        defer { transport.shutdown() }
        // A forwarded dial from before the background is still out when the app comes back.
        dialer.holdForwarded(machineA)
        let early = try connectLoopback(transport.listeners()[0].port)
        defer { close(early) }
        writeAll(early, [1])
        XCTAssertTrue(eventually { transport.inFlight(machineA) == 1 })
        transport.enterBackground()
        _ = transport.enterForeground(rebind: false, requestedAt: transport.currentEpoch)
        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertEqual(try transport.setForwarding(machineA, true).mode, .forwarding)
        // Now the old dial comes back denied: it belongs to an older epoch and changes nothing.
        dialer.failForwarded(machineA, with: MeshFailure.denied)
        dialer.releaseForwarded(machineA)
        XCTAssertTrue(eventually { transport.inFlight(machineA) == 0 })
        XCTAssertEqual(transport.listeners()[0].mode, .forwarding)
        XCTAssertTrue(lock.withLock { events.isEmpty })
        XCTAssertEqual(readToEnd(early).1, .closed)
    }

    func testAnExchangeWhoseDialCompletesLateSendsNothing() throws {
        let dialer = FakeDialer()
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        let received = expectation(description: "the machine's end closes")
        var bytes: [UInt8] = [1]
        dialer.serve = { dial in
            setReceiveTimeout(dial.peer, milliseconds: 5000)
            bytes = readToEnd(dial.peer).0
            close(dial.peer)
            received.fulfill()
        }
        dialer.hold(machineA)
        let done = DispatchSemaphore(value: 0)
        var outcome: Result<MeshExchangeResponse, MeshFailure>?
        transport.exchange(machineA, try MeshExchangeRequest(method: "POST", path: MeshExchangeRequest.updatePath, body: nil)) {
            outcome = $0
            done.signal()
        }
        XCTAssertTrue(eventually { transport.inFlight(machineA) == 1 })
        transport.enterBackground()
        dialer.release(machineA)
        XCTAssertEqual(done.wait(timeout: .now() + 5), .success)
        wait(for: [received], timeout: 5)
        XCTAssertEqual(outcome?.failureCode, "cancelled")
        XCTAssertEqual(bytes, [], "a request on this phone's identity never leaves after a background")
    }

    func testOtherAppsFillingAPortNeverStarveTheFollower() throws {
        // Forwarded dials have lanes of their own: connections that fill them never
        // block the session refresh that would notice a lost guard.
        let dialer = FakeDialer()
        var options = MeshTransport.Options()
        options.laneLimit = 2
        let transport = try forwardingTransport(dialer, options: options)
        defer { transport.shutdown() }
        dialer.holdForwarded(machineA)
        let port = transport.listeners()[0].port
        let flood = try (0..<4).map { _ in try connectLoopback(port) }
        defer { flood.forEach { close($0) } }
        XCTAssertTrue(eventually { transport.lanes.inFlight(machineA) == 2 })
        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        dialer.serve = nil
        dialer.releaseForwarded(machineA)
        dialer.releaseForwarded(machineA)
    }

    /// Serves session requests by body: `{"n":1}` is parked until `first` is signalled, then
    /// answered with `firstAnswer`; anything else is answered with `otherAnswer` at once.
    private func parkFirstSession(_ dialer: FakeDialer, first: DispatchSemaphore, firstAnswer: String, otherAnswer: String) {
        dialer.serve = { dial in
            let request = readRequest(dial.peer)
            if request.hasSuffix("{\"n\":1}") {
                first.wait()
                answer(dial, with: firstAnswer, alreadyRead: true)
            } else {
                answer(dial, with: otherAnswer, alreadyRead: true)
            }
        }
    }

    private func session(
        _ transport: MeshTransport,
        _ instanceId: String,
        _ number: Int,
        done: DispatchSemaphore
    ) throws -> () -> Result<MeshExchangeResponse, MeshFailure>? {
        let box = ResultBox()
        transport.exchange(instanceId, try MeshExchangeRequest(
            method: "POST", path: MeshExchangeRequest.sessionPath, body: "{\"n\":\(number)}"
        )) {
            box.set($0)
            done.signal()
        }
        return { box.get() }
    }

    func testSessionAnswersApplyInTheOrderTheyWereAsked() throws {
        // An older guarded answer that arrives after a newer one without the guard changes nothing.
        let dialer = FakeDialer()
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        _ = try transport.bind(machineA)
        let releaseFirst = DispatchSemaphore(value: 0)
        parkFirstSession(dialer, first: releaseFirst, firstAnswer: grantResponse(guarded: true),
                         otherAnswer: grantResponse(guarded: false))
        let firstDone = DispatchSemaphore(value: 0)
        let secondDone = DispatchSemaphore(value: 0)
        let first = try session(transport, machineA, 1, done: firstDone)
        let second = try session(transport, machineA, 2, done: secondDone)
        XCTAssertEqual(secondDone.wait(timeout: .now() + 5), .success, "the newer answer lands first")
        XCTAssertEqual(try second()?.get().status, 200)
        releaseFirst.signal()
        XCTAssertEqual(firstDone.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(first()?.failureCode, "cancelled", "the older answer is not handed on as current")
        XCTAssertThrowsError(try transport.setForwarding(machineA, true)) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "no_guard")
        }
    }

    func testASessionInFlightAcrossADenialGrantsNothing() throws {
        for forwardedDenial in [false, true] {
            let dialer = FakeDialer()
            let transport = try forwardingTransport(dialer)
            let releaseFirst = DispatchSemaphore(value: 0)
            parkFirstSession(dialer, first: releaseFirst, firstAnswer: grantResponse(guarded: true),
                             otherAnswer: grantResponse(guarded: true))
            let firstDone = DispatchSemaphore(value: 0)
            let first = try session(transport, machineA, 1, done: firstDone)
            XCTAssertTrue(eventually { dialer.dials.count == 2 }, "the refresh is out")
            // The machine denies this phone before the refresh's answer arrives.
            if forwardedDenial {
                dialer.failForwarded(machineA, with: MeshFailure.denied)
                let client = try connectLoopback(transport.listeners()[0].port)
                writeAll(client, Array("GET / HTTP/1.1\r\n\r\n".utf8))
                _ = readToEnd(client)
                close(client)
            } else {
                dialer.fail(machineA, with: MeshFailure.denied)
                XCTAssertEqual(exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").failureCode, "denied")
            }
            XCTAssertTrue(eventually { transport.listeners()[0].mode == .refusing })
            releaseFirst.signal()
            XCTAssertEqual(firstDone.wait(timeout: .now() + 5), .success)
            XCTAssertEqual(first()?.failureCode, "cancelled", "forwarded: \(forwardedDenial)")
            XCTAssertThrowsError(try transport.setForwarding(machineA, true), "forwarded: \(forwardedDenial)") { error in
                XCTAssertEqual((error as? MeshFailure)?.code, "no_guard")
            }
            transport.shutdown()
        }
    }

    func testABackgroundWaitsForATeardownAlreadyUnderWay() throws {
        // One thread stops forwarding and is held between deciding and closing; the
        // background on another thread must still close the connection before it returns.
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        let peerReady = DispatchSemaphore(value: 0)
        dialer.serve = { dial in
            _ = readBytes(dial.peer, count: 1)
            peerReady.signal()
            _ = readToEnd(dial.peer)
            close(dial.peer)
        }
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        writeAll(client, [1])
        XCTAssertEqual(peerReady.wait(timeout: .now() + 5), .success)
        let open = transport.forwardersForTests(machineA)
        XCTAssertEqual(open.count, 1)
        let held = DispatchSemaphore(value: 0)
        let reached = DispatchSemaphore(value: 0)
        transport.beforeClosingForTests = {
            reached.signal()
            held.wait()
        }
        let refusing = Thread { _ = try? transport.setForwarding(machineA, false) }
        refusing.start()
        XCTAssertEqual(reached.wait(timeout: .now() + 5), .success)
        transport.beforeClosingForTests = nil
        transport.enterBackground()
        XCTAssertTrue(open.allSatisfy(\.isClosed), "the background returned with a connection still open")
        held.signal()
    }

    func testInvalidatingAMachineDropsItsGrantAndConnections() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer, machines: [machineA, machineB])
        defer { transport.shutdown() }
        transport.invalidate(machineA)
        let modes = Dictionary(uniqueKeysWithValues: transport.listeners().map { ($0.instanceId, $0.mode) })
        XCTAssertEqual(modes[machineA], .refusing)
        XCTAssertEqual(modes[machineB], .forwarding, "only the forgotten machine")
        XCTAssertThrowsError(try transport.setForwarding(machineA, true)) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "no_guard")
        }
        transport.invalidate(nil)
        XCTAssertTrue(transport.listeners().allSatisfy { $0.mode == .refusing }, "a reset drops every grant")
        let snapshot = transport.snapshot()
        XCTAssertTrue(snapshot.foreground)
        XCTAssertEqual(snapshot.listeners.count, 2)
    }

    func testAReplayedStartMovesNothing() throws {
        // A foreground for a transport that never left it (a lifecycle replaying its
        // start) commits nothing: no epoch move, no lost grant, nothing abandoned.
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        let epoch = transport.currentEpoch
        XCTAssertNil(transport.enterForeground(rebind: false, requestedAt: epoch))
        XCTAssertEqual(transport.currentEpoch, epoch)
        XCTAssertEqual(transport.listeners()[0].mode, .forwarding)
        dialer.serve = { dial in
            _ = readBytes(dial.peer, count: 1)
            writeAll(dial.peer, [2])
            close(dial.peer)
        }
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        writeAll(client, [1])
        XCTAssertEqual(readToEnd(client).0, [2], "it still forwards")
    }

    func testAListenerThatFailsWhileBoundIsUnboundUntilBoundAgain() throws {
        let dialer = FakeDialer()
        var events: [MeshMachineEvent] = []
        let lock = NSLock()
        let transport = try forwardingTransport(dialer, events: { event in lock.withLock { events.append(event) } })
        defer { transport.shutdown() }
        dialer.serve = { dial in
            // Echoes each byte: the bridge is up once the client reads its first one back.
            while case let (bytes, nil) = readBytes(dial.peer, count: 1), !bytes.isEmpty { writeAll(dial.peer, bytes) }
            close(dial.peer)
        }
        let port = transport.listeners()[0].port
        let client = try connectLoopback(port)
        defer { close(client) }
        writeAll(client, [1])
        XCTAssertEqual(readBytes(client, count: 1).0, [1], "bridged")
        let wrapper = try XCTUnwrap(transport.machineListenerForTests(machineA))
        let dead = try XCTUnwrap(wrapper.currentForTests)
        // It fails: nothing binds behind the follower's back. It refuses at once, its grant is
        // gone, and the follower hears where it was.
        transport.failListenerForTests(machineA)
        let failed = transport.listeners()[0]
        XCTAssertEqual(failed.port, 0)
        XCTAssertEqual(failed.mode, .refusing)
        XCTAssertEqual(lock.withLock { events.map(\.reason) }, ["unbound"])
        XCTAssertEqual(lock.withLock { events.first?.listener.previousPort }, port)
        XCTAssertEqual(lock.withLock { events.first?.listener.port }, 0)
        // Its open connection stays up, still bridged, until the follower, having suspended the
        // registration, binds again.
        XCTAssertEqual(transport.openConnections(machineA), 1)
        writeAll(client, [2])
        XCTAssertEqual(readBytes(client, count: 1).0, [2], "still bridged after the failure")
        XCTAssertThrowsError(try transport.setForwarding(machineA, true)) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "bind_failed", "an unbound listener cannot forward")
        }
        let again = try transport.bind(machineA)
        XCTAssertEqual(again.port, port, "on its port")
        XCTAssertEqual(again.mode, .refusing)
        XCTAssertEqual(readToEnd(client).1, .closed, "binding again closes what the old listener bridged")
        XCTAssertThrowsError(try transport.setForwarding(machineA, true)) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "no_guard")
        }
        // A late report for the listener that failed changes nothing about the one bound since.
        XCTAssertFalse(dead === wrapper.currentForTests)
        wrapper.failForTests(dead)
        XCTAssertEqual(transport.listeners()[0].port, port)
        let refused = try connectLoopback(port)
        XCTAssertEqual(readToEnd(refused).1, .closed)
        close(refused)
        XCTAssertEqual(lock.withLock { events.count }, 1, "one failure, one event")
    }

    func testADialInFlightAcrossAFailedListenerKeepsItsConnectionUp() throws {
        // The dial completes after the listener failed: its descriptor is dropped, but the client's
        // connection stays up (unbridged) until the follower binds again, like the bridged ones.
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        dialer.holdForwarded(machineA)
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        writeAll(client, [1])
        XCTAssertTrue(eventually { dialer.forwardedWaiting == 1 }, "the dial has begun")
        transport.failListenerForTests(machineA)
        dialer.releaseForwarded(machineA)
        XCTAssertTrue(eventually { transport.inFlight(machineA) == 0 })
        let late = try XCTUnwrap(dialer.dials.last { $0.forwarded })
        XCTAssertTrue(eventually { !isOpen(late.handed) }, "the late descriptor is closed, not bridged")
        close(late.peer)
        setReceiveTimeout(client, milliseconds: 300)
        XCTAssertEqual(readBytes(client, count: 1).1, .timedOut, "the client's connection is still up")
        _ = try transport.bind(machineA)
        setReceiveTimeout(client, milliseconds: 5000)
        XCTAssertEqual(readToEnd(client).1, .closed, "binding again closes it")
    }

    func testADenialFromBeforeAWithdrawnGuardRevokesNothingGrantedSince() throws {
        // A dial made under a grant the machine withdrew comes back denied after a new grant.
        let dialer = FakeDialer()
        var events: [MeshMachineEvent] = []
        let lock = NSLock()
        let transport = try forwardingTransport(dialer, events: { event in lock.withLock { events.append(event) } })
        defer { transport.shutdown() }
        dialer.holdForwarded(machineA)
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        writeAll(client, [1])
        XCTAssertTrue(eventually { dialer.forwardedWaiting == 1 })
        dialer.serve = { answer($0, with: grantResponse(guarded: false)) }
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertEqual(try transport.setForwarding(machineA, true).mode, .forwarding)
        dialer.failForwarded(machineA, with: MeshFailure.denied)
        dialer.releaseForwarded(machineA)
        XCTAssertTrue(eventually { transport.inFlight(machineA) == 0 })
        XCTAssertEqual(transport.listeners()[0].mode, .forwarding)
        XCTAssertEqual(lock.withLock { events.map(\.reason) }, ["guard_lost"])
    }

    func testADialThatFailsAcrossAFailedListenerKeepsItsConnectionUp() throws {
        for failure in [MeshFailure(code: "unavailable", message: "offline"), MeshFailure.denied] {
            let dialer = FakeDialer()
            let transport = try forwardingTransport(dialer)
            dialer.holdForwarded(machineA)
            let client = try connectLoopback(transport.listeners()[0].port)
            writeAll(client, [1])
            XCTAssertTrue(eventually { dialer.forwardedWaiting == 1 }, "the dial has begun")
            transport.failListenerForTests(machineA)
            dialer.failForwarded(machineA, with: failure)
            dialer.releaseForwarded(machineA)
            XCTAssertTrue(eventually { transport.inFlight(machineA) == 0 })
            setReceiveTimeout(client, milliseconds: 300)
            XCTAssertEqual(readBytes(client, count: 1).1, .timedOut, "\(failure.code): still up")
            _ = try transport.bind(machineA)
            setReceiveTimeout(client, milliseconds: 5000)
            XCTAssertEqual(readToEnd(client).1, .closed, "\(failure.code): binding again closes it")
            close(client)
            transport.shutdown()
        }
    }

    func testASessionAskedWhileUnboundGrantsNothingOnceBoundAgain() throws {
        // A session asked while the listener reads unbound (as during a bind that is still binding
        // it again) is answered once the listener is back: it was asked unbound, so it grants nothing.
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        let wrapper = try XCTUnwrap(transport.machineListenerForTests(machineA))
        XCTAssertNotNil(wrapper.failQuietlyForTests())
        // The old grant lapses first, so whatever grants afterwards is the late session alone.
        transport.invalidate(machineA)
        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        dialer.holdNext(machineA)
        let lateDone = DispatchSemaphore(value: 0)
        let late = try session(transport, machineA, 1, done: lateDone)
        XCTAssertTrue(eventually { dialer.waiting == 1 })
        // Bound again underneath, with nothing else lapsing: only the rule itself stands in the way.
        XCTAssertNotEqual(try wrapper.restore(), 0)
        dialer.releaseHeld(machineA)
        XCTAssertEqual(lateDone.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(late()?.failureCode, "cancelled")
        XCTAssertThrowsError(try transport.setForwarding(machineA, true)) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "no_guard")
        }
    }

    func testAForwardedDenialIsAnnouncedAfterForwardingStopped() throws {
        // A forwarded dial has no caller: its denial reaches the follower even if the listener
        // stopped forwarding while it was out.
        let dialer = FakeDialer()
        var events: [MeshMachineEvent] = []
        let lock = NSLock()
        let transport = try forwardingTransport(dialer, events: { event in lock.withLock { events.append(event) } })
        defer { transport.shutdown() }
        dialer.holdForwarded(machineA)
        let client = try connectLoopback(transport.listeners()[0].port)
        defer { close(client) }
        writeAll(client, [1])
        XCTAssertTrue(eventually { dialer.forwardedWaiting == 1 })
        _ = try transport.setForwarding(machineA, false)
        dialer.failForwarded(machineA, with: MeshFailure.denied)
        dialer.releaseForwarded(machineA)
        XCTAssertTrue(eventually { lock.withLock { events.map(\.reason) } == ["denied"] })
    }

    func testBindingAgainBeforeTheFailureIsHeardStillDropsTheGrant() throws {
        // The listener dies, but the transport hears of it only after the follower bound again.
        let dialer = FakeDialer()
        var events: [MeshMachineEvent] = []
        let lock = NSLock()
        let transport = try forwardingTransport(dialer, events: { event in lock.withLock { events.append(event) } })
        defer { transport.shutdown() }
        let wrapper = try XCTUnwrap(transport.machineListenerForTests(machineA))
        let (port, incarnation) = try XCTUnwrap(wrapper.failQuietlyForTests())
        let again = try transport.bind(machineA)
        XCTAssertEqual(again.mode, .refusing, "what was granted under the dead listener does not carry over")
        XCTAssertThrowsError(try transport.setForwarding(machineA, true)) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "no_guard")
        }
        // The held-back report arrives: it is for the listener already replaced.
        transport.unboundForTests(machineA, previousPort: port, incarnation: incarnation)
        XCTAssertTrue(lock.withLock { events.isEmpty })
        XCTAssertEqual(transport.listeners()[0].port, again.port)
    }

    func testNothingGrantsWhileUnbound() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        transport.failListenerForTests(machineA)
        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        XCTAssertEqual(exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").failureCode, "cancelled")
        // A session in flight across the bind grants nothing either.
        dialer.holdNext(machineA)
        let lateDone = DispatchSemaphore(value: 0)
        let late = try session(transport, machineA, 1, done: lateDone)
        XCTAssertTrue(eventually { dialer.waiting == 1 })
        _ = try transport.bind(machineA)
        dialer.releaseHeld(machineA)
        XCTAssertEqual(lateDone.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(late()?.failureCode, "cancelled")
        XCTAssertThrowsError(try transport.setForwarding(machineA, true)) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "no_guard")
        }
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertEqual(try transport.setForwarding(machineA, true).mode, .forwarding)
    }

    func testAnUnboundListenerWhosePortWasTakenMovesWhenBoundAgain() throws {
        let transport = MeshTransport(dialer: FakeDialer()) { _ in }
        defer { transport.shutdown() }
        let port = try transport.bind(machineA).port
        transport.failListenerForTests(machineA)
        // Another listener takes the port as soon as the failed one released it.
        let squatter = MeshListener(instanceId: machineB) { $0.cancel() }
        XCTAssertTrue(eventually { (try? squatter.bind(port: port)) == port })
        defer { squatter.cancel() }
        let moved = try transport.bind(machineA)
        XCTAssertNotEqual(moved.port, port)
        XCTAssertNotEqual(moved.port, 0)
    }

    func testAMalformedSessionAnswerWithdrawsTheGrant() throws {
        for raw in [
            "HTTP/1.1 200 OK\r\nContent-Length: x\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nContent-Length: 300000\r\n\r\n" + String(repeating: " ", count: 300_000)
        ] {
            let dialer = FakeDialer()
            var events: [MeshMachineEvent] = []
            let lock = NSLock()
            let transport = try forwardingTransport(dialer, events: { event in lock.withLock { events.append(event) } })
            dialer.serve = { answer($0, with: raw) }
            let code = exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").failureCode
            XCTAssertTrue(code == "protocol" || code == "too_large", String(describing: code))
            XCTAssertEqual(transport.listeners()[0].mode, .refusing, "an answer it cannot read carries no guard")
            XCTAssertEqual(lock.withLock { events.map(\.reason) }, ["guard_lost"])
            transport.shutdown()
        }
    }

    func testAnAnswerWithoutTheGuardLeavesNewerSessionsStanding() throws {
        // Session 1 comes back without the guard while session 2 is still out: 2 is
        // newer, so its guarded answer grants again.
        let dialer = FakeDialer()
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        _ = try transport.bind(machineA)
        let releaseSecond = DispatchSemaphore(value: 0)
        dialer.serve = { dial in
            if readRequest(dial.peer).hasSuffix("{\"n\":2}") {
                releaseSecond.wait()
                answer(dial, with: grantResponse(guarded: true), alreadyRead: true)
            } else {
                answer(dial, with: grantResponse(guarded: false), alreadyRead: true)
            }
        }
        dialer.hold(machineA)
        let firstDone = DispatchSemaphore(value: 0)
        let secondDone = DispatchSemaphore(value: 0)
        let first = try session(transport, machineA, 1, done: firstDone)
        let second = try session(transport, machineA, 2, done: secondDone)
        XCTAssertTrue(eventually { dialer.waiting == 2 }, "both are numbered and out")
        dialer.release(machineA, count: 2)
        XCTAssertEqual(firstDone.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(try first()?.get().status, 200)
        releaseSecond.signal()
        XCTAssertEqual(secondDone.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(try second()?.get().status, 200, "the newer answer still counts")
        XCTAssertEqual(try transport.setForwarding(machineA, true).mode, .forwarding)
    }

    func testDenialsFromBeforeAForgetRevokeNothingAfterIt() throws {
        // A forwarded dial and an exchange are both out when the machine is forgotten
        // and granted again in the same epoch; both then come back denied.
        let dialer = FakeDialer()
        var events: [MeshMachineEvent] = []
        let lock = NSLock()
        let transport = try forwardingTransport(dialer, events: { event in lock.withLock { events.append(event) } })
        defer { transport.shutdown() }
        dialer.holdForwarded(machineA)
        let early = try connectLoopback(transport.listeners()[0].port)
        defer { close(early) }
        writeAll(early, [1])
        XCTAssertTrue(eventually { dialer.forwardedWaiting == 1 }, "the dial has begun")
        dialer.holdNext(machineA)
        let staleDone = DispatchSemaphore(value: 0)
        let stale = ResultBox()
        transport.exchange(machineA, try MeshExchangeRequest(method: "GET", path: MeshExchangeRequest.updatePath, body: nil)) {
            stale.set($0)
            staleDone.signal()
        }
        XCTAssertTrue(eventually { dialer.waiting == 1 })
        transport.invalidate(machineA)
        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertEqual(try transport.setForwarding(machineA, true).mode, .forwarding)
        dialer.fail(machineA, with: MeshFailure.denied)
        dialer.releaseHeld(machineA)
        XCTAssertEqual(staleDone.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(stale.get()?.failureCode, "cancelled", "a stale denial is not this machine's word")
        dialer.failForwarded(machineA, with: MeshFailure.denied)
        dialer.releaseForwarded(machineA)
        XCTAssertTrue(eventually { transport.inFlight(machineA) == 0 })
        XCTAssertEqual(transport.listeners()[0].mode, .forwarding, "stale denials revoke nothing")
        XCTAssertTrue(lock.withLock { events.isEmpty })
        XCTAssertEqual(readToEnd(early).1, .closed)
    }

    func testNothingGrantsWhileAForgetIsPending() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer, machines: [machineA, machineB])
        defer { transport.shutdown() }
        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        transport.fence(machineA)
        XCTAssertEqual(transport.listeners().first { $0.instanceId == machineA }?.mode, .refusing)
        // The forget waits in the queue; the machine, still paired, answers a session with the guard.
        XCTAssertEqual(exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").failureCode, "cancelled")
        XCTAssertThrowsError(try transport.setForwarding(machineA, true)) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "no_guard")
        }
        XCTAssertEqual(try transport.setForwarding(machineB, true).mode, .forwarding, "only the forgotten machine")
        // A session asked while it was pending and answered after it ran grants nothing either.
        dialer.holdNext(machineA)
        let lateDone = DispatchSemaphore(value: 0)
        let late = try session(transport, machineA, 1, done: lateDone)
        XCTAssertTrue(eventually { dialer.waiting == 1 })
        transport.unfence(machineA)
        dialer.releaseHeld(machineA)
        XCTAssertEqual(lateDone.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(late()?.failureCode, "cancelled")
        XCTAssertThrowsError(try transport.setForwarding(machineA, true))
        // Only a session asked after it grants again.
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertEqual(try transport.setForwarding(machineA, true).mode, .forwarding)
    }

    func testAResetFencesEveryMachine() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer, machines: [machineA, machineB])
        defer { transport.shutdown() }
        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        transport.fence(nil)
        XCTAssertTrue(transport.listeners().allSatisfy { $0.mode == .refusing })
        XCTAssertEqual(exchange(transport, machineB, "POST", MeshExchangeRequest.sessionPath, "{}").failureCode, "cancelled")
        transport.unfence(nil)
        XCTAssertEqual(try exchange(transport, machineB, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertEqual(try transport.setForwarding(machineB, true).mode, .forwarding)
    }

    func testALateDialFromBeforeAForgetIsNeverAttached() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        dialer.holdForwarded(machineA)
        let early = try connectLoopback(transport.listeners()[0].port)
        defer { close(early) }
        writeAll(early, [1])
        XCTAssertTrue(eventually { dialer.forwardedWaiting == 1 }, "the dial has begun")
        transport.invalidate(machineA)
        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertEqual(try transport.setForwarding(machineA, true).mode, .forwarding)
        dialer.serve = nil
        dialer.releaseForwarded(machineA)
        XCTAssertTrue(eventually { transport.inFlight(machineA) == 0 })
        let late = try XCTUnwrap(dialer.dials.last { $0.forwarded })
        XCTAssertTrue(eventually { !isOpen(late.handed) }, "the late descriptor is closed, not bridged")
        XCTAssertEqual(readBytes(late.peer, count: 1).1, .closed)
        close(late.peer)
    }

    func testADeniedDialClosesTheOtherConnectionsWithoutWaitingForItsClient() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        let bridged = DispatchSemaphore(value: 0)
        dialer.serve = { dial in
            _ = readBytes(dial.peer, count: 1)
            bridged.signal()
            _ = readToEnd(dial.peer)
            close(dial.peer)
        }
        let other = try connectLoopback(transport.listeners()[0].port)
        defer { close(other) }
        writeAll(other, [1])
        // Bridged before any dial is denied.
        XCTAssertEqual(bridged.wait(timeout: .now() + 5), .success)
        dialer.failForwarded(machineA, with: MeshFailure.denied)
        // This client sends and then neither reads nor closes: its answer waits for it.
        let denied = try connectLoopback(transport.listeners()[0].port)
        defer { close(denied) }
        writeAll(denied, [2])
        let started = Date()
        XCTAssertEqual(readToEnd(other).1, .closed)
        XCTAssertLessThan(Date().timeIntervalSince(started), 0.4, "closed before the denied one's answer drains")
        let reply = utf8(readToEnd(denied).0)
        XCTAssertTrue(reply.hasPrefix("HTTP/1.1 403 "), reply)
    }

    func testAForegroundCommitsOnlyFromTheEpochItWasAskedIn() throws {
        let transport = MeshTransport(dialer: FakeDialer()) { _ in }
        defer { transport.shutdown() }
        XCTAssertFalse(transport.foregroundWouldCommit(requestedAt: transport.currentEpoch), "already in the foreground")
        transport.enterBackground()
        let asked = transport.currentEpoch
        XCTAssertTrue(transport.foregroundWouldCommit(requestedAt: asked))
        XCTAssertFalse(transport.foregroundWouldCommit(requestedAt: asked - 1))
        transport.enterBackground()
        XCTAssertFalse(transport.foregroundWouldCommit(requestedAt: asked), "a background came since")
    }

    func testLifecycleAnnouncementsNeverGoBack() {
        let gate = MeshEpochGate()
        var sent: [UInt64] = []
        for epoch: UInt64 in [2, 3, 3, 1, 5, 4] { gate.send(epoch) { sent.append(epoch) } }
        XCTAssertEqual(sent, [2, 3, 5])
    }

    func testOneSlowMachineNeverHoldsUpAnother() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer, machines: [machineA, machineB])
        defer { transport.shutdown() }
        dialer.hold(machineA)
        dialer.serve = { dial in
            if dial.forwarded {
                _ = readBytes(dial.peer, count: 4)
                writeAll(dial.peer, Array("pong".utf8))
                close(dial.peer)
            } else {
                answer(dial, with: grantResponse(guarded: true))
            }
        }
        let ports = Dictionary(uniqueKeysWithValues: transport.listeners().map { ($0.instanceId, $0.port) })
        // A's connections and exchange wait on its dial.
        let portA = try XCTUnwrap(ports[machineA])
        let stuck = try (0..<3).map { _ in try connectLoopback(portA) }
        defer { stuck.forEach { close($0) } }
        var stuckExchange: Result<MeshExchangeResponse, MeshFailure>?
        let stuckDone = DispatchSemaphore(value: 0)
        transport.exchange(machineA, try MeshExchangeRequest(method: "GET", path: MeshExchangeRequest.descriptorPath, body: nil)) {
            stuckExchange = $0
            stuckDone.signal()
        }
        XCTAssertTrue(eventually { transport.inFlight(machineA) == 4 })

        // B forwards and exchanges at once.
        let started = Date()
        let client = try connectLoopback(try XCTUnwrap(ports[machineB]))
        defer { close(client) }
        writeAll(client, Array("ping".utf8))
        XCTAssertEqual(utf8(readToEnd(client).0), "pong")
        XCTAssertEqual(try exchange(transport, machineB, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        XCTAssertLessThan(Date().timeIntervalSince(started), 2)
        XCTAssertEqual(transport.inFlight(machineA), 4, "A is still waiting")

        dialer.release(machineA, count: 4)
        XCTAssertEqual(stuckDone.wait(timeout: .now() + 5), .success)
        _ = stuckExchange
    }

    func testAMachineAtItsLimitRefusesMoreWork() throws {
        let dialer = FakeDialer()
        var options = MeshTransport.Options()
        options.controlLaneLimit = 2
        let transport = MeshTransport(dialer: dialer, options: options) { _ in }
        defer { transport.shutdown() }
        _ = try transport.bind(machineA)
        _ = try transport.bind(machineB)
        dialer.hold(machineA)
        var results: [Result<Void, MeshFailure>] = []
        let lock = NSLock()
        for _ in 0..<3 {
            transport.waitReady(machineA, timeoutMs: 1000) { result in lock.withLock { results.append(result) } }
        }
        XCTAssertTrue(eventually { lock.withLock { results.count } == 1 })
        XCTAssertEqual(lock.withLock { results.first?.failureCode }, "busy")
        let other = DispatchSemaphore(value: 0)
        transport.waitReady(machineB, timeoutMs: 1000) { result in
            if case .success = result { other.signal() }
        }
        XCTAssertEqual(other.wait(timeout: .now() + 2), .success, "another machine is not affected")
        dialer.release(machineA, count: 2)
        XCTAssertTrue(eventually { lock.withLock { results.count } == 3 })
    }

    func testRebindKeepsThePortAndAnswers() throws {
        let dialer = FakeDialer()
        let transport = try forwardingTransport(dialer)
        defer { transport.shutdown() }
        dialer.serve = { dial in
            _ = readBytes(dial.peer, count: 1)
            writeAll(dial.peer, [2])
            close(dial.peer)
        }
        let port = transport.listeners()[0].port
        // A connection the listener side closed first leaves TIME_WAIT behind on that port.
        let first = try connectLoopback(port)
        writeAll(first, [1])
        XCTAssertEqual(readToEnd(first).0, [2])
        close(first)

        transport.enterBackground()
        let (epoch, listeners) = try XCTUnwrap(transport.enterForeground(rebind: true, requestedAt: transport.currentEpoch))
        XCTAssertGreaterThan(epoch, 1)
        XCTAssertEqual(listeners.count, 1)
        XCTAssertEqual(listeners[0].port, port, "the listener is bound again on the same port")
        XCTAssertNil(listeners[0].previousPort)
        XCTAssertEqual(listeners[0].mode, .refusing, "it refuses until a fresh grant")

        let refused = try connectLoopback(port)
        XCTAssertEqual(readToEnd(refused).1, .closed)
        close(refused)

        dialer.serve = { answer($0, with: grantResponse(guarded: true)) }
        XCTAssertEqual(try exchange(transport, machineA, "POST", MeshExchangeRequest.sessionPath, "{}").get().status, 200)
        _ = try transport.setForwarding(machineA, true)
        dialer.serve = { dial in
            _ = readBytes(dial.peer, count: 1)
            writeAll(dial.peer, [3])
            close(dial.peer)
        }
        let again = try connectLoopback(port)
        defer { close(again) }
        writeAll(again, [1])
        XCTAssertEqual(readToEnd(again).0, [3], "the rebound listener answers")
    }

    func testRebindMovesToANewPortWhenItsOwnIsTaken() throws {
        let transport = MeshTransport(dialer: FakeDialer()) { _ in }
        defer { transport.shutdown() }
        let port = try transport.bind(machineA).port
        transport.enterBackground()
        // The listener's port is released, and something else takes it before the rebind.
        transport.machineListenerForTests(machineA)?.cancel()
        let squatter = MeshListener(instanceId: machineB) { $0.cancel() }
        XCTAssertEqual(try squatter.bind(port: port), port)
        defer { squatter.cancel() }
        let (_, listeners) = try XCTUnwrap(transport.enterForeground(rebind: true, requestedAt: transport.currentEpoch))
        XCTAssertEqual(listeners.count, 1)
        XCTAssertNotEqual(listeners[0].port, port)
        XCTAssertNotEqual(listeners[0].port, 0)
        XCTAssertEqual(listeners[0].previousPort, port, "a moved listener reports the port it left")
        let refused = try connectLoopback(listeners[0].port)
        XCTAssertEqual(readToEnd(refused).1, .closed)
        close(refused)
    }

    func testAMoveAForegroundCouldNotReportIsReportedByTheNext() throws {
        let transport = MeshTransport(dialer: FakeDialer()) { _ in }
        defer { transport.shutdown() }
        let port = try transport.bind(machineA).port
        transport.enterBackground()
        transport.machineListenerForTests(machineA)?.cancel()
        let squatter = MeshListener(instanceId: machineB) { $0.cancel() }
        XCTAssertEqual(try squatter.bind(port: port), port)
        // A background comes while the listener is being moved: that foreground does not commit.
        transport.afterRebindForTests = { _ in transport.enterBackground() }
        XCTAssertNil(transport.enterForeground(rebind: true, requestedAt: transport.currentEpoch))
        transport.afterRebindForTests = nil
        squatter.cancel()
        let (_, listeners) = try XCTUnwrap(transport.enterForeground(rebind: true, requestedAt: transport.currentEpoch))
        XCTAssertNotEqual(listeners[0].port, port)
        XCTAssertEqual(listeners[0].previousPort, port, "the next foreground reports the port JavaScript knows")
        transport.enterBackground()
        let (_, after) = try XCTUnwrap(transport.enterForeground(rebind: true, requestedAt: transport.currentEpoch))
        XCTAssertNil(after[0].previousPort, "a move is reported once")
    }

    func testABindAfterAnUnreportedMoveClearsIt() throws {
        let transport = MeshTransport(dialer: FakeDialer()) { _ in }
        defer { transport.shutdown() }
        let port = try transport.bind(machineA).port
        transport.enterBackground()
        transport.machineListenerForTests(machineA)?.cancel()
        let squatter = MeshListener(instanceId: machineB) { $0.cancel() }
        XCTAssertEqual(try squatter.bind(port: port), port)
        transport.afterRebindForTests = { _ in transport.enterBackground() }
        XCTAssertNil(transport.enterForeground(rebind: true, requestedAt: transport.currentEpoch))
        transport.afterRebindForTests = nil
        squatter.cancel()
        // The follower binds meanwhile, and so reads where the listener is now.
        XCTAssertNotEqual(try transport.bind(machineA).port, port)
        let (_, listeners) = try XCTUnwrap(transport.enterForeground(rebind: true, requestedAt: transport.currentEpoch))
        XCTAssertNil(listeners[0].previousPort, "a move already read is not reported again")
    }

    func testACancelledListenerReadsUnbound() throws {
        let listener = MeshListener(instanceId: machineA) { $0.cancel() }
        let port = try listener.bind(port: 0)
        listener.cancel()
        XCTAssertEqual(listener.port, 0)
        XCTAssertEqual(listener.lastBoundPort, port)
    }

    func testAListenerThatFailsInTheBackgroundIsNotReportedThen() throws {
        var events: [MeshMachineEvent] = []
        let lock = NSLock()
        let transport = MeshTransport(dialer: FakeDialer()) { event in lock.withLock { events.append(event) } }
        defer { transport.shutdown() }
        _ = try transport.bind(machineA)
        transport.enterBackground()
        transport.failListenerForTests(machineA)
        XCTAssertEqual(transport.listeners()[0].port, 0)
        XCTAssertEqual(transport.listeners()[0].mode, .refusing)
        XCTAssertTrue(lock.withLock { events.isEmpty }, "nobody acts on it in the background")
        let (_, listeners) = try XCTUnwrap(transport.enterForeground(rebind: true, requestedAt: transport.currentEpoch))
        XCTAssertNotEqual(listeners[0].port, 0, "the foreground binds it again")
    }
}

extension Result {
    var failureCode: String? {
        if case .failure(let error) = self { return (error as? MeshFailure)?.code }
        return nil
    }
}
