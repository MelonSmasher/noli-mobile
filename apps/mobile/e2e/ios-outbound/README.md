# iOS dynamic outbound gate

The privacy promise's proof on iOS (PORT-PLAN.md §10.2), the iOS Simulator half of the gate the Android emulator runs ([`../android-outbound`](../android-outbound/README.md)). A scripted session on a fresh install of the production Release build is captured on the Mac. The gate fails unless the app reaches only what the allowlist lists for each phase. It is one of the manual promotion gates (`ci.yml`, `manual-gates`). Before a release, a person also runs it once on a device (below).

## The session

The same phases as Android's, walked with Maestro (`flows/`):

| Phase      | Steps                                                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `launch`   | A fresh install launched to Welcome, idle for two minutes.                                                                         |
| `firstrun` | First run to Tailscale's sign-in page in Safari, no sign-in. Then Noli Mesh is turned off, Safari stopped, and the first run left. |
| `radio`    | Settings › Labs › Radio on, a preset played live for 40 s, a station search, stop.                                                 |
| `openvsx`  | Settings › Appearance › Open VSX: a search, one theme installed.                                                                   |
| `browse`   | Theme and color scheme picks, six Settings pages, the new-chat flow's project search.                                              |
| `mesh`     | Noli Mesh turned back on from Settings, idle for a minute, then the app stopped.                                                   |

The app may reach what [`.noli-port/outbound-allowed.json`](../../../../.noli-port/outbound-allowed.json) lists for each phase: the same list as Android's, so the two can't drift. Only the minimums differ, pinned per platform in `scripts/lib/outbound-allowlist.ts`. On iOS, Mesh Core can reuse what it fetched before, and receive under a kilobyte when Mesh comes back on, so `firstrun` and `mesh` need 500 bytes in, and, on both platforms, a completed exchange with `controlplane.tailscale.com`: a connection over tcp/80 or tcp/443 that got bytes back.

## Running it

On the Mac, you need:

- Xcode 27 with the iOS 27.0 simulator runtime, Maestro, `dig`, and Homebrew's `tshark` (`/opt/homebrew/bin/tshark`);
- the scoped root wrapper, `/usr/local/sbin/noli-pktap-capture`, and a sudoers rule that lets your user run it, and only it, without a password. It runs one fixed command, `tcpdump -i pktap,all -P -n -U -B 131072 -s 4096 -w /private/var/noli-pktap/<name>.pcapng`, with `start`, `stop`, `status` and `clean`, and stops by itself after an hour. The large buffer keeps the kernel from dropping packets while the whole Mac is busy. 4 KB per packet keeps what the gate reads in nearly every case. Byte counts come from the headers, which truncation never changes. What 4 KB could cut (a very large TLS hello or HTTP header, a DNS answer near 4 KB) only ever fails the gate: a connection that sent data with no name of its own fails, and a lost answer only removes names. A per-process capture needs root; nothing else here does;
- a production Release build for the simulator, as `ci.yml`'s `build-ios-simulator` makes it: `APP_VARIANT=production`, then `xcodebuild build -workspace ios/Noli.xcworkspace -scheme Noli -configuration Release -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGN_IDENTITY=- ARCHS=arm64`. Signed ad hoc, so the app has Keychain access.

Then, from a checkout:

```sh
node apps/mobile/e2e/ios-outbound/run.mts --app <Release-iphonesimulator/Noli.app> [--out <dir>]
```

It takes about fifteen minutes and writes the report, a screenshot per phase, Maestro's output, `processes.json` and `network.json` to `--out`. It exits 1 on any failure. `processes.json` holds simulator paths, which name the Mac's user, and `network.json` the Mac's addresses: keep both on the Mac, and never attach them to a pull request. A failing report can name the Mac's LAN address or gateway too (the app sending to the Mac itself, or to its router): trim those before quoting it.

It refuses to run if the Mac uses a system proxy (`scutil --proxy`: HTTP, HTTPS, SOCKS or a PAC file). The app's traffic would then go through a local process the gate can't follow.

The same holds for a proxy `scutil` can't see. Turn these off for the run:

- a Network Extension app proxy or transparent proxy;
- iCloud Private Relay.

A packet-tunnel VPN is fine: the app's packets still name it.

The gate can't detect such a proxy itself. In every phase where the app must show traffic, its byte floors and exchanges then fail closed, because the app's traffic vanishes. In `launch` and `browse`, it would go unseen.

The session owns what it makes, and only that:

- It creates a simulator of its own, and shuts it down and deletes it at the end, also on failure or Ctrl-C.
- It captures under a name of its own, judges the capture on the Mac, and deletes it straight after (`clean`), pass or fail. The capture holds all of the Mac's traffic, so it never leaves the Mac or outlives its judgement.
- `--keep-capture` keeps the capture for debugging, in the wrapper's root-owned directory, readable only by your user: clean it by hand as soon as you're done.

## How traffic is attributed

Simulator apps are processes of the Mac, on the Mac's own network stack. PKTAP names each packet's process (`frame.darwin.process_info`: PID, name, and the PID it acts for).

- **The simulator's processes.** Every half second, the run lists every descendant of the simulator's `launchd_sim`.
  - **Window:** each process is kept from its start (`ps`'s elapsed time) to the first look that finds it gone. A packet counts as a process's only within that window, give or take five seconds, so a PID the Mac reuses later is not taken for it.
  - **Non-blocking:** every command the session runs (Maestro, `simctl`) runs without blocking the watcher.
  - **Gaps:** these fail the run:
    - a gap of more than four seconds between two looks, including the last stretch before the capture stops;
    - a look that can't find `launchd_sim`;
    - any launch of the app that no sighting of its own executable covered.
- **The app** is `Noli.app`'s executable, and anything it spawns or that runs for it:
  - **Its launchd domain:** any process in that domain, such as its web views' WebKit networking or an extension. The simulator's `launchctl procinfo` names that domain (`pid/<app>`).
  - **Unread owner:** a service is recorded the moment a look sees it, as unknown, which is judged as the app's. Its owner is read in the background, and it becomes another's only if `launchctl` names an owner's domain. It stays the app's if that never succeeds (five tries), or if the service exits first. The capture starts only once the simulator's own services are all read.
  - **On its behalf:** a packet another process sends for the app, such as `nsurlsessiond`, names the app as the process it acts for, and counts as the app's too.
- **The browser** is MobileSafari, and any process in its domain (its WebKit networking).
- **The rest of the simulator** is reported as system traffic, but not judged.
- **Connections.** The capture is read in two passes. The first finds every connection a simulator process touched. The second reads every packet on those connections, whatever process the packet names, so a packet that names none, the kernel's, or (on TCP) an unlisted one takes its connection's party. Where the app and another process both claim a connection, the app's claim wins.
- **The Mac's own traffic** is dropped as the capture is read: nothing it sends is kept, so no report shows it.
- **Proof the capture names processes:** the runner pings documentation addresses over IPv4 and IPv6 at the start and the end, and the capture must name `ping` and `ping6` as their senders.
- **Phase boundaries:** each phase starts with a `dig` of `noli-gate-phase-<name>.invalid` to the Mac's resolver, as on Android.

The judgement is Android's ([`../android-outbound/outbound.mts`](../android-outbound/outbound.mts)), on the Mac's network: its addresses, its resolvers (`scutil --dns`) and its default gateway. Everything in Android's "What fails the gate" holds here too.

**What differs from Android:**

- **No lookup review, and no naming by lookup where it matters.** Lookups go through `mDNSResponder`, which carries no PID of the app's, and on the Mac they mix with all of the Mac's own.
  - **No review:** lookups nothing reached say nothing about the app, and are not listed.
  - **Naming:** a connection that carried data must name itself, by its TLS server name or HTTP Host. A connection that carried none takes only names the allowlist lists word for word (a wildcard entry never names one), so no name the Mac looked up shows in a report.
  - **Its own lookups:** the app's own lookups, to a resolver on the Mac (a VPN's), are judged like any.
- **The app may not talk to the Mac itself,** over any protocol: a local proxy or forwarder would carry its traffic where the gate can't follow, so it fails the gate. The only exception is its lookups to a resolver on the Mac on port 53. A DNS-shaped packet on any other port, there or anywhere, is judged as traffic.
- **The app is stopped at each phase's end.** URLSession answers a server's close of an idle HTTP/2 connection with a GOAWAY and a close_notify: two records, where the gate allows one, at whatever moment the server picks. So the session sends the app to the background inside each phase, then stops it, and launches it again in the next. What it does on leaving runs in the phase. Nothing pooled crosses a phase, the kernel closes the sockets with no record at all, and each phase starts the app cold. Android's check on connections kept across phases has nothing to catch here, by construction. No app process lives longer than a phase, so a long timer (a delayed flush, say) never fires here: that is left to Android's session, which keeps one process throughout, and to the device run.
- **The network is the Mac's.** If the Mac runs a VPN, the app's traffic goes through it, and is still judged by process. Its port mapping requests go to the Mac's default gateway.

## Limits

- **Packets the capture drops.** tcpdump reports how many the kernel dropped, and any at all fails the run: a dropped packet could be a whole short connection of the app's.
- **A process seen too briefly.** A simulator process that starts and exits between two looks, half a second apart, is never listed. Its packets count as the Mac's, and are dropped, unless it acts for the app (its packets then name the app). The app itself, Safari and their WebKit processes live far longer.
- **A connection that names no process at all.** PKTAP leaves some packets unattributed, or gives them to the kernel (PID 0): mostly acks, closes and replies. Such a packet takes its connection's party from the connection's other packets, within a minute. On UDP, where the Mac shares tuples (mDNS's port 5353), a packet naming one of the Mac's processes never does. A Mac process reusing the same five-tuple within that minute would be taken for it; ephemeral ports make that unlikely. A connection none of whose packets names a process can't be told from the Mac's, and is dropped. In the capture checked for this, only one connection naming any of the app's hosts was like that: Safari racing a second connection to the sign-in page and closing it at once.
- **The simulator is not a device.** Its networking is the Mac's: no cellular, and fewer system daemons. The app's code and SDKs are the same, which is what the gate is about. The device run below covers the rest.
- **Not judged at all:** traffic the app could cause through another process that names neither it nor its domain.

## Before a release: a device run (Plan B)

Once per release, with the owner present, the same phases on a real iPhone or iPad. Not scripted; a person walks the phases and notes when each starts.

1. Install the release build on the device (signed), and connect it by USB to the Mac. Trust the Mac on the device.
2. Start a remote virtual interface: `rvictl -s <device UDID>` (`xcrun xctrace list devices` gives the UDID). It adds `rvi0`.
3. Capture with process names: `tcpdump -i rvi0 -k -n -w <file>.pcapng`. `-k` keeps each packet's process metadata.
4. Walk the phases of the table above, noting each phase's start time.
5. Stop the capture and the interface: `rvictl -x <device UDID>`.
6. Read it: `tshark -r <file>.pcapng -T fields -e frame.time_epoch -e frame.darwin.process_info.pname -e tls.handshake.extensions_server_name -e ip.dst -e tcp.dstport -e udp.dstport`. Check that, phase by phase, `Noli`'s connections reach only the listed hosts, and record the result with the release.

The device's capture holds only the device's traffic, but it is still deleted once the result is recorded.
