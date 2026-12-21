import { describe, expect, it } from "vite-plus/test";

import { CONTROL_IPV4, formatReport, judge } from "../android-outbound/outbound.mts";
import { displayFilter, processFilter } from "./analyze.mts";
import { macNetwork, PKTAP_FIELDS, type Process, pktapPacketsFrom } from "./pktap.mts";

/** tshark's DNS question columns: the names, each one's length, and the header's question count. */
const asking = (...names: string[]) => ({
  "dns.qry.name": names.join("|"),
  "dns.qry.name.len": names.map((name) => String(new TextEncoder().encode(name).length)).join("|"),
  "dns.count.queries": String(names.length),
});

const MAC = "192.168.50.10";
const network = macNetwork({
  addresses: [MAC, "127.0.0.1", "127.0.2.2"],
  resolvers: ["127.0.2.2"],
  gateway: "192.168.50.1",
  router: ["192.168.50.1"],
  ipv6: true,
});
const always = { from: 0, to: 2e9 };
const processes: ReadonlyArray<Process> = [
  { pid: 4100, path: "/Noli.app/Noli", party: "app", ...always },
  { pid: 4200, path: "/MobileSafari.app/MobileSafari", party: "browser", ...always },
  { pid: 4300, path: "/usr/libexec/assetsd", party: "system", ...always },
  // Seen only early: a later process with its PID is the Mac's.
  { pid: 4400, path: "/usr/libexec/nsurlsessiond", party: "system", from: 100, to: 200 },
];

type Fields = Partial<Record<(typeof PKTAP_FIELDS)[number], string>>;
const row = (values: Fields) => PKTAP_FIELDS.map((field) => values[field] ?? "").join("\t");
const tcp = (values: Fields): Fields => ({
  "frame.time_epoch": "1797788000",
  "ip.src": MAC,
  "ip.dst": "203.0.113.7",
  "ip.dsfield.dscp": "0",
  "ip.proto": "6",
  "tcp.srcport": "50000",
  "tcp.dstport": "443",
  "tcp.len": "0",
  "tcp.flags.syn": "1",
  ...values,
});
const read = (...rows: Fields[]) =>
  pktapPacketsFrom(rows.map(row).join("\n"), processes, network).packets;

describe("reading a PKTAP capture of the iOS Simulator", () => {
  it("names each packet's party by its process or the process it acts for", () => {
    const parties = read(
      tcp({ "frame.darwin.process_info.pid": "4100", "frame.darwin.process_info.pname": "Noli" }),
      tcp({
        "frame.darwin.process_info.pid": "77",
        "frame.darwin.process_info.pname": "nsurlsessiond",
        "frame.darwin.process_info.epid": "4100",
      }),
      tcp({ "frame.darwin.process_info.pid": "4200" }),
      tcp({ "frame.darwin.process_info.pid": "4300" }),
    ).map((packet) => packet.party);
    expect(parties).toEqual(["app", "app", "browser", "system"]);
  });

  it("drops everything the Mac sends of its own, so no report can list it", () => {
    expect(
      read(
        // A PID the simulator used long before.
        tcp({ "frame.darwin.process_info.pid": "4400" }),
        // The simulator's daemons talking to the Mac (Maestro's driver).
        tcp({ "frame.darwin.process_info.pid": "4300", "ip.dst": "127.0.0.1" }),
        // Another process on the Mac, even one called Noli.
        tcp({ "frame.darwin.process_info.pid": "9001", "frame.darwin.process_info.pname": "Noli" }),
        // Unattributed, outward.
        tcp({}),
        // A ping that isn't the control's, and a dig that isn't a marker.
        {
          ...tcp({
            "frame.darwin.process_info.pname": "ping",
            "frame.darwin.process_info.pid": "5",
          }),
          "ip.proto": "1",
        },
        {
          ...tcp({
            "frame.darwin.process_info.pname": "dig",
            "frame.darwin.process_info.pid": "6",
          }),
          ...asking("example.org"),
        },
        // An answer to someone else.
        {
          ...tcp({ "ip.src": "127.0.2.2", "ip.dst": "10.9.9.9" }),
          "dns.flags.response": "1",
          ...asking("example.org"),
          "dns.a": "203.0.113.9",
        },
      ),
    ).toEqual([]);
  });

  it("keeps the control's pings, the markers and answers to the Mac", () => {
    const kept = read(
      {
        ...tcp({ "frame.darwin.process_info.pname": "ping", "frame.darwin.process_info.pid": "5" }),
        "ip.dst": CONTROL_IPV4,
        "ip.proto": "1",
      },
      {
        ...tcp({ "frame.darwin.process_info.pname": "dig", "frame.darwin.process_info.pid": "6" }),
        "ip.src": "127.0.2.2",
        "ip.dst": "127.0.2.2",
        "ip.proto": "17",
        ...asking("noli-gate-phase-launch.invalid"),
      },
      {
        ...tcp({ "ip.src": "127.0.2.2", "ip.dst": "127.0.2.2" }),
        "ip.proto": "17",
        "dns.flags.response": "1",
        ...asking("controlplane.tailscale.com"),
        "dns.a": "192.200.0.109",
      },
      // A reply on no connection the simulator opened.
      tcp({ "ip.src": "203.0.113.7", "ip.dst": MAC, "tcp.len": "900" }),
    );
    expect(
      kept.map((packet) => [
        packet.party,
        packet.queries[0] ?? null,
        packet.answer?.names[0] ?? null,
      ]),
    ).toEqual([
      ["control", null, null],
      ["system", "noli-gate-phase-launch.invalid", null],
      ["system", null, "controlplane.tailscale.com"],
    ]);
  });

  it("gives a packet that names no process, or the kernel, its connection's party", () => {
    const appSyn = tcp({ "frame.darwin.process_info.pid": "4100" });
    const reply = (values: Fields) =>
      tcp({
        "ip.src": "203.0.113.7",
        "ip.dst": MAC,
        "tcp.srcport": "443",
        "tcp.dstport": "50000",
        "tcp.flags.syn": "0",
        ...values,
      });
    const parties = read(
      appSyn,
      // The kernel's FIN on the app's connection, and an unattributed reply on it.
      reply({ "frame.darwin.process_info.pid": "0", "tcp.flags.fin": "1" }),
      reply({ "tcp.len": "900" }),
      // A browser connection's hello, sent unattributed, and a reply naming a process never listed.
      tcp({ "tcp.srcport": "50001", "frame.darwin.process_info.pid": "4200" }),
      tcp({
        "tcp.srcport": "50001",
        "tcp.flags.syn": "0",
        "tcp.len": "500",
        "tls.handshake.extensions_server_name": "login.tailscale.com",
      }),
      tcp({
        "ip.src": "203.0.113.7",
        "ip.dst": MAC,
        "tcp.srcport": "443",
        "tcp.dstport": "50001",
        "tcp.flags.syn": "0",
        "tcp.len": "1400",
        "frame.darwin.process_info.pid": "4999",
      }),
      // The same connection long after: not the app's any more.
      reply({ "frame.time_epoch": "1797789000" }),
    ).map((packet) => packet.party);
    expect(parties).toEqual(["app", "app", "app", "browser", "browser", "browser"]);
  });

  it("judges a process whose owner couldn't be read as the app's, and lets the app's claim on a connection win", () => {
    const unknown: ReadonlyArray<Process> = [
      ...processes,
      { pid: 4500, path: "/WebKit.Networking", party: "unknown", ...always },
    ];
    const read2 = (...rows: Fields[]) =>
      pktapPacketsFrom(rows.map(row).join("\n"), unknown, network).packets.map(
        (packet) => packet.party,
      );
    expect(read2(tcp({ "frame.darwin.process_info.pid": "4500" }))).toEqual(["app"]);
    // A connection both the simulator's daemon and the app named: an unattributed packet is the app's.
    expect(
      read2(
        tcp({ "frame.darwin.process_info.pid": "4300" }),
        tcp({ "frame.darwin.process_info.pid": "4100", "tcp.flags.syn": "0" }),
        tcp({ "tcp.flags.syn": "0", "tcp.len": "400" }),
      ),
    ).toEqual(["system", "app", "app"]);
  });

  it("builds tshark's filters: the processes, then their connections and what the reader needs", () => {
    expect(processFilter([4100, 4100, 4200])).toBe(
      "frame.darwin.process_info.pid in {4100, 4200} || frame.darwin.process_info.epid in {4100, 4200}",
    );
    expect(displayFilter([4100], { tcp: [7, 9], udp: [] })).toBe(
      '(frame.darwin.process_info.pid in {4100} || frame.darwin.process_info.epid in {4100}) || tcp.stream in {7, 9} || frame.darwin.process_info.pname in {"ping", "ping6", "dig"} || (dns.flags.response == 1 && !mdns)',
    );
  });

  it("on UDP, where the Mac shares tuples, never hands the Mac's packets a simulator process's party", () => {
    const mdns = (pid: string): Fields => ({
      "frame.time_epoch": "1797788000",
      "ip.src": MAC,
      "ip.dst": "224.0.0.251",
      "ip.dsfield.dscp": "0",
      "ip.proto": "17",
      "udp.srcport": "5353",
      "udp.dstport": "5353",
      "udp.length": "60",
      "frame.darwin.process_info.pid": pid,
    });
    // The simulator's daemon and the app share the tuple with the Mac's mDNSResponder.
    expect(read(mdns("4300"), mdns("4100"), mdns("9001")).map((packet) => packet.party)).toEqual([
      "system",
      "app",
    ]);
  });

  it("never stretches a connection's party across a long silence: a reused tuple is another socket", () => {
    const at = (time: number, pid?: string): Fields =>
      tcp({
        "frame.time_epoch": String(time),
        "tcp.flags.syn": "0",
        "tcp.len": "100",
        ...(pid === undefined ? {} : { "frame.darwin.process_info.pid": pid }),
      });
    // The app on this tuple at 0 s and 600 s; a packet naming no process at 300 s is no one's.
    expect(read(at(0, "4100"), at(300), at(600, "4100")).map((packet) => packet.time)).toEqual([
      0, 600,
    ]);
    // Out of order in the capture, the same: a Mac packet in the silence is no one's.
    expect(
      read(at(600, "4100"), at(0, "4100"), at(300, "9001")).map((packet) => packet.time),
    ).toEqual([600, 0]);
  });

  it("counts unreadable rows", () => {
    const { unreadable } = pktapPacketsFrom(
      ["not\ta\trow", row(tcp({ "ip.dsfield.dscp": "" }))].join("\n"),
      processes,
      network,
    );
    expect(unreadable).toBe(2);
  });

  it("judges the app by its process, and reports none of the Mac's traffic", () => {
    const marker = (name: string, time: number): Fields => ({
      "frame.time_epoch": String(time),
      "ip.src": "127.0.2.2",
      "ip.dst": "127.0.2.2",
      "ip.dsfield.dscp": "0",
      "ip.proto": "17",
      "udp.srcport": "53000",
      "udp.dstport": "53",
      "udp.length": "60",
      ...asking(`noli-gate-phase-${name}.invalid`),
      "frame.darwin.process_info.pid": "6",
      "frame.darwin.process_info.pname": "dig",
    });
    const ping = (time: number, dst: string, ipv6 = false): Fields => ({
      "frame.time_epoch": String(time),
      ...(ipv6
        ? { "ipv6.src": "fd00::10", "ipv6.dst": dst, "ipv6.tclass.dscp": "0", "ipv6.nxt": "58" }
        : { "ip.src": MAC, "ip.dst": dst, "ip.dsfield.dscp": "0", "ip.proto": "1" }),
      "frame.darwin.process_info.pid": "5",
      "frame.darwin.process_info.pname": ipv6 ? "ping6" : "ping",
    });
    const rows = [
      ping(1, CONTROL_IPV4),
      ping(1, "2001:db8::1", true),
      marker("launch", 10),
      marker("firstrun", 20),
      tcp({
        "frame.time_epoch": "25",
        "frame.darwin.process_info.pid": "4100",
        "tcp.len": "300",
        "tcp.flags.syn": "0",
        "tls.handshake.extensions_server_name": "controlplane.tailscale.com",
      }),
      tcp({
        "frame.time_epoch": "26",
        "ip.dst": "198.51.100.4",
        "frame.darwin.process_info.pid": "9001",
        "tcp.len": "300",
        "tcp.flags.syn": "0",
        "tls.handshake.extensions_server_name": "private.example",
      }),
      ping(29, CONTROL_IPV4),
      ping(29, "2001:db8::1", true),
      marker("end", 30),
    ];
    const capture = pktapPacketsFrom(rows.map(row).join("\n"), processes, network);
    const allowlist = {
      phases: [
        { phase: "launch", appTraffic: false, minSeconds: 0, minAppBytesIn: 0, steps: "", why: "" },
        {
          phase: "firstrun",
          appTraffic: false,
          minSeconds: 0,
          minAppBytesIn: 0,
          steps: "",
          why: "",
        },
      ],
      hosts: [
        {
          phase: "firstrun",
          name: "controlplane.tailscale.com",
          transport: ["tcp" as const],
          why: "",
        },
      ],
      browser: [],
      gateway: [],
      reviewed: [],
    };
    const verdict = judge(capture, allowlist, network);
    expect(verdict.failures).toEqual([]);
    const report = formatReport(verdict);
    expect(report).toContain("controlplane.tailscale.com");
    expect(report).not.toContain("private.example");
    expect(report).not.toContain("198.51.100.4");
  });
});
