# Android dynamic outbound gate

The privacy promise's proof on Android (PORT-PLAN.md §10.1 and §10.2): a scripted session on a fresh install of the production release, captured on the emulator. The gate fails unless the app reaches only the hosts `.noli-port/outbound-allowed.json` lists for each phase. It is one of the manual promotion gates (`ci.yml`, `manual-gates`).

## The session

| Phase      | Steps                                                                                                                     | The app may reach                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `launch`   | A fresh install launched to Welcome, idle for two minutes.                                                                | Nothing. No telemetry, no update check, no crash reporting.                          |
| `firstrun` | First run to Tailscale's sign-in page in the system browser, no sign-in. Noli Mesh is turned off, and the first run left. | `controlplane.tailscale.com`, over TCP. The browser must load `login.tailscale.com`. |
| `radio`    | Settings › Labs › Radio on, a preset played for 40 s, a station search, stop.                                             | Any of `RADIO_HOSTS`, over TCP.                                                      |
| `openvsx`  | Settings › Appearance › Open VSX: a search, one theme installed.                                                          | `open-vsx.org` and `openvsx.eclipsecontent.org`, over TCP.                           |
| `browse`   | Theme and color scheme picks, six Settings pages, the new-chat flow's project search.                                     | Nothing.                                                                             |
| `mesh`     | Noli Mesh turned back on from Settings, idle for a minute.                                                                | `controlplane.tailscale.com`, over TCP.                                              |

`RADIO_HOSTS` and `OPEN_VSX_HOSTS` live in `scripts/lib/outbound-hosts.ts`. The static gate (`pnpm check:outbound`) keeps the allowlist's `radio` and `openvsx` entries equal to them on every pull request.

## Running it

You need:

- the Android SDK emulator and an x86_64 `google_apis` AVD, which `adb root` works on;
- `tshark` on the host;
- the production release APK (`APP_VARIANT=production`, `assembleRelease`). A throwaway key is fine.

```sh
node apps/mobile/e2e/android-outbound/run.mts --apk <app-release.apk> --avd <name> [--port 5556] [--out <dir>]
```

The script:

1. Boots the AVD read-only with `-tcpdump`. It refuses a port that already has an emulator.
2. Turns Wi-Fi off. The capture sees only the mobile-data link; Wi-Fi goes through netsim, uncaptured.
3. Turns Private DNS off, makes the install fresh, and walks the phases.
4. Stops its emulator, and judges the capture.

It writes the capture, a screenshot per phase and `session-report.md` to `--out`, and exits non-zero on any failure. The run takes about 12 minutes.

To judge a capture again:

```sh
node apps/mobile/e2e/android-outbound/analyze.mts <session.pcap>
```

## How traffic is attributed

Inside the guest, iptables gives every packet from the app's UID DSCP 46, and every packet from the browser's DSCP 34. The host-side capture then tells the app, the browser and Android itself apart. Each phase starts with a lookup of `noli-gate-phase-<name>.invalid`, a name reserved never to resolve (RFC 6761). So the capture carries its own phase boundaries, whatever clock the emulator stamps it with.

- **Lookups carry no app's UID.** Android's resolver sends them under its own. A connection is named by the TLS server name it sends. Without one, it is named by the looked-up names whose answers held its address. The report lists names looked up that nothing reached.
- **A connection belongs to the phase it opened in.** Its closing packets may fall in the next phase.

## What fails the gate

- The app opens a connection, in any phase, to a host not listed for that phase.
- The app uses a transport not listed for that host: any UDP fails today.
- The app opens a connection nothing names, such as STUN or DERP to a bare address.
- The app opens a connection outside every phase, or sends a packet that is neither TCP nor UDP.
- A phase that lists app hosts shows no app traffic, so it proves nothing.
- The browser never loads the sign-in page.
- The capture is empty, a row of it can't be read, or its phases don't match the allowlist's.

The browser's own traffic is reported, not judged; a fresh Chrome profile reaches Google's services. So is Android's.

## Out of scope, by design

- **After a real sign-in,** Tailscale also reaches DERP relays (`derp*.tailscale.com`), STUN and peers. The session stops before sign-in, so none of that is here. The privacy doc's Tailscale section covers it.
- **The composer can't be reached without a paired machine.** On Android, Chats has no compose button without one, and `noli://new` stops at choosing a project. The `browse` phase covers that screen's project search instead. The composer path is checked in the S3 session, with a machine.
