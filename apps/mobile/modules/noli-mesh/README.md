# noli-mesh

The phone's Noli Mesh: Mesh Core's controller-only node, linked through its mobile C ABI, and one loopback listener per paired machine. Plan: `.noli-port/PORT-PLAN.md` §5 and §6.

## Mesh Core

The node comes from Mesh Core's published mobile packages, pinned by `mesh-core.lock.json` and verified by Mesh Core's own reference consumer (`scripts/vendor/noli-mesh-core/`). `pod install` and the Android build refuse to run until it is fetched:

```sh
node apps/mobile/modules/noli-mesh/scripts/mesh-core.mts fetch ios android
```

This needs `python3`. The package lands in `vendor/mesh-core/<platform>`, which git ignores.

The module needs `mobile_c_abi` 2 exactly, for the forwarded dial (`noli_mesh_dial_forwarded`). The lock, `pod install` (from the header), the Android build (the JNI shim) and `ios-tests.sh` each refuse any other, and at launch the node refuses a library whose ABI differs from its header (`abi_mismatch`).

## What JavaScript gets

- `NoliMesh`: the node. `start`, `enable`, `login` and `disconnect`; discovery and pairing; `forget`, `reset`, `acknowledgeStateReset` and `discardProtectedState`; the status stream (`subscribe`, `useMeshStatus`).
- `NoliMeshMachines`: the loopback route to each paired machine.
  - `bind(instanceId)` binds the machine's listener on `127.0.0.1`, once per process. It starts **refusing**, and closes every connection at once.
  - `exchange(instanceId, request)` makes one request over an unforwarded dial. Native code allows only `POST /api/mesh/session`, `GET` and `POST /api/mesh/update`, and `GET /.well-known/noli/environment`, because that stream carries the phone's identity.
  - `setForwarding(instanceId, true)` lets the listener **forward**: each accepted connection gets one forwarded dial. Native code refuses it unless all of these hold:
    - the app is in the foreground;
    - the linked Mesh Core has the forwarded dial;
    - since the app last came to the foreground, the machine answered `POST /api/mesh/session` with 200 and `forwardedGuard: true`.

    Native code checks the guard only. A shared protocol version (§5.2) is the follower's to check: on version skew it calls `setForwarding(false)` itself.

  - `onMachineChanged` reports what the transport did on its own: the machine denied this phone (`denied`), it answered a session without the guard or with an answer it could not read (`guard_lost`), or, on iOS, a listener failed while bound (`unbound`: it refuses on port 0, with `previousPort`, until the follower calls `bind` again). Nothing is rebound behind the follower's back.
    - A session stream that drops before an answer also rejects with `protocol` and sends `guard_lost`. That fails closed: the follower retries the session, and it doesn't read the drop as version skew.
    - Machine events are hints about what the transport already did, and they reach JavaScript asynchronously. The follower acts on a session answer: after `denied` it confirms with a session exchange, which rejects with `denied` while the phone is really refused. A late event from before a Forget and re-pair then costs one session, never a working machine.
    - After `unbound`, the machine's open connections stay up: the module closes them only when the follower binds again (or calls `setForwarding(false)`), so they never drop before it has suspended the registration and client-runtime never reconnects to the port the listener gave up. A request the app starts before the follower handles the event can still reach that port: events reach JavaScript asynchronously.
  - `onLifecycle` reports two phases:
    - `background`: every listener refuses, its connections close, and work in flight is abandoned. Android hears the stop from `ProcessLifecycleOwner`, about 0.7 s after the last activity stops;
    - `foreground`: the node resumed and every listener was bound again on its port (iOS). Each machine then needs `waitReady`, a fresh session, and `setForwarding(true)`. Its listing is the current state: it replaces an earlier `unbound`, since a listener left unbound is bound again on resume. A listener that moved carries the port JavaScript last heard as `previousPort`, even when the foreground that moved it was cut short by a background.
    - Both platforms watch the app from the module's creation on, and `lifecycle()` reads where it is now. On iOS, a listener that fails in the background is not reported then: the next foreground binds it again.
  - `listenerUrls(port)` gives `http://127.0.0.1:<port>` and `ws://127.0.0.1:<port>`.
- `NoliMeshNetwork`: device network changes the node was told about.

## Threads

The serial worker runs the lifecycle and control calls: open, enable, suspend, resume, forget, reset, discovery and pairing.

Waits, exchanges and dials run on threads of their own machine (`MeshLanes`). A slow machine never holds up another one, or a background suspend.

Forwarded dials and the follower's own calls have separate budgets per machine: at most 16 dials, and 8 waits and exchanges. Another app can open a listener's port often enough to fill the dial lanes, but never the session refresh that would notice a lost guard. The follower's own waits share its 8 lanes with its exchanges, and a wait can hold one for up to about 62 s, so the follower keeps at most one wait per machine.

## The forwarder

Each accepted connection is bridged to one forwarded Mesh stream, at most one 32 KiB chunk per direction at a time. A side that stops reading stops the other side.

A Mesh stream carries no half-close, so the forwarder handles each end this way:

- **The TCP client half-closes:** the forwarder keeps reading the stream until it ends, then closes both.
- **The stream ends first:** what was read reaches TCP, then TCP gets its FIN.
- **The machine stops reading mid-upload** (it answered early, with a 401 or a 413): the forwarder stops sending, keeps reading the stream so the answer reaches TCP, then reads what the client still sends, briefly, before it closes, as after a 403.

Each dialled descriptor is closed exactly once. A dial that completes after the app went to the background is closed at once.

## Tests

- **Transport** (listener, forwarder, exchange, lanes, epochs, the guard rule):
  - Swift, on a Mac: `swift test --package-path apps/mobile/modules/noli-mesh/ios/Transport`.
  - Kotlin, on the JVM: the module's `src/test`.
- **iOS, hosted on a simulator against the real Mesh Core library, without Expo or the app.** Run `apps/mobile/modules/noli-mesh/scripts/ios-tests.sh <simulator UDID>`, which needs XcodeGen. It runs the runtime tests (`ios/Tests`) and the transport tests.
- **Android, instrumented on an emulator against the real library:** `src/androidTest`. These include the transport over real AF_UNIX socketpairs.
- **JavaScript:** `src/*.test.ts` and `scripts/mesh-core.test.ts`, in the app's Vitest `unit` project.
