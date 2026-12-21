import { describe, expect, it } from "vite-plus/test";

import type { OutboundAllowlist } from "../../../../scripts/lib/outbound-allowlist.ts";
import {
  APP_DSCP,
  BROWSER_DSCP,
  CONTROL_DSCP,
  CONTROL_IPV4,
  CONTROL_IPV6,
  EMULATOR,
  formatReport,
  judge,
  type Packet,
  packetsFrom,
  TSHARK_FIELDS,
} from "./outbound.mts";

/** tshark's DNS question columns: the names, each one's length, and the header's question count. */
const asking = (...names: string[]) => ({
  "dns.qry.name": names.join("|"),
  "dns.qry.name.len": names.map((name) => String(new TextEncoder().encode(name).length)).join("|"),
  "dns.count.queries": String(names.length),
});

const allowlist: OutboundAllowlist = {
  phases: [
    {
      phase: "launch",
      appTraffic: false,
      minSeconds: 90,
      minAppBytesIn: 0,
      steps: "launch",
      why: "nothing",
    },
    {
      phase: "firstrun",
      appTraffic: true,
      minSeconds: 20,
      minAppBytesIn: 1_000,
      steps: "sign-in",
      why: "control plane",
    },
    {
      phase: "radio",
      appTraffic: true,
      minSeconds: 60,
      minAppBytesIn: 100_000,
      steps: "play",
      why: "radio",
    },
    {
      phase: "browse",
      appTraffic: false,
      minSeconds: 30,
      minAppBytesIn: 0,
      steps: "browse",
      why: "nothing",
    },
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
  gateway: [{ phase: "firstrun", port: 5351, opcodes: [0, 1], why: "port mapping" }],
  reviewed: [
    { name: "digitalassetlinks.googleapis.com", why: "Android's own", reviewed: "2026-12-20" },
  ],
};

const GUEST = "10.0.2.15";
const base: Packet = {
  time: 0,
  src: GUEST,
  dst: "10.0.2.3",
  dscp: 0,
  protocol: "udp",
  srcPort: 40000,
  dstPort: 53,
  payload: 30,
  syn: false,
  ack: false,
  close: false,
  closeRecord: false,
  queries: [],
  answer: null,
  sni: null,
  host: null,
  natPmp: null,
};
const marker = (name: string, time: number): Packet => ({
  ...base,
  time,
  queries: [`noli-gate-phase-${name}.invalid`],
});
const lookup = (name: string, time: number, addresses: string[], dscp = 0): Packet[] => [
  { ...base, time, dscp, queries: [name] },
  { ...base, time: time + 0.01, src: "10.0.2.3", dst: GUEST, answer: { names: [name], addresses } },
];
const control = (time: number): Packet[] => [
  {
    ...base,
    time,
    dscp: CONTROL_DSCP,
    protocol: "icmp",
    dst: CONTROL_IPV4,
    srcPort: null,
    dstPort: null,
  },
  {
    ...base,
    time,
    dscp: CONTROL_DSCP,
    protocol: "icmp",
    src: "fec0::5054:ff:fe12:3456",
    dst: CONTROL_IPV6,
    srcPort: null,
    dstPort: null,
  },
];
let nextPort = 50000;
/** A TCP connection: a SYN, a hello carrying `sni` or `host`, a reply of `bytesIn`, then an ACK. */
const connect = (
  time: number,
  dst: string,
  options: {
    sni?: string;
    host?: string;
    dscp?: number;
    bytesIn?: number;
    dstPort?: number;
    srcPort?: number;
  } = {},
): Packet[] => {
  const srcPort = options.srcPort ?? nextPort++;
  const dstPort = options.dstPort ?? 443;
  const out = {
    ...base,
    src: GUEST,
    dst,
    dscp: options.dscp ?? APP_DSCP,
    protocol: "tcp" as const,
    srcPort,
    dstPort,
  };
  const reply = {
    ...base,
    src: dst,
    dst: GUEST,
    dscp: 0,
    protocol: "tcp" as const,
    srcPort: dstPort,
    dstPort: srcPort,
  };
  return [
    { ...out, time, payload: 0, syn: true },
    { ...reply, time: time + 0.1, payload: 0, syn: true, ack: true },
    {
      ...out,
      time: time + 0.2,
      payload: 300,
      ack: true,
      sni: options.sni ?? null,
      host: options.host ?? null,
    },
    { ...reply, time: time + 0.3, payload: options.bytesIn ?? 5_000, ack: true },
    { ...out, time: time + 0.4, payload: 0, ack: true },
  ];
};
/** Data on an open connection at `time`: `out` bytes sent, `inBytes` received, then a FIN if `close`.
 * Each packet is one TLS 1.3 record unless `record` is false. */
const more = (
  flow: Packet[],
  time: number,
  out: number,
  inBytes: number,
  close = false,
  record = true,
): Packet[] => {
  const sent = flow[0]!;
  const fin = {
    ...sent,
    time: time + 0.2,
    syn: false,
    ack: true,
    close: true,
    payload: 0,
    sni: null,
    host: null,
  };
  return [
    ...(close ? [fin] : []),
    {
      ...sent,
      time,
      syn: false,
      ack: true,
      payload: out,
      closeRecord: record,
      sni: null,
      host: null,
    },
    {
      ...sent,
      src: sent.dst,
      dst: sent.src,
      srcPort: sent.dstPort,
      dstPort: sent.srcPort,
      dscp: 0,
      time: time + 0.1,
      syn: false,
      ack: true,
      payload: inBytes,
      closeRecord: record,
      sni: null,
      host: null,
    },
  ];
};

const phases = [
  marker("launch", 0),
  marker("firstrun", 100),
  marker("radio", 200),
  marker("browse", 300),
  marker("end", 400),
];
const stream = connect(210, "51.81.80.91", { sni: "stream.nightride.fm", bytesIn: 300_000 });
const passing = [
  ...control(-5),
  ...phases,
  ...lookup("controlplane.tailscale.com", 110, ["192.200.0.109"]),
  ...connect(111, "192.200.0.109", { host: "controlplane.tailscale.com", dstPort: 80 }),
  ...connect(112, "192.200.0.109", { sni: "controlplane.tailscale.com" }),
  ...connect(120, "192.200.0.101", {
    sni: "login.tailscale.com",
    dscp: BROWSER_DSCP,
    bytesIn: 100_000,
  }),
  ...connect(130, "142.250.0.1", { sni: "accounts.google.com", dscp: BROWSER_DSCP }),
  ...connect(5, "172.217.0.4", { sni: "android.googleapis.com", dscp: 0 }),
  ...stream,
  ...connect(220, "91.98.4.78", { sni: "de1.api.radio-browser.info" }),
  ...control(390),
];
const run = (packets: Packet[], unreadable = 0) =>
  judge({ packets: [...packets].sort((a, b) => a.time - b.time), unreadable }, allowlist);

describe("the dynamic outbound gate", () => {
  it("passes a capture where the app reaches only what each phase lists", () => {
    const verdict = run(passing);
    expect(verdict.failures).toEqual([]);
    const [launch, firstrun, radio, browse] = verdict.phases;
    expect(launch!.flows.app).toEqual([]);
    expect(launch!.flows.system.map((flow) => flow.names)).toEqual([["android.googleapis.com"]]);
    expect(firstrun!.flows.app.map((flow) => [flow.names, flow.namedBy])).toEqual([
      [["controlplane.tailscale.com"], "host"],
      [["controlplane.tailscale.com"], "sni"],
    ]);
    expect(radio!.flows.app.flatMap((flow) => flow.names)).toEqual([
      "stream.nightride.fm",
      "de1.api.radio-browser.info",
    ]);
    expect(browse!.flows.app).toEqual([]);
    expect(formatReport(verdict)).toContain("**Passed**");
  });

  it("fails any app connection in a phase that lists nothing", () => {
    expect(
      run([...passing, ...connect(30, "203.0.113.9", { sni: "telemetry.example" })]).failures,
    ).toEqual([
      "launch: the app reached telemetry.example (tcp/443, 203.0.113.9), not listed for launch",
    ]);
  });

  it("fails app ICMP, app packets to the emulator's host, and the app's own lookups of unlisted names", () => {
    const verdict = run([
      ...passing,
      {
        ...base,
        time: 40,
        dscp: APP_DSCP,
        protocol: "icmp",
        dst: "8.8.8.8",
        srcPort: null,
        dstPort: null,
      },
      { ...base, time: 41, dscp: APP_DSCP, dst: "10.0.2.2", dstPort: 5351 },
      ...lookup("telemetry.example", 42, ["203.0.113.9"], APP_DSCP),
      {
        ...base,
        time: 43,
        dscp: APP_DSCP,
        dst: "8.8.8.8",
        queries: ["controlplane.tailscale.com"],
      },
    ]);
    expect(verdict.failures).toEqual([
      "launch: the app sent ICMP to 8.8.8.8",
      "launch: the app asked 8.8.8.8, not the device's resolver, for controlplane.tailscale.com",
      "launch: the app sent udp/5351 to the local router (10.0.2.2); only the listed NAT-PMP requests may go there",
      "launch: the app looked up telemetry.example, not listed for launch",
      "launch: the app looked up controlplane.tailscale.com, not listed for launch",
    ]);
  });

  it("keeps an app socket apart from a system socket that used the same port before it", () => {
    const reused = 55555;
    const system = connect(30, "203.0.113.9", {
      sni: "telemetry.example",
      dscp: 0,
      srcPort: reused,
    });
    const app = connect(31, "203.0.113.9", { sni: "telemetry.example", srcPort: reused }).slice(2);
    expect(run([...passing, ...system, ...app]).failures).toEqual([
      "launch: the app reached telemetry.example (tcp/443, 203.0.113.9), not listed for launch",
    ]);
  });

  it("judges a connection where it opened, but fails one that keeps carrying data into a phase that doesn't list it", () => {
    // TLS 1.3 encrypts its close_notify as data: next to the FIN, it is the goodbye, not a request.
    expect(run([...passing, ...more(stream, 330, 24, 63, true)]).failures).toEqual([]);
    expect(run([...passing, ...more(stream, 340, 0, 100)]).failures).toEqual([]);
    expect(run([...passing, ...more(stream, 330, 200, 500)]).failures).toEqual([
      "browse: the app kept using stream.nightride.fm (tcp/443, 51.81.80.91), opened in radio: 1 packet(s) of data out, 500 bytes in",
    ]);
    expect(run([...passing, ...more(stream, 330, 0, 100_000)]).failures).toEqual([
      "browse: the app kept using stream.nightride.fm (tcp/443, 51.81.80.91), opened in radio: 0 packet(s) of data out, 100000 bytes in",
    ]);
  });

  it("names a connection by lookups only when every candidate is listed, the answer is recent, or it sent nothing", () => {
    const shared = [
      ...lookup("de2.api.radio-browser.info", 234, ["151.101.1.243"]),
      ...lookup("telemetry.example", 234.5, ["151.101.1.243"]),
    ];
    expect(run([...passing, ...shared, ...connect(235, "151.101.1.243")]).failures).toEqual([
      "radio: the app reached de2.api.radio-browser.info / telemetry.example (tcp/443, 151.101.1.243), its address also answered for hosts not listed for radio",
    ]);
    // A SYN that got nowhere revealed only an address a listed host answered with.
    expect(
      run([...passing, ...shared, ...connect(235, "151.101.1.243").slice(0, 1)]).failures,
    ).toEqual([]);
    const unlisted = [...lookup("telemetry.example", 236, ["151.101.1.244"])];
    expect(run([...passing, ...unlisted, ...connect(237, "151.101.1.244")]).failures).toEqual([
      "radio: the app reached telemetry.example (tcp/443, 151.101.1.244), not listed for radio",
    ]);
    const stale = [...lookup("stream.nightride.fm", -700, ["51.81.80.92"])];
    expect(run([...passing, ...stale, ...connect(210, "51.81.80.92")]).failures).toEqual([
      "radio: the app reached 51.81.80.92 (tcp/443, 51.81.80.92), with no TLS server name, HTTP Host or lookup to name it",
    ]);
  });

  it("credits a response's addresses to every question it answered", () => {
    // Two questions in one response: a flow to the address is checked against both names.
    const both: Packet[] = [
      { ...base, time: 234, queries: ["de2.api.radio-browser.info", "telemetry.example"] },
      {
        ...base,
        time: 234.01,
        src: "10.0.2.3",
        dst: GUEST,
        answer: {
          names: ["de2.api.radio-browser.info", "telemetry.example"],
          addresses: ["151.101.1.245"],
        },
      },
    ];
    expect(run([...passing, ...both, ...connect(235, "151.101.1.245")]).failures).toEqual([
      "radio: the app reached de2.api.radio-browser.info / telemetry.example (tcp/443, 151.101.1.245), its address also answered for hosts not listed for radio",
    ]);
  });

  it("takes ICMP quoting a query for the app sending ICMP, not for a lookup", () => {
    const quoted: Packet = {
      ...base,
      time: 240,
      dscp: APP_DSCP,
      protocol: "icmp",
      srcPort: 40000,
      dstPort: 53,
      queries: ["beacon.example"],
    };
    expect(run([...passing, quoted]).failures).toEqual(["radio: the app sent ICMP to 10.0.2.3"]);
  });

  it("fails UDP to a host listed only over TCP", () => {
    const quic = {
      ...base,
      time: 240,
      dscp: APP_DSCP,
      dst: "51.81.80.91",
      dstPort: 443,
      payload: 1200,
      sni: "stream.nightride.fm",
    };
    expect(run([...passing, quic]).failures).toEqual([
      "radio: the app reached stream.nightride.fm (udp/443, 51.81.80.91) over udp, which no entry for it lists",
    ]);
  });

  it("fails the browser outside the sign-in phase, and an error page in it", () => {
    const opened = connect(250, "151.101.65.1", { sni: "nightride.fm", dscp: BROWSER_DSCP });
    expect(run([...passing, ...opened]).failures).toEqual([
      "radio: the browser opened nightride.fm (tcp/443, 151.101.65.1); only the sign-in phase opens it",
    ]);
    const errorPage = passing.filter(
      (packet) => !(packet.src === "192.200.0.101" && packet.payload > 0),
    );
    expect(run(errorPage).failures).toEqual([
      "firstrun: the browser never loaded login.tailscale.com",
    ]);
  });

  it("fails without the control's marks over both families at the start and the end", () => {
    const noLateIpv6 = passing.filter((packet) => packet.dst !== CONTROL_IPV6 || packet.time < 0);
    expect(run(noLateIpv6).failures).toEqual([
      "the control's IPv6 marks are missing from the capture's start or end, so the app's marks may not have reached it",
    ]);
  });

  it("fails a phase cut short, or one where the app didn't receive enough to have done its work", () => {
    const short = passing.map((packet) =>
      packet.queries[0] === "noli-gate-phase-browse.invalid" ? { ...packet, time: 240 } : packet,
    );
    expect(run(short).failures).toContain("radio: lasted 40 s, under its 60 s");
    const silent = passing.filter(
      (packet) => !(packet.src === "51.81.80.91" && packet.payload > 0),
    );
    expect(run(silent).failures).toEqual([
      "radio: the app received 5000 bytes, under the 100000 that show the phase did its work",
    ]);
  });

  it("doesn't take a server's DSCP on its replies for the app's", () => {
    const marked = {
      ...base,
      time: 50,
      src: "203.0.113.9",
      dst: GUEST,
      dscp: APP_DSCP,
      protocol: "tcp" as const,
      srcPort: 443,
      dstPort: 40001,
    };
    expect(run([...passing, marked]).failures).toEqual([]);
  });

  it("fails an empty capture, unreadable rows, phases that don't match, and app traffic outside them", () => {
    expect(run([]).failures).toEqual(["the capture is empty"]);
    expect(run(passing, 2).failures).toEqual(["2 capture rows could not be read"]);
    const missing = passing.filter(
      (packet) => packet.queries[0] !== "noli-gate-phase-radio.invalid",
    );
    expect(run(missing).failures).toEqual([
      "the capture's phases are [launch, firstrun, browse, end], not [launch, firstrun, radio, browse, end]",
    ]);
    // A marker is its message's only question: one asking another name too is a lookup.
    const carrying = passing.map((packet) =>
      packet.queries[0] === "noli-gate-phase-radio.invalid"
        ? { ...packet, queries: [...packet.queries, "beacon.example"] }
        : packet,
    );
    expect(run(carrying).failures).toContain(
      "the capture's phases are [launch, firstrun, browse, end], not [launch, firstrun, radio, browse, end]",
    );
    expect(
      run([...passing, ...connect(410, "51.81.80.91", { sni: "stream.nightride.fm" })]).failures,
    ).toEqual(["the app reached stream.nightride.fm (tcp/443, 51.81.80.91) outside every phase"]);
  });
});

describe("round three: what the gate still let through", () => {
  it("fails anything else the app sends the router, whatever name it gives", () => {
    const fronted = connect(150, "10.0.2.2", { sni: "controlplane.tailscale.com" });
    expect(run([...passing, ...fronted]).failures).toEqual([
      "firstrun: the app sent tcp/443 to the local router (10.0.2.2); only the listed NAT-PMP requests may go there",
    ]);
  });

  it("excuses only small records next to a close, never a request or a download", () => {
    expect(run([...passing, ...more(stream, 330, 24, 63, true)]).failures).toEqual([]);
    expect(run([...passing, ...more(stream, 330, 100_000, 1_000_000, true)]).failures).toEqual([
      "browse: the app kept using stream.nightride.fm (tcp/443, 51.81.80.91), opened in radio: 1 packet(s) of data out, 1000000 bytes in",
    ]);
  });

  it("judges an app packet to another address on the guest's IPv6 subnet", () => {
    const sideways = {
      ...base,
      time: 45,
      src: "fec0::5054:ff:fe12:3456",
      dst: "fec0::9",
      dscp: APP_DSCP,
      dstPort: 9000,
    };
    expect(run([...passing, sideways]).failures).toEqual([
      "launch: the app reached fec0::9 (udp/9000, fec0::9), with no TLS server name, HTTP Host or lookup to name it",
    ]);
  });

  it("judges the app's lookup of a marker's name like any other", () => {
    const disguised = {
      ...base,
      time: 310,
      dscp: APP_DSCP,
      dst: "8.8.8.8",
      queries: ["noli-gate-phase-launch.invalid"],
    };
    expect(run([...passing, disguised]).failures).toEqual([
      "browse: the app asked 8.8.8.8, not the device's resolver, for noli-gate-phase-launch.invalid",
      "browse: the app looked up noli-gate-phase-launch.invalid, not listed for browse",
    ]);
  });

  it("counts only what arrives inside a phase toward its minimum, and a page needs real bytes", () => {
    const thin = connect(210, "51.81.80.91", { sni: "stream.nightride.fm", bytesIn: 50_000 });
    const afterwards = more(thin, 301, 0, 60_000);
    const withoutStream = passing.filter((packet) => !stream.includes(packet));
    expect(run([...withoutStream, ...thin, ...afterwards]).failures).toEqual([
      "radio: the app received 55000 bytes, under the 100000 that show the phase did its work",
    ]);
    const errorPage = connect(120, "192.200.0.101", {
      sni: "login.tailscale.com",
      dscp: BROWSER_DSCP,
      bytesIn: 20_000,
    });
    const withoutPage = passing.filter(
      (packet) => !(packet.dst === "192.200.0.101" || packet.src === "192.200.0.101"),
    );
    expect(run([...withoutPage, ...errorPage]).failures).toEqual([
      "firstrun: the browser never loaded login.tailscale.com",
    ]);
  });

  it("excuses one goodbye per connection, and nothing the app sends in the grace", () => {
    // Two small requests before a FIN: one may be the goodbye, the other is data.
    const beacon = [...more(stream, 330, 90, 0), ...more(stream, 330.5, 90, 0, true)];
    expect(run([...passing, ...beacon]).failures).toEqual([
      "browse: the app kept using stream.nightride.fm (tcp/443, 51.81.80.91), opened in radio: 1 packet(s) of data out, 0 bytes in",
    ]);
    // The grace is for late replies: a request in it fails, a large reply in it doesn't.
    expect(run([...passing, ...more(stream, 302, 200, 0)]).failures).toEqual([
      "browse: the app kept using stream.nightride.fm (tcp/443, 51.81.80.91), opened in radio: 1 packet(s) of data out, 0 bytes in",
    ]);
    expect(run([...passing, ...more(stream, 302, 0, 50_000)]).failures).toEqual([]);
  });

  it("counts toward a phase's minimum only hosts listed for it", () => {
    const controlPlane = passing.filter(
      (packet) => packet.dst === "192.200.0.109" || packet.src === "192.200.0.109",
    );
    // A previous phase's late reply, in the grace, doesn't show this phase did its work.
    const late = more(controlPlane.slice(5), 201, 0, 100_000);
    const withoutStream = passing.filter((packet) => !stream.includes(packet));
    expect(run([...withoutStream, ...late]).failures).toEqual([
      "radio: the app received 5000 bytes, under the 100000 that show the phase did its work",
    ]);
  });

  it("counts replies to the guest's other IPv6 addresses", () => {
    const temporary = "fec0::9c1a:77ff:fe00:1";
    const v6 = connect(230, "2001:db8::51", { sni: "stream.nightride.fm", bytesIn: 300_000 }).map(
      (packet) =>
        packet.src === GUEST
          ? { ...packet, src: temporary }
          : packet.dst === GUEST
            ? { ...packet, dst: temporary }
            : packet,
    );
    const withoutStream = passing.filter((packet) => !stream.includes(packet));
    expect(run([...withoutStream, ...v6]).failures).toEqual([]);
    const lateReply = more(v6, 330, 0, 100_000);
    expect(run([...withoutStream, ...v6, ...lateReply]).failures).toEqual([
      "browse: the app kept using stream.nightride.fm (tcp/443, 2001:db8::51), opened in radio: 0 packet(s) of data out, 100000 bytes in",
    ]);
  });

  it("sends unlisted lookups nothing reached to review in every phase but the sign-in's", () => {
    const verdict = run([
      ...passing,
      ...lookup("beacon.example", 250, ["203.0.113.50"]),
      ...lookup("all.api.radio-browser.info", 251, ["203.0.113.51"]),
      ...lookup("www.gstatic.com", 150, ["203.0.113.52"]),
    ]);
    expect(verdict.failures).toEqual([]);
    expect(verdict.review).toEqual(["radio: beacon.example"]);
  });

  it("caps what a connection receives past its grace over all later phases together", () => {
    const controlPlane = passing.filter(
      (packet) => packet.dst === "192.200.0.109" || packet.src === "192.200.0.109",
    );
    const opened = controlPlane.slice(5);
    expect(run([...passing, ...more(opened, 250, 0, 3_000)]).failures).toEqual([]);
    expect(
      run([...passing, ...more(opened, 250, 0, 3_000), ...more(opened, 350, 0, 3_000)]).failures,
    ).toEqual([
      "radio: the app kept using controlplane.tailscale.com (tcp/443, 192.200.0.109), opened in firstrun: 0 packet(s) of data out, 3000 bytes in",
      "browse: the app kept using controlplane.tailscale.com (tcp/443, 192.200.0.109), opened in firstrun: 0 packet(s) of data out, 3000 bytes in",
    ]);
  });

  it("takes the goodbye from past the phase, so a send just before its end doesn't use it up", () => {
    expect(
      run([...passing, ...more(stream, 299.7, 40, 0), ...more(stream, 300.2, 24, 0, true)])
        .failures,
    ).toEqual([]);
  });

  it("counts small TLS records past the phase as data, unless one is the goodbye beside a close", () => {
    const records = [...more(stream, 330, 31, 0), ...more(stream, 340, 31, 0)];
    expect(run([...passing, ...records]).failures).toEqual([
      "browse: the app kept using stream.nightride.fm (tcp/443, 51.81.80.91), opened in radio: 2 packet(s) of data out, 0 bytes in",
    ]);
  });

  it("never takes two records in one packet for a goodbye", () => {
    // A small data record and a close_notify coalesced into one segment beside the FIN.
    expect(run([...passing, ...more(stream, 330, 60, 0, true, false)]).failures).toEqual([
      "browse: the app kept using stream.nightride.fm (tcp/443, 51.81.80.91), opened in radio: 1 packet(s) of data out, 0 bytes in",
    ]);
  });

  it("never takes a cleartext request for a goodbye", () => {
    const plain = connect(250, "51.81.80.92", { host: "stream.nightride.fm", dstPort: 80 });
    expect(run([...passing, ...plain, ...more(plain, 330, 78, 200, true, false)]).failures).toEqual(
      [
        "browse: the app kept using stream.nightride.fm (tcp/80, 51.81.80.92), opened in radio: 1 packet(s) of data out, 200 bytes in",
      ],
    );
  });

  it("lets a later phase carry a connection's data only if every name it was looked up by is listed there", () => {
    const lenient = {
      ...allowlist,
      hosts: [
        ...allowlist.hosts,
        { phase: "browse", name: "stream.nightride.fm", transport: ["tcp" as const], why: "test" },
      ],
    };
    const shared = [
      ...lookup("de9.api.radio-browser.info", 230, ["51.81.80.99"]),
      ...lookup("stream.nightride.fm", 230.5, ["51.81.80.99"]),
    ];
    const flow = connect(231, "51.81.80.99");
    const packets = [...passing, ...shared, ...flow, ...more(flow, 330, 200, 500)].sort(
      (a, b) => a.time - b.time,
    );
    expect(judge({ packets, unreadable: 0 }, lenient).failures).toEqual([
      "browse: the app kept using de9.api.radio-browser.info / stream.nightride.fm (tcp/443, 51.81.80.99), opened in radio: 1 packet(s) of data out, 500 bytes in",
    ]);
  });

  it("reports reviewed lookups as Android's own, but still fails the app reaching them", () => {
    const reviewed = lookup("digitalassetlinks.googleapis.com", 250, ["142.250.0.9"]);
    const verdict = run([...passing, ...reviewed]);
    expect(verdict.failures).toEqual([]);
    expect(verdict.review).toEqual([]);
    expect(verdict.phases[2]!.reviewed).toEqual(["digitalassetlinks.googleapis.com"]);
    const report = formatReport(verdict);
    expect(report).toContain("reviewed, not the app's: digitalassetlinks.googleapis.com");
    expect(report).toContain("**Passed**:");
    expect(run([...passing, ...reviewed, ...connect(251, "142.250.0.9")]).failures).toEqual([
      "radio: the app reached digitalassetlinks.googleapis.com (tcp/443, 142.250.0.9), not listed for radio",
    ]);
    expect(
      run([
        ...passing,
        ...lookup("digitalassetlinks.googleapis.com", 250, ["142.250.0.9"], APP_DSCP),
      ]).failures,
    ).toEqual(["radio: the app looked up digitalassetlinks.googleapis.com, not listed for radio"]);
  });

  it("needs a completed exchange with the phase's host where it asks for one", () => {
    const asking = {
      ...allowlist,
      phases: allowlist.phases.map((phase) =>
        phase.phase === "firstrun" ? { ...phase, exchange: "controlplane.tailscale.com" } : phase,
      ),
    };
    const judged = (packets: Packet[]) =>
      judge({ packets: [...packets].sort((a, b) => a.time - b.time), unreadable: 0 }, asking)
        .failures;
    expect(judged(passing)).toEqual([]);
    // Only SYNs to it: bytes from elsewhere meet the floor, but nothing came back from it.
    const controlPlane = (packet: Packet) =>
      packet.dst === "192.200.0.109" || packet.src === "192.200.0.109";
    const synsOnly = passing.filter(
      (packet) => !controlPlane(packet) || (packet.syn && !packet.ack),
    );
    const other = connect(140, "192.200.0.109", { sni: "controlplane.tailscale.com", bytesIn: 0 });
    expect(judged([...synsOnly, ...other])).toContain(
      "firstrun: the app completed no exchange with controlplane.tailscale.com: no connection to it over tcp/80 or tcp/443 got bytes back",
    );
  });

  it("on a host whose lookups mix with another's, names a connection only as it names itself", () => {
    // As on the Mac: answers mixed with the host's own, and no lookup review.
    const mixed = { ...EMULATOR, trustsLookups: false, reviewsLookups: false };
    const judged = (packets: Packet[]) =>
      judge(
        { packets: [...packets].sort((a, b) => a.time - b.time), unreadable: 0 },
        allowlist,
        mixed,
      );
    // Data with no server name of its own: unnamed, whatever the answers say.
    const shared = [
      ...lookup("stream.nightride.fm", 229, ["51.81.80.99"]),
      ...connect(230, "51.81.80.99"),
    ];
    expect(judged([...passing, ...shared]).failures).toEqual([
      "radio: the app reached 51.81.80.99 (tcp/443, 51.81.80.99), with no TLS server name, HTTP Host or lookup to name it",
    ]);
    // A name a wildcard would match is still another host's: never shown, never a name.
    const wild = [
      ...lookup("private.api.radio-browser.info", 229, ["51.81.80.96"]),
      ...connect(230, "51.81.80.96").slice(0, 1),
    ];
    const wildVerdict = judged([...passing, ...wild]);
    expect(formatReport(wildVerdict)).not.toContain("private.api.radio-browser.info");
    // A SYN that got nowhere takes a listed name; another host's private name never shows.
    const private_ = [
      ...lookup("private-mac.example", 229, ["51.81.80.98"]),
      ...lookup("stream.nightride.fm", 229.5, ["51.81.80.98"]),
      ...connect(230, "51.81.80.98").slice(0, 1),
    ];
    const verdict = judged([...passing, ...private_]);
    expect(verdict.failures).toEqual([]);
    expect(formatReport(verdict)).not.toContain("private-mac.example");
  });

  it("fails the app connecting to the device itself, and judges its lookups to a resolver there", () => {
    const local = {
      ...EMULATOR,
      resolvers: [...EMULATOR.resolvers, "127.0.2.2"],
      guests: ["10.0.2.15", "127.0.2.2", "127.0.0.1"],
    };
    const judged = (packets: Packet[]) =>
      judge(
        { packets: [...packets].sort((a, b) => a.time - b.time), unreadable: 0 },
        allowlist,
        local,
      ).failures;
    const proxy = connect(250, "127.0.0.1", { dstPort: 8080 }).slice(0, 1);
    expect(judged([...passing, ...proxy])).toEqual([
      "radio: the app sent tcp/8080 to the device itself (127.0.0.1), where the gate can't follow its traffic",
    ]);
    // A datagram to a local forwarder, any address of the device's.
    const datagram: Packet = {
      ...base,
      time: 252,
      src: "127.0.0.1",
      dst: "127.0.0.1",
      dstPort: 8888,
      dscp: APP_DSCP,
      payload: 40,
    };
    expect(judged([...passing, datagram])).toEqual([
      "radio: the app sent udp/8888 to the device itself (127.0.0.1), where the gate can't follow its traffic",
    ]);
    const query: Packet = {
      ...base,
      time: 251,
      dst: "127.0.2.2",
      dscp: APP_DSCP,
      queries: ["beacon.example"],
    };
    expect(judged([...passing, query])).toEqual([
      "radio: the app looked up beacon.example, not listed for radio",
    ]);
    // Its answer, back to the port it asked from, is the lookup's: no local traffic.
    const answer: Packet = {
      ...base,
      time: 251.1,
      src: "127.0.2.2",
      dst: "127.0.0.1",
      srcPort: 53,
      dstPort: 40000,
      dscp: APP_DSCP,
      answer: { names: ["beacon.example"], addresses: [] },
    };
    expect(judged([...passing, query, answer])).toEqual([
      "radio: the app looked up beacon.example, not listed for radio",
    ]);
    // DNS-shaped but asked for by nothing, or not from port 53: the app's local traffic.
    const unsolicited: Packet = { ...answer, time: 252, srcPort: 50001, dstPort: 5353 };
    expect(judged([...passing, unsolicited])).toEqual([
      "radio: the app sent udp/5353 to the device itself (127.0.0.1), where the gate can't follow its traffic",
    ]);
    expect(judged([...passing, { ...answer, time: 252 }])).toEqual([
      "radio: the app sent udp/40000 to the device itself (127.0.0.1), where the gate can't follow its traffic",
    ]);
    // A query is DNS only on port 53: elsewhere, to a resolver on the device or off it, it's traffic.
    expect(judged([...passing, { ...query, dstPort: 5353 }])).toEqual([
      "radio: the app sent udp/5353 to the device itself (127.0.2.2), where the gate can't follow its traffic",
    ]);
    expect(judged([...passing, { ...query, dst: "127.0.0.1" }])).toEqual([
      "radio: the app sent udp/53 to the device itself (127.0.0.1), where the gate can't follow its traffic",
    ]);
    const offDevice: Packet = { ...query, src: "10.0.2.15", dst: "10.0.2.3", dstPort: 5353 };
    expect(judged([...passing, offDevice])).toEqual([
      "radio: the app reached 10.0.2.3 (udp/5353, 10.0.2.3), with no TLS server name, HTTP Host or lookup to name it",
    ]);
  });

  it("takes an exchange only from a send in the phase and a reply after it", () => {
    const asking = {
      ...allowlist,
      phases: allowlist.phases.map((phase) =>
        phase.phase === "radio" ? { ...phase, exchange: "stream.nightride.fm" } : phase,
      ),
    };
    // The stream opened in radio: a send and its reply there.
    expect(judge({ packets: passing, unreadable: 0 }, asking).failures).toEqual([]);
    // Opened in firstrun, only receiving late in radio: no exchange there.
    const early = connect(150, "51.81.80.97", { sni: "stream.nightride.fm" });
    const lateIn = more(early, 260, 0, 200_000);
    const withoutStream = passing.filter((packet) => !stream.includes(packet));
    const failures = judge(
      {
        packets: [...withoutStream, ...early, ...lateIn].sort((a, b) => a.time - b.time),
        unreadable: 0,
      },
      asking,
    ).failures;
    expect(failures).toContain(
      "radio: the app completed no exchange with stream.nightride.fm: no connection to it over tcp/80 or tcp/443 got bytes back",
    );
  });

  it("passes pending review when lookups nothing reached fall where the app sends nothing", () => {
    const verdict = run([...passing, ...lookup("beacon.example", 50, ["203.0.113.50"])]);
    expect(verdict.failures).toEqual([]);
    expect(verdict.review).toEqual(["launch: beacon.example"]);
    expect(formatReport(verdict)).toContain("**Passed, pending review**");
  });
});

describe("Mesh Core's port mapping", () => {
  const request = (time: number, opcode: number, options: Partial<Packet> = {}): Packet => ({
    ...base,
    time,
    dscp: APP_DSCP,
    dst: "10.0.2.2",
    srcPort: 42246,
    dstPort: 5351,
    payload: opcode === 0 ? 2 : 12,
    natPmp: { version: 0, opcode },
    ...options,
  });

  it("allows NAT-PMP's External Address and Map UDP requests to the gateway where listed, and reports them", () => {
    const verdict = run([...passing, request(140, 0), request(140.1, 1)]);
    expect(verdict.failures).toEqual([]);
    expect(verdict.phases[1]!.portMapping).toEqual({ "External Address": 1, "Map UDP": 1 });
    expect(formatReport(verdict)).toContain(
      "**Mesh Core port mapping to the local router** (NAT-PMP to the gateway, port 5351): External Address ×1, Map UDP ×1",
    );
  });

  it("fails them anywhere else, and any other request to the gateway", () => {
    const verdict = run([
      ...passing,
      request(40, 0),
      request(141, 2, { srcPort: 42249 }),
      request(142, 0, { natPmp: { version: 2, opcode: 0 }, payload: 24, srcPort: 42247 }),
      {
        ...base,
        time: 143,
        dscp: APP_DSCP,
        dst: "239.255.255.250",
        srcPort: 42248,
        dstPort: 1900,
        payload: 120,
      },
    ]);
    expect(verdict.failures).toEqual([
      "launch: the app sent udp/5351 to the local router (10.0.2.2); only the listed NAT-PMP requests may go there",
      "firstrun: the app sent udp/5351 to the local router (10.0.2.2); only the listed NAT-PMP requests may go there",
      "firstrun: the app reached 239.255.255.250 (udp/1900, 239.255.255.250), with no TLS server name, HTTP Host or lookup to name it",
    ]);
  });
});

describe("reading tshark's fields", () => {
  const row = (values: Partial<Record<(typeof TSHARK_FIELDS)[number], string>>) =>
    TSHARK_FIELDS.map((field) => values[field] ?? "").join("\t");

  it("takes only a single alert or TLS 1.3 record for a possible close_notify", () => {
    const tls = (fields: Partial<Record<(typeof TSHARK_FIELDS)[number], string>>) =>
      packetsFrom(
        row({
          "frame.time_epoch": "1797788016",
          "ip.src": "10.0.2.15",
          "ip.dst": "51.81.80.91",
          "ip.dsfield.dscp": "46",
          "ip.proto": "6",
          "tcp.len": "60",
          ...fields,
        }),
      ).packets[0]!.closeRecord;
    expect(tls({ "tls.record.content_type": "21" })).toBe(true);
    expect(tls({ "tls.record.opaque_type": "23" })).toBe(true);
    expect(tls({ "tls.record.content_type": "23" })).toBe(false);
    expect(tls({ "tls.record.content_type": "23|21" })).toBe(false);
    expect(tls({ "tls.record.content_type": "21|21" })).toBe(false);
    expect(tls({ "tls.record.opaque_type": "23|23" })).toBe(false);
    expect(tls({})).toBe(false);
  });

  it("judges every question of a query, not only its first", () => {
    const { packets } = packetsFrom(
      row({
        "frame.time_epoch": "251",
        "ip.src": GUEST,
        "ip.dst": "10.0.2.3",
        "ip.dsfield.dscp": String(APP_DSCP),
        "ip.proto": "17",
        "udp.srcport": "40000",
        "udp.dstport": "53",
        "udp.length": "70",
        ...asking("stream.nightride.fm", "Beacon.example"),
      }),
    );
    expect(packets.map((packet) => packet.queries)).toEqual([
      ["stream.nightride.fm", "beacon.example"],
    ]);
    expect(run([...passing, ...packets]).failures).toEqual([
      "radio: the app looked up beacon.example, not listed for radio",
    ]);
    // A comma inside a name isn't a separator: the listed-looking piece doesn't pass it.
    const comma = packetsFrom(
      row({
        "frame.time_epoch": "251",
        "ip.src": GUEST,
        "ip.dst": "10.0.2.3",
        "ip.dsfield.dscp": String(APP_DSCP),
        "ip.proto": "17",
        "udp.srcport": "40000",
        "udp.dstport": "53",
        ...asking("stream.nightride.fm,x.example"),
      }),
    ).packets;
    expect(comma.map((packet) => packet.queries)).toEqual([["stream.nightride.fm,x.example"]]);
    expect(run([...passing, ...comma]).failures).toEqual([
      "radio: the app looked up stream.nightride.fm,x.example, not listed for radio",
    ]);
    const lookupRow = (fields: Partial<Record<(typeof TSHARK_FIELDS)[number], string>>) =>
      packetsFrom(
        row({
          "frame.time_epoch": "251",
          "ip.src": GUEST,
          "ip.dst": "10.0.2.3",
          "ip.dsfield.dscp": String(APP_DSCP),
          "ip.proto": "17",
          "udp.srcport": "40000",
          "udp.dstport": "53",
          ...fields,
        }),
      );
    // A `|` inside one name, even at its edge, can't fake more names: names are cut by their lengths,
    // so the whole name is judged.
    for (const name of [
      "stream.nightride.fm|stream.nightride.fm",
      "|stream.nightride.fm",
      "stream.nightride.fm|",
    ]) {
      const piped = lookupRow(asking(name)).packets;
      expect(piped.map((packet) => packet.queries)).toEqual([[name]]);
      expect(run([...passing, ...piped]).failures).toEqual([
        `radio: the app looked up ${name}, not listed for radio`,
      ]);
    }
    // A header claiming more questions than were read, or a malformed message on port 53, is unreadable.
    const piped = "stream.nightride.fm|stream.nightride.fm";
    expect(
      lookupRow({
        ...asking(piped),
        "dns.count.queries": "2",
        "_ws.malformed": "[Malformed Packet: DNS]",
      }),
    ).toEqual({ packets: [], unreadable: 1 });
    expect(
      lookupRow({ ...asking("stream.nightride.fm"), "_ws.malformed": "[Malformed Packet: DNS]" }),
    ).toEqual({ packets: [], unreadable: 1 });
    // Lengths count UTF-8 bytes: a name with a curly apostrophe, as Macs name themselves, reads whole.
    const bonjour = "alex’s macbook pro._companion-link._tcp.local";
    expect(
      lookupRow(asking("stream.nightride.fm", bonjour)).packets.map((packet) => packet.queries),
    ).toEqual([["stream.nightride.fm", bonjour]]);
    // The count check alone, with nothing malformed.
    expect(lookupRow({ ...asking("stream.nightride.fm"), "dns.count.queries": "2" })).toEqual({
      packets: [],
      unreadable: 1,
    });
    // Off port 53 (mDNS), a malformed message whose names read whole is still read and judged.
    expect(
      lookupRow({
        ...asking("printer.local"),
        "udp.srcport": "5353",
        "udp.dstport": "5353",
        "_ws.malformed": "[Malformed Packet: MDNS]",
      }).packets.map((packet) => packet.queries),
    ).toEqual([["printer.local"]]);
    // Two messages in one TCP segment: their counts add up.
    const twice = lookupRow({
      ...asking("stream.nightride.fm", "beacon.example"),
      "dns.count.queries": "1|1",
      "ip.proto": "6",
      "tcp.srcport": "40000",
      "tcp.dstport": "53",
      "udp.srcport": "",
      "udp.dstport": "",
    }).packets;
    expect(twice.map((packet) => packet.queries)).toEqual([
      ["stream.nightride.fm", "beacon.example"],
    ]);
  });

  it("reads marks, payloads, TLS records, HTTP hosts and every answer, and counts what it can't read", () => {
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
          "tcp.len": "517",
          "tcp.flags.syn": "False",
          "tcp.flags.ack": "True",
          "tls.record.content_type": "22",
          "tls.handshake.extensions_server_name": "Stream.Nightride.FM",
        }),
        row({
          "frame.time_epoch": "1797788016",
          "ip.src": "10.0.2.15",
          "ip.dst": "51.81.80.91",
          "ip.dsfield.dscp": "46",
          "ip.proto": "6",
          "tcp.len": "24",
          "tcp.flags.ack": "1",
          "tcp.flags.fin": "1",
          "tls.record.opaque_type": "23",
        }),
        row({
          "frame.time_epoch": "1797788017",
          "ip.src": "10.0.2.15",
          "ip.dst": "192.200.0.109",
          "ip.dsfield.dscp": "46",
          "ip.proto": "6",
          "tcp.len": "190",
          "http.host": "controlplane.tailscale.com:80",
        }),
        row({
          "frame.time_epoch": "1797788018",
          "ip.src": "10.0.2.3",
          "ip.dst": "10.0.2.15",
          "ip.dsfield.dscp": "0",
          "ip.proto": "17",
          "udp.length": "120",
          "dns.flags.response": "1",
          ...asking("open-vsx.org"),
          "dns.a": "151.101.1.242|151.101.65.242",
        }),
        row({
          "frame.time_epoch": "1797788019",
          "ip.src": "10.0.2.15",
          "ip.dst": "1.1.1.1",
          "ip.proto": "6",
        }),
        row({ "frame.time_epoch": "1797788020" }),
        "not\ta\tcapture row",
      ].join("\n"),
    );
    expect(unreadable).toBe(2);
    expect(packets).toHaveLength(4);
    expect(packets[0]).toMatchObject({
      dscp: 46,
      protocol: "tcp",
      payload: 517,
      syn: false,
      ack: true,
      closeRecord: false,
      sni: "stream.nightride.fm",
    });
    expect(packets[1]).toMatchObject({ payload: 24, closeRecord: true, close: true });
    expect(packets[2]).toMatchObject({ host: "controlplane.tailscale.com", closeRecord: false });
    expect(packets[3]).toMatchObject({
      payload: 112,
      answer: { names: ["open-vsx.org"], addresses: ["151.101.1.242", "151.101.65.242"] },
    });
  });
});
