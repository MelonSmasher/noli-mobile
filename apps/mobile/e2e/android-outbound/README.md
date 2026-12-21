# Android dynamic outbound gate

The privacy promise's proof on Android (PORT-PLAN.md §10.1 and §10.2): a scripted session on a fresh install of the production release, captured on the emulator. The gate fails unless the app reaches only what `.noli-port/outbound-allowed.json` lists for each phase. It is one of the manual promotion gates (`ci.yml`, `manual-gates`).

## The session

| Phase      | Steps                                                                                                                                               | The app may reach                                                                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `launch`   | A fresh install launched to Welcome, idle for two minutes.                                                                                          | Nothing. No telemetry, no update check, no crash reporting.                                                                                          |
| `firstrun` | First run to Tailscale's sign-in page in the system browser, no sign-in. Then Noli Mesh is turned off, the browser stopped, and the first run left. | `controlplane.tailscale.com` over TCP, and NAT-PMP's port mapping requests to the local router (below). The browser must load `login.tailscale.com`. |
| `radio`    | Settings › Labs › Radio on, a preset played live for 40 s, a station search, stop.                                                                  | The radio hosts the app contacts (`RADIO_CONTACTED_HOSTS`), over TCP.                                                                                |
| `openvsx`  | Settings › Appearance › Open VSX: a search, one theme installed.                                                                                    | `open-vsx.org` and `openvsx.eclipsecontent.org`, over TCP.                                                                                           |
| `browse`   | Theme and color scheme picks, six Settings pages, the new-chat flow's project search.                                                               | Nothing.                                                                                                                                             |
| `mesh`     | Noli Mesh turned back on from Settings, idle for a minute, then the app stopped.                                                                    | `controlplane.tailscale.com` over TCP, and the same port mapping requests.                                                                           |

`scripts/lib/outbound-allowlist.ts` pins this policy: the phases, their minimum length, what the app must receive in each, and the only hosts, all over TCP. The iOS gate ([`../ios-outbound`](../ios-outbound/README.md)) judges the same list; only its minimums differ, pinned per platform. On both, `firstrun` and `mesh` also need a completed exchange with `controlplane.tailscale.com`: a connection over tcp/80 or tcp/443 that got bytes back. The JSON can document and tighten it, but not weaken it. The static gate (`pnpm check:outbound`) checks the allowlist against it on every pull request.

The radio and Open VSX host lists live in `scripts/lib/outbound-hosts.ts`. The allowlist lists only the radio hosts the app contacts; the homepages and artist profiles it links to open in the browser on a tap.

**Mesh Core port mapping to the local router.** Before any sign-in, Mesh Core's portmapper sends NAT-PMP requests to the default gateway (UDP 5351): External Address, then Map UDP. The gate allows exactly those two requests, to that port, in `firstrun` and `mesh` only, and always lists them in its report. Anything else to the gateway fails it, such as UPnP SSDP, PCP or another port. The requests stay on the local network. This is settled: Mesh Core keeps Tailscale's standard port mapping, which helps direct paths on home Wi-Fi, and `docs/privacy.md` describes it.

## Running it

You need:

- Linux, with `ss` (iproute2);
- the Android SDK emulator, and a dedicated, freshly created x86_64 `google_apis` AVD, which `adb root` works on:
  - API 30 or later, where `eth0` is the mobile-data link;
  - a 1080×2400 screen, since the swipes use fixed coordinates;
  - Chrome installed;
  - no proxy or Private DNS host set in the AVD, as read-only boots keep the AVD's own settings;
- `tshark`;
- Node with TypeScript type stripping (the repository's Node);
- the production release APK (`APP_VARIANT=production`, `assembleRelease`). A throwaway key is fine.

```sh
node apps/mobile/e2e/android-outbound/run.mts --apk <app-release.apk> --avd <name> [--port 5556] [--out <dir>]
```

The script only ever drives the emulator it starts:

- It refuses a port that adb already lists or that something already holds.
- It stops if its emulator exits while booting.
- It checks that the process holding the console port is its own before it touches the device.
- On failure, or on Ctrl-C, it stops only that emulator.

Once booted, it:

1. Turns animations off, Wi-Fi off and Private DNS off. The capture sees only the mobile-data link; Wi-Fi goes through netsim, uncaptured.
2. Makes the install fresh.
3. Rejects any of the app's packets that would leave by another interface.
4. Walks the phases.
5. Checks the setup still held, stops its emulator, and judges the capture.

It writes the capture, a screenshot per phase, the iptables counters and `session-report.md` to `--out`, and exits 1 on any failure, or 3 when it passed but lookups await review (below). The run takes about 13 minutes.

To judge a capture again:

```sh
node apps/mobile/e2e/android-outbound/analyze.mts <session.pcap>
```

## How traffic is attributed

Inside the guest, iptables marks every packet by the UID that sent it:

- the app's with DSCP 46;
- the browser's with 34;
- the shell's control pings with 10.

The host-side capture then tells them, and Android itself, apart. The control pings go to documentation addresses over IPv4 and IPv6 before the first phase and in the last. A capture without both, at both ends, fails: the marks might not have reached it.

Each phase starts with a lookup of `noli-gate-phase-<name>.invalid`, a name reserved never to resolve (RFC 6761). So the capture carries its own phase boundaries, whatever clock the emulator stamps it with.

- **Every packet the app marks is judged,** to any address: the gateway, multicast, ICMP and its own lookups included.
- **A connection is named by the TLS server name or HTTP Host it sends.** These are taken as sent, so a connection that fronts an allowed name to another address would pass; the gate guards against an app or SDK reaching out, not one disguising where it goes.
- **Lookups through Android's resolver carry netd's UID, not the app's.** So without a name of its own, a connection is named by the lookups of the last ten minutes whose answers held its address, and if it carried data, every such name must be listed. A lookup the app sends itself (as Mesh Core's own resolver might) carries the app's UID and is judged like any connection.
- **A connection belongs to the phase it opened in.** Once that phase ends, it may only close. The app may send one small TLS record next to its FIN or RST and nothing else: a single record that may be a close_notify (a TLS 1.2 alert, or a TLS 1.3 record, whose type is encrypted), never cleartext or two records in one packet. The server may finish a late reply in a 5 s grace, then send at most 4 KB more over all later phases. Anything beyond that fails, unless the later phase would allow the connection too. Three things can fail it harmlessly, so a failure of any of these shapes deserves a look first: a TCP retransmission past the phase, which counts as data; a server's HTTP/2 PING on an idle connection, whose answer does too; and an HTTP/2 client's GOAWAY sent as its own record before the close_notify.
- **The guest is 10.0.2.15, and over IPv6 the address its control pings came from and any other address on its prefix that sent marked packets.** The router is the gateway and its IPv6 addresses: the app may send it only the listed NAT-PMP requests, whatever name it gives.

## What fails the gate

- The app opens a connection, in any phase, to a host not listed for that phase, or over a transport not listed for that host. Any UDP fails today, bar the port mapping requests above.
- The app opens a connection nothing names, such as STUN or DERP to a bare address. Or its connection's address also answered for a host that isn't listed.
- A connection keeps carrying data into a phase that doesn't list it.
- The app sends ICMP or any other protocol, looks up an unlisted name, or asks a resolver other than the device's. Its lookups count as DNS only on port 53: a DNS-shaped packet on any other port is judged as traffic.
- The app reaches out outside every phase.
- A phase ends too soon, or the app doesn't receive enough in it, from hosts listed for it, to have done its work.
- The browser never loads the sign-in page: the session waits for its address with Chrome's "Connection is secure", and the capture must show at least 64 KB from it in the phase, far more than a handshake or an error page. Or the browser opens a connection in any other phase, which means something sent it there.
- The control's marks are missing.
- The capture is empty, a row of it can't be read, or its phases don't match the allowlist's.
- Any part of the setup breaks:
  - Wi-Fi comes back on;
  - the route leaves `eth0`;
  - the app's marks are gone, or marked none of its packets;
  - the app tries another interface.

**Reported, not judged:**

- the browser's own traffic in the sign-in phase, since a fresh Chrome profile reaches Google's services;
- Android's traffic.

**Review by hand:** lookups that nothing reached carry no UID. The report lists them per phase. When any not listed for their phase fall outside `firstrun` (where the browser's own lookups would bury them), its verdict reads **Passed, pending review** and names them: before ticking the gate, check that each is Android's own. Once a person has, the name can join the allowlist's `reviewed` list, with why and when, pinned in `scripts/lib/outbound-allowlist.ts`. It then reports as reviewed, not the app's, rather than pending. No phase lists it, so the app connecting to it, or looking it up with its own marking (its own DNS client), still fails. A lookup through Android's resolver can't be told apart, which is what the review settled.

**Not judged at all:** traffic the app could cause through another UID, such as DownloadManager or Play services, beyond the browser.

## Out of scope, by design

- **After a real sign-in,** Tailscale also reaches DERP relays (`derp*.tailscale.com`), STUN and peers. The session stops before sign-in, so none of that is here. The privacy doc's Tailscale section covers it.
- **A hand-built DNS question whose single label spells a listed name** (`stream.nightride.fm` as one 19-byte label) reads as that name: tshark shows both alike. It sends nothing a listed lookup wouldn't, and resolvers answer it with NXDOMAIN. Every question of a message is judged. A `|` inside a name can't fake extra names, because names are cut by their lengths and must add up to the header's question count. A malformed DNS message on port 53 is unreadable and fails the gate.
- **The composer can't be reached without a paired machine.** On Android, Chats has no compose button without one, and `noli://new` stops at choosing a project. The `browse` phase covers that screen's project search instead. The composer path is checked in the S3 session, with a machine.
