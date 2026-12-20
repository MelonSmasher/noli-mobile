import { describe, expect, it } from "vite-plus/test";

import type { OutboundAllowlist } from "../../../../scripts/lib/outbound-allowlist.ts";
import {
  APP_DSCP,
  BROWSER_DSCP,
  formatReport,
  judge,
  type Packet,
  packetsFrom,
  TSHARK_FIELDS,
} from "./outbound.mts";

const allowlist: OutboundAllowlist = {
  phases: [
    { phase: "launch", appTraffic: false, steps: "launch", why: "nothing" },
    { phase: "firstrun", appTraffic: true, steps: "sign-in page", why: "control plane" },
    { phase: "radio", appTraffic: true, steps: "play", why: "radio hosts" },
  ],
  hosts: [
    {
      phase: "firstrun",
      name: "controlplane.tailscale.com",
      transport: ["tcp"],
      why: "control plane",
    },
    { phase: "radio", name: "stream.nightride.fm", transport: ["tcp"], why: "radio" },
    { phase: "radio", name: "*.api.radio-browser.info", transport: ["tcp"], why: "radio" },
  ],
  browser: [{ phase: "firstrun", name: "login.tailscale.com", why: "sign-in page" }],
};

const base: Packet = {
  time: 0,
  src: "10.0.2.15",
  dst: "10.0.2.3",
  dscp: 0,
  protocol: "udp",
  srcPort: 40000,
  dstPort: 53,
  query: null,
  answer: null,
  sni: null,
};
const marker = (name: string, time: number): Packet => ({
  ...base,
  time,
  query: `noli-gate-phase-${name}.invalid`,
});
const lookup = (name: string, time: number, addresses: string[]): Packet[] => [
  { ...base, time, query: name },
  { ...base, time: time + 0.01, src: "10.0.2.3", dst: "10.0.2.15", answer: { name, addresses } },
];
let port = 50000;
const connect = (
  time: number,
  dst: string,
  options: {
    sni?: string;
    dscp?: number;
    protocol?: "tcp" | "udp";
    dstPort?: number;
    packets?: number;
  } = {},
): Packet[] => {
  const srcPort = port++;
  return Array.from({ length: options.packets ?? 2 }, (_, index) => ({
    ...base,
    time: time + index,
    dst,
    dscp: options.dscp ?? APP_DSCP,
    protocol: options.protocol ?? "tcp",
    srcPort,
    dstPort: options.dstPort ?? 443,
    sni: index === 0 ? (options.sni ?? null) : null,
  }));
};
const phases = [
  marker("launch", 0),
  marker("firstrun", 100),
  marker("radio", 200),
  marker("end", 300),
];
const passing = [
  ...phases,
  ...lookup("controlplane.tailscale.com", 110, ["192.200.0.109"]),
  ...connect(111, "192.200.0.109", { dstPort: 80 }),
  ...connect(112, "192.200.0.109", { sni: "controlplane.tailscale.com" }),
  ...connect(120, "192.200.0.101", { sni: "login.tailscale.com", dscp: BROWSER_DSCP }),
  ...connect(130, "142.250.0.1", { sni: "accounts.google.com", dscp: BROWSER_DSCP }),
  ...connect(5, "172.217.0.4", { sni: "android.googleapis.com", dscp: 0 }),
  ...connect(210, "51.81.80.91", { sni: "stream.nightride.fm", packets: 50 }),
  ...connect(220, "91.98.4.78", { sni: "de1.api.radio-browser.info" }),
];
const run = (packets: Packet[], unreadable = 0) =>
  judge({ packets: [...packets].sort((a, b) => a.time - b.time), unreadable }, allowlist);

describe("the dynamic outbound gate", () => {
  it("passes a capture where the app reaches only what each phase lists", () => {
    const verdict = run(passing);
    expect(verdict.failures).toEqual([]);
    const [launch, firstrun, radio] = verdict.phases;
    expect(launch!.flows.app).toEqual([]);
    expect(launch!.flows.system.map((flow) => flow.names)).toEqual([["android.googleapis.com"]]);
    expect(firstrun!.flows.app.map((flow) => [flow.names, flow.namedBy])).toEqual([
      [["controlplane.tailscale.com"], "lookup"],
      [["controlplane.tailscale.com"], "sni"],
    ]);
    expect(firstrun!.flows.browser.flatMap((flow) => flow.names)).toEqual([
      "login.tailscale.com",
      "accounts.google.com",
    ]);
    expect(radio!.flows.app.flatMap((flow) => flow.names)).toEqual([
      "stream.nightride.fm",
      "de1.api.radio-browser.info",
    ]);
    expect(formatReport(verdict)).toContain("**Passed**");
  });

  it("fails any app connection during the launch, where nothing is listed", () => {
    const verdict = run([...passing, ...connect(30, "203.0.113.9", { sni: "telemetry.example" })]);
    expect(verdict.failures).toEqual([
      "launch: the app reached telemetry.example (tcp/443, 203.0.113.9), not listed for launch",
    ]);
    expect(formatReport(verdict)).toContain("**Failed**");
  });

  it("judges a connection in the phase it opened in, not where its last packets fall", () => {
    // The stream's TLS close and FIN land after the radio phase ends.
    const stream = connect(290, "51.81.80.91", { sni: "stream.nightride.fm", packets: 20 });
    expect(stream.at(-1)!.time).toBeGreaterThan(300);
    expect(run([...passing, ...stream]).failures).toEqual([]);
  });

  it("fails a connection nothing names, and UDP to a host listed only over TCP", () => {
    const verdict = run([
      ...passing,
      ...connect(150, "198.51.100.7", { protocol: "udp", dstPort: 3478 }),
      ...lookup("stream.nightride.fm", 230, ["51.81.80.92"]),
      ...connect(231, "51.81.80.92", { protocol: "udp" }),
    ]);
    expect(verdict.failures).toEqual([
      "firstrun: the app reached 198.51.100.7 (udp/3478, 198.51.100.7), with no TLS server name or lookup to name it",
      "radio: the app reached stream.nightride.fm (udp/443, 51.81.80.92) over udp, listed only over tcp",
    ]);
  });

  it("fails a phase that should show app traffic and shows none, or a browser that never loads its page", () => {
    const quiet = passing.filter(
      (packet) => packet.time < 200 || packet.time >= 300 || packet.dscp !== APP_DSCP,
    );
    const noPage = passing.filter(
      (packet) => !(packet.dscp === BROWSER_DSCP && packet.dst === "192.200.0.101"),
    );
    expect(run(quiet).failures).toEqual([
      "radio: the app reached nothing, so the phase proves nothing",
    ]);
    expect(run(noPage).failures).toEqual([
      "firstrun: the browser never reached login.tailscale.com",
    ]);
  });

  it("fails app traffic outside every phase", () => {
    expect(
      run([...passing, ...connect(310, "51.81.80.91", { sni: "stream.nightride.fm" })]).failures,
    ).toEqual(["the app reached stream.nightride.fm (tcp/443, 51.81.80.91) outside every phase"]);
  });

  it("fails an empty capture, unreadable rows, and phases that don't match the allowlist", () => {
    expect(run([]).failures).toEqual(["the capture is empty"]);
    expect(run(passing, 2).failures).toEqual(["2 capture rows could not be read"]);
    const reordered = passing.filter((packet) => packet.query !== "noli-gate-phase-radio.invalid");
    expect(run(reordered).failures).toEqual([
      "the capture's phases are [launch, firstrun, end], not [launch, firstrun, radio, end]",
    ]);
  });

  it("lists lookups that no connection reached", () => {
    const verdict = run([...passing, ...lookup("musicbrainz.org", 240, ["198.51.100.20"])]);
    expect(verdict.phases[2]!.unreached).toEqual(["musicbrainz.org"]);
  });
});

describe("reading tshark's fields", () => {
  const row = (values: Partial<Record<(typeof TSHARK_FIELDS)[number], string>>) =>
    TSHARK_FIELDS.map((field) => values[field] ?? "").join("\t");

  it("reads a marked TLS hello, a lookup's every answer, and an outer header over an inner one", () => {
    const { packets, unreadable } = packetsFrom(
      [
        row({
          "frame.time_epoch": "1797788015.5",
          "ip.src": "10.0.2.15",
          "ip.dst": "51.81.80.91",
          "ip.dsfield.dscp": "46",
          "ip.proto": "6",
          "tcp.srcport": "40100",
          "tcp.dstport": "443",
          "tls.handshake.extensions_server_name": "Stream.Nightride.FM",
        }),
        row({
          "frame.time_epoch": "1797788016",
          "ip.src": "10.0.2.3",
          "ip.dst": "10.0.2.15",
          "ip.proto": "17",
          "udp.srcport": "53",
          "udp.dstport": "40200",
          "dns.flags.response": "1",
          "dns.qry.name": "open-vsx.org",
          "dns.a": "151.101.1.242|151.101.65.242",
        }),
        row({
          "frame.time_epoch": "1797788017",
          "ipv6.src": "fec0::5054:ff:fe12:3456|2001:db8::1",
          "ipv6.dst": "2001:db8::1|fec0::5054:ff:fe12:3456",
          "ipv6.nxt": "58|6",
        }),
        row({ "frame.time_epoch": "1797788018" }),
        "not\ta\tcapture row",
      ].join("\n"),
    );
    expect(unreadable).toBe(1);
    expect(packets).toHaveLength(3);
    expect(packets[0]).toMatchObject({
      dscp: 46,
      protocol: "tcp",
      dstPort: 443,
      sni: "stream.nightride.fm",
    });
    expect(packets[1]!.answer).toEqual({
      name: "open-vsx.org",
      addresses: ["151.101.1.242", "151.101.65.242"],
    });
    expect(packets[2]).toMatchObject({
      src: "fec0::5054:ff:fe12:3456",
      dst: "2001:db8::1",
      protocol: "icmp",
    });
  });
});
