/**
 * The dynamic outbound gate's judgement (PORT-PLAN.md §10.2) over an emulator capture. run.mts marks
 * the app's packets, the browser's and a control's with their own DSCP, by UID, and starts each
 * phase with a lookup of noli-gate-phase-<name>.invalid (RFC 6761), so the capture carries its phases.
 */
import type { OutboundAllowlist, Transport } from "../../../../scripts/lib/outbound-allowlist.ts";
import { hostMatches } from "../../../../scripts/lib/outbound-hosts.ts";

export const APP_DSCP = 46;
export const BROWSER_DSCP = 34;
/** The shell's control pings, proof the marks reach the capture over each family. */
export const CONTROL_DSCP = 10;
export const CONTROL_IPV4 = "192.0.2.1";
export const CONTROL_IPV6 = "2001:db8::1";
export const MARKER_PREFIX = "noli-gate-phase-";
export const MARKER_SUFFIX = ".invalid";
/** The marker that closes the last phase. */
export const END_PHASE = "end";
/** The emulator's resolver; the app may ask it, and only it, for names. */
export const RESOLVERS: ReadonlyArray<string> = ["10.0.2.3", "fec0::3"];
/** The emulator's default gateway, the guest's stand-in for a home router. */
export const GATEWAY = "10.0.2.2";
// The router's other addresses: the app may send it nothing but the gateway's listed NAT-PMP.
const ROUTER: ReadonlyArray<string> = [GATEWAY, "fec0::2", "fe80::2"];

/** Where a capture was taken: the device's own addresses, its resolvers and its router. */
export interface Network {
  /** The device's own addresses, known in advance; the control pings' sources join them. */
  readonly guests: ReadonlyArray<string>;
  /** An IPv6 prefix whose marked senders are the device's own too, or null. */
  readonly guestPrefix6: string | null;
  /** The resolvers the app may ask, and only them; a marker is a lookup sent to one. */
  readonly resolvers: ReadonlyArray<string>;
  /** The default gateway, where the listed NAT-PMP requests may go. */
  readonly gateway: string;
  /** Every address of the router: the app may send it nothing else. */
  readonly router: ReadonlyArray<string>;
  /** Whether lookups nothing reached are the device's alone, for a person to review. */
  readonly reviewsLookups: boolean;
  /**
   * Whether every answer in the capture is the device's, to name connections by. Where they're
   * mixed with another host's, a connection that carried data must name itself, and only names
   * the allowlist lists name the rest, so no other host's lookups show.
   */
  readonly trustsLookups: boolean;
  /** The address families it routes, each of which the control's pings must prove. */
  readonly families: ReadonlyArray<"IPv4" | "IPv6">;
}

/** The Android emulator: the guest at 10.0.2.15 and fec0::/64, its resolver and gateway. */
export const EMULATOR: Network = {
  guests: ["10.0.2.15"],
  guestPrefix6: "fec0::",
  resolvers: RESOLVERS,
  gateway: GATEWAY,
  router: ROUTER,
  reviewsLookups: true,
  trustsLookups: true,
  families: ["IPv4", "IPv6"],
};
// NAT-PMP's request sizes by opcode (RFC 6886): External Address, Map UDP, Map TCP.
const NAT_PMP_REQUEST_BYTES: Readonly<Record<number, number>> = { 0: 2, 1: 12, 2: 12 };
const NAT_PMP_NAMES: Readonly<Record<number, string>> = {
  0: "External Address",
  1: "Map UDP",
  2: "Map TCP",
};
/** How long after its phase a connection may still receive a late reply. It may send nothing more. */
export const GRACE_SECONDS = 5;
/** What a connection may still receive in all later phases together, past the grace: a server's closing frames. */
export const LATE_BYTES_IN = 4 * 1024;
/** How near a FIN or RST a record counts as the connection's goodbye (TLS 1.3 encrypts its alerts). */
export const TEARDOWN_SECONDS = 2;
/** How old a lookup's answer may be and still name a connection. */
export const ANSWER_SECONDS = 600;
/** What the browser must receive from its page in the phase: far more than a handshake or an error. */
export const PAGE_BYTES_IN = 64 * 1024;
/** The largest record next to a close that still counts as its goodbye (TLS 1.3's close_notify is 24).
 * A connection gets one, however many it sends. */
export const CLOSE_RECORD_BYTES = 128;
// TLS's alert record type, which a TLS 1.2 close_notify shows in the clear.
const TLS_ALERT = "21";

export interface Packet {
  readonly time: number;
  readonly src: string;
  readonly dst: string;
  readonly dscp: number;
  readonly protocol: Transport | "icmp" | "other";
  readonly srcPort: number | null;
  readonly dstPort: number | null;
  /** Application bytes: TCP's segment length, or UDP's payload. */
  readonly payload: number;
  readonly syn: boolean;
  readonly ack: boolean;
  /** A FIN or RST: the connection closing. */
  readonly close: boolean;
  /** A single TLS record that may be a close_notify, as a goodbye must be: a TLS 1.2 alert, or a
   * TLS 1.3 record, whose type is encrypted. Cleartext, TLS 1.2 data or two records never are. */
  readonly closeRecord: boolean;
  /** Every question of a DNS query, usually one; empty for a response or anything else. */
  readonly queries: ReadonlyArray<string>;
  /** A DNS response's questions and every address it answered, credited to each question. */
  readonly answer: {
    readonly names: ReadonlyArray<string>;
    readonly addresses: ReadonlyArray<string>;
  } | null;
  readonly sni: string | null;
  /** A plain HTTP request's Host. */
  readonly host: string | null;
  /** A NAT-PMP request's version and opcode. */
  readonly natPmp: { readonly version: number; readonly opcode: number } | null;
  /** Who sent it, when a reader attributes packets by process; otherwise its DSCP mark decides. */
  readonly party?: Party | "control";
}

export type Party = "app" | "browser" | "system";

export interface Flow {
  readonly party: Party;
  readonly protocol: Transport;
  readonly src: string;
  readonly dst: string;
  readonly dstPort: number | null;
  readonly opened: number;
  /** The TLS server name or HTTP Host it sent; without one, the recent lookups that answered its address. */
  readonly names: ReadonlyArray<string>;
  readonly namedBy: "sni" | "host" | "lookup" | "none";
  readonly packets: number;
  readonly bytesOut: number;
  readonly bytesIn: number;
  /** Each packet's data, when: bytes sent, or bytes received. */
  readonly pieces: ReadonlyArray<{
    readonly time: number;
    readonly out: number;
    readonly in: number;
    /** It was a single TLS record that may be a close_notify. */
    readonly closeRecord: boolean;
  }>;
  /** When it sent or received a FIN or RST. */
  readonly closes: ReadonlyArray<number>;
}

export interface PhaseReport {
  readonly phase: string;
  readonly seconds: number;
  readonly flows: Readonly<Record<Party, ReadonlyArray<Flow>>>;
  /** Names the app itself asked the resolver for. */
  readonly appLookups: ReadonlyArray<string>;
  /** Mesh Core's NAT-PMP requests to the local router, by request name. */
  readonly portMapping: Readonly<Record<string, number>>;
  /** Names looked up (by any UID: lookups carry the resolver's) whose addresses no flow reached. */
  readonly unreached: ReadonlyArray<string>;
  /** Of those, the ones a person reviewed and found to be Android's own. */
  readonly reviewed: ReadonlyArray<string>;
}

export interface Verdict {
  readonly failures: ReadonlyArray<string>;
  readonly phases: ReadonlyArray<PhaseReport>;
  /** Unlisted lookups nothing reached, outside the sign-in phase: no UID, so a person reviews them. */
  readonly review: ReadonlyArray<string>;
}

// tshark's -T fields columns, in this order (analyze.mts passes them).
export const TSHARK_FIELDS = [
  "frame.time_epoch",
  "ip.src",
  "ip.dst",
  "ipv6.src",
  "ipv6.dst",
  "ip.dsfield.dscp",
  "ipv6.tclass.dscp",
  "ip.proto",
  "ipv6.nxt",
  "tcp.srcport",
  "tcp.dstport",
  "udp.srcport",
  "udp.dstport",
  "tcp.len",
  "udp.length",
  "tcp.flags.syn",
  "tcp.flags.ack",
  "tcp.flags.fin",
  "tcp.flags.reset",
  "tls.record.content_type",
  // TLS 1.3 shows its encrypted records' type here instead.
  "tls.record.opaque_type",
  "dns.flags.response",
  "dns.qry.name",
  "dns.a",
  "dns.aaaa",
  "tls.handshake.extensions_server_name",
  "http.host",
  "nat-pmp.version",
  "nat-pmp.opcode",
  // Each DNS message's question count, from its header, and each question name's length.
  "dns.count.queries",
  "dns.qry.name.len",
  "_ws.malformed",
] as const;
type Field = (typeof TSHARK_FIELDS)[number];

const truthy = (value: string) => value === "1" || value === "True" || value === "true";

/**
 * Reads tshark's `-T fields -E separator=/t -E occurrence=a -E aggregator=|` output. A field's
 * first value is the outer header's. Rows that aren't IP are skipped; a row that can't be read,
 * or an IP packet without a numeric DSCP, is counted, and fails the gate.
 */
export function packetsFrom(output: string): {
  readonly packets: ReadonlyArray<Packet>;
  readonly unreadable: number;
} {
  const packets: Packet[] = [];
  let unreadable = 0;
  for (const line of output.split("\n")) {
    if (line === "") continue;
    const columns = line.split("\t");
    const packet = columns.length === TSHARK_FIELDS.length ? packetFrom(columns) : "unreadable";
    if (packet === "unreadable") unreadable += 1;
    else if (packet !== null) packets.push(packet);
  }
  return { packets, unreadable };
}

const numbers = (parts: ReadonlyArray<string>) =>
  parts.filter((value) => value !== "").map((value) => Number(value));

/**
 * A row's DNS question names, lower-cased. tshark escapes neither `|` nor `,` inside a name, so the
 * joined names are cut by each one's length, and must add up to the headers' question counts. On
 * port 53, where the app's lookups are judged, a malformed message is unreadable too.
 */
function questionNames(
  columns: ReadonlyArray<string>,
  values: (name: Field) => ReadonlyArray<string>,
): ReadonlyArray<string> | "unreadable" {
  // tshark's lengths count UTF-8 bytes (a Mac's Bonjour name has a curly apostrophe), so cut bytes.
  const joined = new TextEncoder().encode(columns[TSHARK_FIELDS.indexOf("dns.qry.name")]!);
  const text = new TextDecoder();
  const PIPE = 0x7c;
  const lengths = numbers(values("dns.qry.name.len"));
  const asked = numbers(values("dns.count.queries")).reduce((sum, count) => sum + count, 0);
  if (lengths.length !== asked) return "unreadable";
  const names: string[] = [];
  let at = 0;
  for (const length of lengths) {
    if (names.length > 0 && joined[at++] !== PIPE) return "unreadable";
    if (at + length > joined.length) return "unreadable";
    names.push(text.decode(joined.subarray(at, at + length)));
    at += length;
  }
  if (at !== joined.length) return "unreadable";
  const ports = [
    ...values("tcp.srcport"),
    ...values("tcp.dstport"),
    ...values("udp.srcport"),
    ...values("udp.dstport"),
  ];
  if (
    names.length > 0 &&
    ports.includes("53") &&
    columns[TSHARK_FIELDS.indexOf("_ws.malformed")] !== ""
  ) {
    return "unreadable";
  }
  return names.map((name) => name.toLowerCase());
}

/** One row's columns, in TSHARK_FIELDS' order and maybe more after: null if it isn't IP. */
export function packetFrom(columns: ReadonlyArray<string>): Packet | null | "unreadable" {
  const time = Number(columns[0]);
  if (columns.length < TSHARK_FIELDS.length || !Number.isFinite(time)) return "unreadable";
  const values = (name: Field) => columns[TSHARK_FIELDS.indexOf(name)]!.split(/[|,]/);
  const field = (name: Field) => values(name)[0] ?? "";
  const src = field("ip.src") || field("ipv6.src");
  const dst = field("ip.dst") || field("ipv6.dst");
  if (src === "" && dst === "") return null;
  const dscp = Number(field("ip.dsfield.dscp") || field("ipv6.tclass.dscp") || Number.NaN);
  const next = field("ip.proto") || field("ipv6.nxt");
  if (src === "" || dst === "" || !Number.isInteger(dscp) || next === "") {
    return "unreadable";
  }
  const protocol =
    next === "6" ? "tcp" : next === "17" ? "udp" : next === "1" || next === "58" ? "icmp" : "other";
  const port = (value: string) => (value === "" ? null : Number(value));
  const names = questionNames(columns, values);
  if (names === "unreadable") return "unreadable";
  const response = truthy(field("dns.flags.response"));
  const plainTypes = values("tls.record.content_type").filter((value) => value !== "");
  const opaqueTypes = values("tls.record.opaque_type").filter((value) => value !== "");
  return {
    time,
    src,
    dst,
    dscp,
    protocol,
    srcPort: port(field("tcp.srcport") || field("udp.srcport")),
    dstPort: port(field("tcp.dstport") || field("udp.dstport")),
    payload:
      protocol === "tcp"
        ? Number(field("tcp.len") || 0)
        : protocol === "udp"
          ? Math.max(0, Number(field("udp.length") || 8) - 8)
          : 0,
    syn: truthy(field("tcp.flags.syn")),
    ack: truthy(field("tcp.flags.ack")),
    close: truthy(field("tcp.flags.fin")) || truthy(field("tcp.flags.reset")),
    closeRecord:
      plainTypes.length + opaqueTypes.length === 1 &&
      (plainTypes[0] === TLS_ALERT || opaqueTypes.length === 1),
    queries: response ? [] : names,
    answer:
      names.length > 0 && response
        ? {
            names,
            addresses: [...values("dns.a"), ...values("dns.aaaa")].filter((value) => value !== ""),
          }
        : null,
    sni: field("tls.handshake.extensions_server_name").toLowerCase() || null,
    host: field("http.host").toLowerCase().replace(/:\d+$/, "") || null,
    natPmp:
      field("nat-pmp.version") === "" || field("nat-pmp.opcode") === ""
        ? null
        : { version: Number(field("nat-pmp.version")), opcode: Number(field("nat-pmp.opcode")) },
  };
}

const partyOf = ({ party, dscp }: Packet): Party | "control" =>
  party ??
  (dscp === APP_DSCP
    ? "app"
    : dscp === BROWSER_DSCP
      ? "browser"
      : dscp === CONTROL_DSCP
        ? "control"
        : "system");
const markerName = ({ queries }: Packet) =>
  queries.length === 1 &&
  queries[0]!.startsWith(MARKER_PREFIX) &&
  queries[0]!.endsWith(MARKER_SUFFIX)
    ? queries[0]!.slice(MARKER_PREFIX.length, -MARKER_SUFFIX.length)
    : null;

interface Building {
  party: Party;
  protocol: Transport;
  src: string;
  srcPort: number | null;
  dst: string;
  dstPort: number | null;
  opened: number;
  sni: string | null;
  host: string | null;
  packets: number;
  bytesOut: number;
  bytesIn: number;
  pieces: Array<{ time: number; out: number; in: number; closeRecord: boolean }>;
  closes: number[];
}

/** Judges the app's traffic in each phase against the allowlist, and reports every party's. */
export function judge(
  capture: { readonly packets: ReadonlyArray<Packet>; readonly unreadable: number },
  allowlist: OutboundAllowlist,
  network: Network = EMULATOR,
): Verdict {
  const failures: string[] = [];
  const { packets } = capture;
  if (packets.length === 0) return { failures: ["the capture is empty"], phases: [], review: [] };
  if (capture.unreadable > 0) failures.push(`${capture.unreadable} capture rows could not be read`);

  // The guest is 10.0.2.15, and over IPv6 whichever addresses its control pings came from and any
  // other address on the guest's prefix that sent marked packets (a temporary address, say). Never
  // the router or the resolver, and never off the prefix, so a server can't mark its way in.
  const guests = new Set(network.guests);
  for (const packet of packets) {
    if (
      packet.dscp === CONTROL_DSCP &&
      (packet.dst === CONTROL_IPV4 || packet.dst === CONTROL_IPV6)
    ) {
      guests.add(packet.src);
    }
  }
  for (const packet of packets) {
    if (
      partyOf(packet) !== "system" &&
      network.guestPrefix6 !== null &&
      packet.src.startsWith(network.guestPrefix6) &&
      !network.router.includes(packet.src) &&
      !network.resolvers.includes(packet.src)
    ) {
      guests.add(packet.src);
    }
  }
  const isGuest = (address: string) => guests.has(address);
  // A marker is Android's own lookup, through its resolver: never the app's.
  const isMarker = (packet: Packet) =>
    markerName(packet) !== null &&
    isGuest(packet.src) &&
    network.resolvers.includes(packet.dst) &&
    partyOf(packet) !== "app";
  const markers: Array<{ readonly name: string; readonly time: number }> = [];
  for (const packet of packets) {
    const name = markerName(packet);
    if (name !== null && isMarker(packet) && !markers.some((marker) => marker.name === name)) {
      markers.push({ name, time: packet.time });
    }
  }
  const expected = [...allowlist.phases.map((phase) => phase.phase), END_PHASE];
  const found = markers.map((marker) => marker.name);
  if (found.join() !== expected.join()) {
    failures.push(`the capture's phases are [${found.join(", ")}], not [${expected.join(", ")}]`);
    return { failures, phases: [], review: [] };
  }
  const start = markers[0]!.time;
  const end = markers.at(-1)!.time;
  const phaseAt = (time: number) => {
    const index = markers.findIndex(
      (marker, at) =>
        at < markers.length - 1 && marker.time <= time && time < markers[at + 1]!.time,
    );
    return index === -1 ? null : markers[index]!.name;
  };
  const phaseEnd = (name: string) =>
    markers[markers.findIndex((marker) => marker.name === name) + 1]!.time;
  // A name another host's lookups may have given: only an allowlist entry, word for word, so no
  // name they looked up (one a wildcard would match, say) can show.
  const listedAnywhere = (name: string) =>
    [...allowlist.hosts, ...allowlist.browser].some((host) => host.name === name);
  const listed = (phase: string, names: ReadonlyArray<string>) =>
    allowlist.hosts.filter(
      (host) => host.phase === phase && names.some((name) => hostMatches(host.name, name)),
    );

  const answers: Array<{ readonly time: number; readonly name: string; readonly address: string }> =
    [];
  const lookups: Array<{ readonly time: number; readonly name: string }> = [];
  const appLookups: Array<{ readonly time: number; readonly name: string }> = [];
  const controls = { before: new Set<string>(), last: new Set<string>() };
  const portMappings: Array<{ readonly time: number; readonly opcode: number }> = [];
  const routerFailures = new Set<string>();
  const local = new Set<string>();
  // Where the app asked a resolver from: the ports its answers may come back to.
  const askedFrom = new Set<string>();
  const lastPhase = markers.at(-2)!;
  const done: Building[] = [];
  const open = new Map<string, Building>();
  const tuple = (
    protocol: string,
    a: string,
    aPort: number | null,
    b: string,
    bPort: number | null,
  ) => `${protocol} ${a} ${aPort} ${b} ${bPort}`;

  for (const packet of packets) {
    // Every question of a response is credited with every address it answered: a flow to any of
    // them is checked against each name it may be.
    if (packet.answer !== null) {
      for (const name of packet.answer.names) {
        for (const address of packet.answer.addresses) {
          answers.push({ time: packet.time, name, address });
        }
      }
    }
    const party = partyOf(packet);
    // Marked from any address is the guest's own; to the guest is a reply, whatever DSCP it carries.
    // A lookup to a resolver on the device itself (a VPN's, on a Mac) is outgoing too.
    const toDevice =
      isGuest(packet.dst) &&
      !(
        packet.queries.length > 0 &&
        packet.dstPort === 53 &&
        network.resolvers.includes(packet.dst)
      );
    const outgoing = !toDevice && (isGuest(packet.src) || party !== "system");
    // The app talking to the device itself (a local proxy or forwarder, say) goes where the gate
    // can't follow, over any protocol. Only its lookups to a resolver there, and their answers, may.
    // An answer is exempt only from a resolver's port 53, to a port the app asked it from.
    const fromResolver =
      packet.answer !== null &&
      packet.srcPort === 53 &&
      network.resolvers.includes(packet.src) &&
      askedFrom.has(`${packet.src} ${packet.dstPort}`);
    if (party === "app" && toDevice && isGuest(packet.src) && !fromResolver) {
      local.add(
        `${phaseAt(packet.time) ?? "outside every phase"}: the app sent ${packet.protocol}${packet.dstPort === null ? "" : `/${packet.dstPort}`} to the device itself (${packet.dst}), where the gate can't follow its traffic`,
      );
    }
    if (outgoing && party === "control") {
      const family =
        packet.dst === CONTROL_IPV4 ? "IPv4" : packet.dst === CONTROL_IPV6 ? "IPv6" : null;
      if (family !== null && packet.time < start) controls.before.add(family);
      if (family !== null && packet.time >= lastPhase.time && packet.time < end)
        controls.last.add(family);
      continue;
    }
    if (isMarker(packet)) continue;
    // The app's lookups are DNS only on port 53: a DNS-shaped packet elsewhere is judged as traffic.
    // Every question is judged: one message can ask several. Only over UDP or TCP: ICMP quoting a
    // query (an error about one) is the app sending ICMP.
    if (
      outgoing &&
      packet.queries.length > 0 &&
      (packet.protocol === "udp" || packet.protocol === "tcp") &&
      (party !== "app" || packet.dstPort === 53)
    ) {
      const asked = packet.queries.map((name) => ({ time: packet.time, name }));
      if (party === "app") {
        appLookups.push(...asked);
        askedFrom.add(`${packet.dst} ${packet.srcPort}`);
        if (!network.resolvers.includes(packet.dst)) {
          failures.push(
            `${phaseAt(packet.time) ?? "outside every phase"}: the app asked ${packet.dst}, not the device's resolver, for ${packet.queries.join(", ")}`,
          );
        }
      } else {
        lookups.push(...asked);
      }
      continue;
    }
    if (outgoing) {
      if (packet.protocol === "icmp" || packet.protocol === "other") {
        if (party === "app") {
          failures.push(
            `${phaseAt(packet.time) ?? "outside every phase"}: the app sent ${packet.protocol === "icmp" ? "ICMP" : "a packet that is neither TCP nor UDP"} to ${packet.dst}`,
          );
        }
        continue;
      }
      // Mesh Core's port mapping, allowed only as listed: anything else to the gateway is judged below.
      const phase = phaseAt(packet.time);
      const natPmp = packet.natPmp;
      if (
        party === "app" &&
        packet.protocol === "udp" &&
        packet.dst === network.gateway &&
        natPmp !== null &&
        natPmp.version === 0 &&
        packet.payload === NAT_PMP_REQUEST_BYTES[natPmp.opcode] &&
        allowlist.gateway.some(
          (request) =>
            request.phase === phase &&
            request.port === packet.dstPort &&
            request.opcodes.includes(natPmp.opcode),
        )
      ) {
        portMappings.push({ time: packet.time, opcode: natPmp.opcode });
        continue;
      }
      if (party === "app" && network.router.includes(packet.dst)) {
        routerFailures.add(
          `${phase ?? "outside every phase"}: the app sent ${packet.protocol}/${packet.dstPort} to the local router (${packet.dst}); only the listed NAT-PMP requests may go there`,
        );
        continue;
      }
      // Control packets went their own way above.
      const sender = party as Party;
      const key = tuple(packet.protocol, packet.src, packet.srcPort, packet.dst, packet.dstPort);
      let flow = open.get(key);
      // A new connection on a reused tuple, or another party's socket on it, starts a new flow.
      if (flow !== undefined && (flow.party !== sender || (packet.syn && !packet.ack))) {
        done.push(flow);
        flow = undefined;
      }
      if (flow === undefined) {
        flow = {
          party: sender,
          protocol: packet.protocol,
          src: packet.src,
          srcPort: packet.srcPort,
          dst: packet.dst,
          dstPort: packet.dstPort,
          opened: packet.time,
          sni: null,
          host: null,
          packets: 0,
          bytesOut: 0,
          bytesIn: 0,
          pieces: [],
          closes: [],
        };
        open.set(key, flow);
      }
      flow.packets += 1;
      if (packet.close) flow.closes.push(packet.time);
      flow.sni ??= packet.sni;
      flow.host ??= packet.host;
      if (packet.payload > 0) {
        flow.bytesOut += packet.payload;
        flow.pieces.push({
          time: packet.time,
          out: packet.payload,
          in: 0,
          closeRecord: packet.closeRecord,
        });
      }
      continue;
    }
    if (isGuest(packet.dst) && (packet.protocol === "tcp" || packet.protocol === "udp")) {
      const flow = open.get(
        tuple(packet.protocol, packet.dst, packet.dstPort, packet.src, packet.srcPort),
      );
      if (flow !== undefined && packet.close) flow.closes.push(packet.time);
      if (flow !== undefined && packet.payload > 0) {
        flow.bytesIn += packet.payload;
        flow.pieces.push({
          time: packet.time,
          out: 0,
          in: packet.payload,
          closeRecord: packet.closeRecord,
        });
      }
    }
  }

  const flows = [...done, ...open.values()].map((flow): Flow => {
    const base = {
      party: flow.party,
      protocol: flow.protocol,
      src: flow.src,
      dst: flow.dst,
      dstPort: flow.dstPort,
      opened: flow.opened,
      packets: flow.packets,
      bytesOut: flow.bytesOut,
      bytesIn: flow.bytesIn,
      pieces: flow.pieces,
      closes: flow.closes,
    };
    if (flow.sni !== null) return { ...base, names: [flow.sni], namedBy: "sni" };
    if (flow.host !== null) return { ...base, names: [flow.host], namedBy: "host" };
    const looked = [
      ...new Set(
        answers
          .filter(
            (answer) =>
              answer.address === flow.dst &&
              answer.time <= flow.opened &&
              answer.time >= flow.opened - ANSWER_SECONDS,
          )
          .map((answer) => answer.name)
          .filter((name) => network.trustsLookups || listedAnywhere(name)),
      ),
    ].sort();
    if (!network.trustsLookups && flow.bytesOut > 0) return { ...base, names: [], namedBy: "none" };
    return looked.length > 0
      ? { ...base, names: looked, namedBy: "lookup" }
      : { ...base, names: [], namedBy: "none" };
  });

  for (const failure of routerFailures) failures.push(failure);
  for (const failure of local) failures.push(failure);
  // One small TLS record the app sends where the connection may no longer carry data, next to a
  // FIN or RST, is its goodbye (a close_notify), not a request. Cleartext is never a goodbye.
  const goodbye = (flow: Flow, phase: string) =>
    flow.pieces.find((piece) => {
      const where = phaseAt(piece.time) ?? END_PHASE;
      return (
        piece.out > 0 &&
        piece.out <= CLOSE_RECORD_BYTES &&
        piece.closeRecord &&
        where !== phase &&
        !stillAllowed(where, flow) &&
        flow.closes.some((close) => Math.abs(close - piece.time) <= TEARDOWN_SECONDS)
      );
    });
  // Names from lookups are only candidates: an address can serve several hosts. A connection that
  // carried data must be allowed under each; one that sent none revealed only the address.
  const permitted = (phase: string, flow: Flow) =>
    flow.namedBy === "lookup" && flow.bytesOut > 0
      ? flow.names.every((name) => listed(phase, [name]).length > 0)
      : listed(phase, flow.names).length > 0;
  const carries = (phase: string, flow: Flow) =>
    listed(phase, flow.names).some((host) => host.transport.includes(flow.protocol));
  // A later phase lets a connection carry data only if it would let it open there.
  const stillAllowed = (phase: string, flow: Flow) =>
    phase !== END_PHASE && permitted(phase, flow) && carries(phase, flow);
  const describe = (flow: Flow) =>
    `${flow.names.join(" / ") || flow.dst} (${flow.protocol}/${flow.dstPort}, ${flow.dst})`;
  for (const flow of flows) {
    const phase = phaseAt(flow.opened);
    if (flow.party === "browser") {
      if (phase !== null && !allowlist.browser.some((host) => host.phase === phase)) {
        failures.push(
          `${phase}: the browser opened ${describe(flow)}; only the sign-in phase opens it`,
        );
      }
      continue;
    }
    if (flow.party !== "app") continue;
    if (phase === null) {
      failures.push(`the app reached ${describe(flow)} outside every phase`);
      continue;
    }
    if (flow.namedBy === "none") {
      failures.push(
        `${phase}: the app reached ${describe(flow)}, with no TLS server name, HTTP Host or lookup to name it`,
      );
      continue;
    }
    if (!permitted(phase, flow)) {
      const reason =
        flow.namedBy === "lookup" && listed(phase, flow.names).length > 0
          ? `its address also answered for hosts not listed for ${phase}`
          : `not listed for ${phase}`;
      failures.push(`${phase}: the app reached ${describe(flow)}, ${reason}`);
      continue;
    }
    if (!carries(phase, flow)) {
      failures.push(
        `${phase}: the app reached ${describe(flow)} over ${flow.protocol}, which no entry for it lists`,
      );
      continue;
    }
    // A connection kept open across phases may carry data only where it would be allowed to open.
    // Past its phase it may send its one goodbye, and receive a late reply in the grace and, over
    // all later phases together, a little after.
    const graceEnd = phaseEnd(phase) + GRACE_SECONDS;
    const farewell = goodbye(flow, phase);
    const later = new Map<string, { out: number; in: number }>();
    let lateIn = 0;
    for (const piece of flow.pieces) {
      const where = phaseAt(piece.time) ?? END_PHASE;
      if (where === phase || piece === farewell) continue;
      if (stillAllowed(where, flow)) continue;
      if (piece.in > 0 && piece.time < graceEnd) continue;
      const sum = later.get(where) ?? { out: 0, in: 0 };
      sum.out += piece.out > 0 ? 1 : 0;
      sum.in += piece.in;
      lateIn += piece.in;
      later.set(where, sum);
    }
    for (const [where, sum] of later) {
      if (sum.out > 0 || (sum.in > 0 && lateIn > LATE_BYTES_IN)) {
        failures.push(
          `${where}: the app kept using ${describe(flow)}, opened in ${phase}: ${sum.out} packet(s) of data out, ${sum.in} bytes in`,
        );
      }
    }
  }
  for (const lookup of appLookups) {
    const phase = phaseAt(lookup.time);
    if (phase === null) failures.push(`the app looked up ${lookup.name} outside every phase`);
    else if (listed(phase, [lookup.name]).length === 0) {
      failures.push(`${phase}: the app looked up ${lookup.name}, not listed for ${phase}`);
    }
  }
  for (const family of network.families) {
    if (!controls.before.has(family) || !controls.last.has(family)) {
      failures.push(
        `the control's ${family} marks are missing from the capture's start or end, so the app's marks may not have reached it`,
      );
    }
  }

  const reviewedNames = new Set(allowlist.reviewed.map((lookup) => lookup.name));
  const unreachedIn = (inside: (time: number) => boolean, reached: ReadonlySet<string>) =>
    !network.reviewsLookups
      ? []
      : [
          ...new Set(
            lookups
              .filter((lookup) => inside(lookup.time) && !reached.has(lookup.name))
              .map((lookup) => lookup.name),
          ),
        ].sort();
  const phases = markers.slice(0, -1).map((marker, index): PhaseReport => {
    const until = markers[index + 1]!.time;
    const inside = (time: number) => time >= marker.time && time < until;
    const opened = flows.filter((flow) => inside(flow.opened));
    const reached = new Set(opened.flatMap((flow) => flow.names));
    const unreached = unreachedIn(inside, reached);
    return {
      phase: marker.name,
      seconds: until - marker.time,
      flows: {
        app: opened.filter((flow) => flow.party === "app"),
        browser: opened.filter((flow) => flow.party === "browser"),
        system: opened.filter((flow) => flow.party === "system"),
      },
      appLookups: [
        ...new Set(appLookups.filter((lookup) => inside(lookup.time)).map((lookup) => lookup.name)),
      ].sort(),
      portMapping: Object.fromEntries(
        Object.entries(NAT_PMP_NAMES)
          .map(([opcode, name]) => [
            name,
            portMappings.filter(
              (request) => inside(request.time) && request.opcode === Number(opcode),
            ).length,
          ])
          .filter(([, count]) => count !== 0),
      ),
      unreached: unreached.filter((name) => !reviewedNames.has(name)),
      reviewed: unreached.filter((name) => reviewedNames.has(name)),
    };
  });
  for (const phase of allowlist.phases) {
    const report = phases.find((candidate) => candidate.phase === phase.phase)!;
    if (report.seconds < phase.minSeconds) {
      failures.push(
        `${phase.phase}: lasted ${Math.round(report.seconds)} s, under its ${phase.minSeconds} s`,
      );
    }
    // Only what arrived inside the phase, from hosts listed for it, counts: wherever the connection
    // opened, but not a previous phase's late reply.
    const inPhase = (flow: Flow) =>
      flow.pieces
        .filter((piece) => phaseAt(piece.time) === phase.phase)
        .reduce((sum, piece) => sum + piece.in, 0);
    const received = flows
      .filter((flow) => flow.party === "app" && permitted(phase.phase, flow))
      .reduce((sum, flow) => sum + inPhase(flow), 0);
    if (phase.appTraffic && received < Math.max(1, phase.minAppBytesIn)) {
      failures.push(
        `${phase.phase}: the app received ${received} bytes, under the ${phase.minAppBytesIn} that show the phase did its work`,
      );
    }
    // A low floor isn't met by a SYN alone: in the phase, the app sent its host something, then got
    // bytes back.
    const answered = (flow: Flow) => {
      const sent = flow.pieces.find(
        (piece) => piece.out > 0 && phaseAt(piece.time) === phase.phase,
      );
      return (
        sent !== undefined &&
        flow.pieces.some(
          (piece) => piece.in > 0 && piece.time > sent.time && phaseAt(piece.time) === phase.phase,
        )
      );
    };
    const exchange = phase.exchange;
    if (
      exchange !== undefined &&
      !flows.some(
        (flow) =>
          flow.party === "app" &&
          flow.protocol === "tcp" &&
          (flow.dstPort === 80 || flow.dstPort === 443) &&
          flow.names.some((name) => hostMatches(exchange, name)) &&
          answered(flow),
      )
    ) {
      failures.push(
        `${phase.phase}: the app completed no exchange with ${exchange}: no connection to it over tcp/80 or tcp/443 got bytes back`,
      );
    }
    for (const host of allowlist.browser.filter((entry) => entry.phase === phase.phase)) {
      const page = report.flows.browser
        .filter((flow) => flow.names.some((name) => hostMatches(host.name, name)))
        .reduce((sum, flow) => sum + inPhase(flow), 0);
      const loaded = page >= PAGE_BYTES_IN;
      if (!loaded) failures.push(`${phase.phase}: the browser never loaded ${host.name}`);
    }
  }
  // Lookups nothing reached carry no UID, so unlisted ones go to a person, in every phase but the
  // sign-in's, where the browser's own lookups would bury them.
  const review = allowlist.phases
    .filter((phase) => !allowlist.browser.some((host) => host.phase === phase.phase))
    .flatMap((phase) =>
      phases
        .find((report) => report.phase === phase.phase)!
        .unreached.filter((name) => listed(phase.phase, [name]).length === 0)
        .map((name) => `${phase.phase}: ${name}`),
    );
  return { failures, phases, review };
}

/** The report, as Markdown: each phase's hosts per party, then the verdict. */
export function formatReport(verdict: Verdict): string {
  const lines: string[] = ["# Dynamic outbound gate", ""];
  const hosts = (flows: ReadonlyArray<Flow>) => {
    const byName = new Map<string, { flows: number; out: number; in: number; how: Set<string> }>();
    for (const flow of flows) {
      const name = flow.names.join(" / ") || `${flow.dst} (unnamed)`;
      const entry = byName.get(name) ?? { flows: 0, out: 0, in: 0, how: new Set<string>() };
      entry.flows += 1;
      entry.out += flow.bytesOut;
      entry.in += flow.bytesIn;
      entry.how.add(`${flow.protocol}/${flow.dstPort}`);
      byName.set(name, entry);
    }
    return [...byName.entries()].sort(([a], [b]) => a.localeCompare(b));
  };
  for (const phase of verdict.phases) {
    lines.push(`## ${phase.phase} (${Math.round(phase.seconds)} s)`, "");
    for (const party of ["app", "browser", "system"] as const) {
      const listed = hosts(phase.flows[party]);
      if (listed.length === 0) {
        lines.push(`- **${party}**: nothing`);
        continue;
      }
      lines.push(`- **${party}**:`);
      for (const [name, entry] of listed) {
        lines.push(
          `  - ${name}: ${[...entry.how].sort().join(", ")}, ${entry.flows} connection(s), ${entry.out} bytes out, ${entry.in} bytes in`,
        );
      }
    }
    const mappings = Object.entries(phase.portMapping);
    if (mappings.length > 0) {
      lines.push(
        `- **Mesh Core port mapping to the local router** (NAT-PMP to the gateway, port 5351): ${mappings.map(([name, count]) => `${name} ×${count}`).join(", ")}`,
      );
    }
    if (phase.appLookups.length > 0)
      lines.push(`- **app lookups**: ${phase.appLookups.join(", ")}`);
    if (phase.unreached.length > 0) {
      lines.push(`- looked up, reached by no one (review these): ${phase.unreached.join(", ")}`);
    }
    if (phase.reviewed.length > 0) {
      lines.push(
        `- looked up, reached by no one, reviewed, not the app's: ${phase.reviewed.join(", ")}`,
      );
    }
    lines.push("");
  }
  lines.push(
    verdict.failures.length === 0
      ? verdict.review.length === 0
        ? "**Passed**: the app reached only the hosts listed for each phase."
        : `**Passed, pending review**: the app reached only the hosts listed for each phase. Before ticking the gate, check that these lookups, which carry no UID, are Android's own: ${verdict.review.join("; ")}.`
      : `**Failed**:\n\n${verdict.failures.map((failure) => `- ${failure}`).join("\n")}`,
    "",
  );
  return lines.join("\n");
}
