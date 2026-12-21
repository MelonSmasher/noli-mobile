/**
 * Reads a PKTAP capture of the iOS Simulator (README.md) for the dynamic outbound gate. Simulator
 * apps are processes of the Mac, so the capture names each packet's process, and the run lists the
 * simulator's processes as it goes. The app, the browser and the simulator's own daemons are told
 * apart by PID; the Mac's own traffic is dropped as it is read, so no report can show it.
 */
import {
  CONTROL_IPV4,
  CONTROL_IPV6,
  MARKER_PREFIX,
  type Network,
  type Packet,
  type Party,
  packetFrom,
  TSHARK_FIELDS,
} from "../android-outbound/outbound.mts";

// PKTAP's process fields, after the judge's own columns.
export const PKTAP_FIELDS = [
  ...TSHARK_FIELDS,
  "frame.darwin.process_info.pid",
  "frame.darwin.process_info.pname",
  "frame.darwin.process_info.epid",
  "frame.darwin.process_info.epname",
] as const;

/** One of the simulator's processes, and when the run saw it (seconds since the epoch). */
export interface Process {
  readonly pid: number;
  readonly path: string;
  /**
   * The app, the browser, or the simulator's own: by its executable, the app it runs for, or the
   * app that spawned it. "unknown" when its owner couldn't be read, and judged as the app's.
   */
  party: "app" | "browser" | "system" | "unknown";
  readonly from: number;
  /** The last look that saw it, or the first that found it gone. */
  to: number;
  /** When a look first found it gone. */
  ended?: number;
}
// How far outside its sightings a process's packets still count as its own: the run looks every
// half second, so a PID the Mac reuses later isn't taken for it.
const SIGHTING_SLACK_SECONDS = 5;
// How far from its attributed packets a connection's unattributed ones still count as its.
const CONNECTION_SLACK_SECONDS = 60;
// A connection, whichever way its packet goes: its protocol and both ends.
const connectionOf = ({ protocol, src, srcPort, dst, dstPort }: Packet) => {
  const ends = [`${src} ${srcPort}`, `${dst} ${dstPort}`].sort();
  return `${protocol} ${ends[0]} ${ends[1]}`;
};

/** The Mac as the gate sees it: its own addresses, resolvers and router. */
export const macNetwork = (host: {
  readonly addresses: ReadonlyArray<string>;
  readonly resolvers: ReadonlyArray<string>;
  readonly gateway: string;
  readonly router: ReadonlyArray<string>;
  /** Whether the Mac has an IPv6 default route; without one, nothing leaves over IPv6. */
  readonly ipv6: boolean;
}): Network => ({
  guests: host.addresses,
  guestPrefix6: null,
  resolvers: host.resolvers,
  gateway: host.gateway,
  router: host.router,
  // The Mac's own lookups share the capture, and lookups carry mDNSResponder's PID, not the app's.
  reviewsLookups: false,
  trustsLookups: false,
  families: host.ipv6 ? ["IPv4", "IPv6"] : ["IPv4"],
});

const CONTROLS = new Set(["ping", "ping6"]);

/**
 * tshark's rows (PKTAP_FIELDS) as the judge's packets, each with its party. Kept: the simulator's,
 * the control's pings, the markers, answers to the Mac, and unattributed arrivals (replies on the
 * app's connections). Nothing the Mac sends of its own is kept, so no report can show it.
 */
export function pktapPacketsFrom(
  output: string,
  processes: ReadonlyArray<Process>,
  network: Network,
): { readonly packets: ReadonlyArray<Packet>; readonly unreadable: number } {
  const byPid = new Map<number, Process[]>();
  for (const process of processes) {
    byPid.set(process.pid, [...(byPid.get(process.pid) ?? []), process]);
  }
  // A process whose owner couldn't be read is judged as the app's: the gate fails closed.
  const partyOf = (pid: number | null, time: number): Party | null => {
    const party =
      pid === null
        ? null
        : (byPid
            .get(pid)
            ?.find(
              (process) =>
                time >= process.from - SIGHTING_SLACK_SECONDS &&
                time <= process.to + SIGHTING_SLACK_SECONDS,
            )?.party ?? null);
    return party === "unknown" ? "app" : party;
  };
  const mac = new Set(network.guests);
  let unreadable = 0;
  const at = (name: (typeof PKTAP_FIELDS)[number]) => PKTAP_FIELDS.indexOf(name);
  const rows: Array<{ packet: Packet; party: Party | null; name: string; unlisted: boolean }> = [];
  for (const line of output.split("\n")) {
    if (line === "") continue;
    const columns = line.split("\t");
    if (columns.length !== PKTAP_FIELDS.length) {
      unreadable += 1;
      continue;
    }
    const packet = packetFrom(columns);
    if (packet === "unreadable") {
      unreadable += 1;
      continue;
    }
    if (packet === null) continue;
    const number = (name: (typeof PKTAP_FIELDS)[number]) => {
      const value = columns[at(name)]!.split(/[|,]/)[0] ?? "";
      return value === "" ? null : Number(value);
    };
    // The kernel's own (PID 0) names no process: it acks and closes for sockets.
    const pid = number("frame.darwin.process_info.pid") || null;
    const epid = number("frame.darwin.process_info.epid") || null;
    const name = columns[at("frame.darwin.process_info.pname")]!.split(/[|,]/)[0] ?? "";
    // The process it acts for, when it names one, else its own: the app outranks the rest.
    const parties = [partyOf(pid, packet.time), partyOf(epid, packet.time)];
    const party = parties.includes("app")
      ? "app"
      : parties.includes("browser")
        ? "browser"
        : parties.includes("system")
          ? "system"
          : null;
    // It names a process the run never listed: in practice, one of the Mac's.
    const unlisted = party === null && pid !== null;
    rows.push({ packet, party, name, unlisted });
  }

  // A packet that names no listed process takes its connection's party, where the connection's
  // other packets name one close by: the kernel's acks and closes, a hello sent unattributed.
  const connections = new Map<string, Array<{ party: Party; from: number; to: number }>>();
  // In time order, whatever order the capture holds them in, so each span is one stretch.
  for (const { packet, party } of [...rows].sort((a, b) => a.packet.time - b.packet.time)) {
    if (party === null) continue;
    const key = connectionOf(packet);
    const spans = connections.get(key) ?? [];
    // A sighting far from the last starts a span of its own: a reused tuple is another socket.
    const span = spans.find(
      (candidate) =>
        candidate.party === party && packet.time <= candidate.to + CONNECTION_SLACK_SECONDS,
    );
    if (span === undefined) spans.push({ party, from: packet.time, to: packet.time });
    else {
      span.from = Math.min(span.from, packet.time);
      span.to = Math.max(span.to, packet.time);
    }
    connections.set(key, spans);
  }
  // The app's claim on a connection outranks any other's.
  const connectionParty = (packet: Packet) => {
    const near = (connections.get(connectionOf(packet)) ?? []).filter(
      (span) =>
        packet.time >= span.from - CONNECTION_SLACK_SECONDS &&
        packet.time <= span.to + CONNECTION_SLACK_SECONDS,
    );
    return (near.find((span) => span.party === "app") ?? near[0])?.party ?? null;
  };

  const packets: Packet[] = [];
  for (const row of rows) {
    const { packet, name } = row;
    // A 5-tuple is one socket's on TCP; on UDP the Mac shares tuples (mDNS's 5353), so there only
    // a packet naming no process, or the kernel, takes its connection's party.
    const party =
      row.party ?? (row.unlisted && packet.protocol !== "tcp" ? null : connectionParty(packet));
    const local = mac.has(packet.src) && mac.has(packet.dst);
    if (party === "app") packets.push({ ...packet, party });
    // The simulator's own chatter with the Mac (Maestro's driver, say) goes nowhere.
    else if (party !== null && !local) packets.push({ ...packet, party });
    else if (party !== null) continue;
    else if (CONTROLS.has(name) && (packet.dst === CONTROL_IPV4 || packet.dst === CONTROL_IPV6)) {
      packets.push({ ...packet, party: "control" });
    } else if (name === "dig" && packet.queries[0]?.startsWith(MARKER_PREFIX)) {
      packets.push({ ...packet, party: "system" });
    } else if (packet.answer !== null && mac.has(packet.dst)) {
      packets.push({ ...packet, party: "system", queries: [] });
    }
  }
  return { packets, unreadable };
}
