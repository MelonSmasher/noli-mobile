/**
 * The dynamic outbound gate's judgement (PORT-PLAN.md §10.2) over an emulator capture. run.mts marks
 * the app's packets and the browser's with their own DSCP, by UID, and starts each phase with a
 * lookup of noli-gate-phase-<name>.invalid (RFC 6761), so the capture carries its own phases.
 */
import type { OutboundAllowlist, Transport } from "../../../../scripts/lib/outbound-allowlist.ts";
import { hostMatches } from "../../../../scripts/lib/outbound-hosts.ts";

export const APP_DSCP = 46;
export const BROWSER_DSCP = 34;
export const MARKER_PREFIX = "noli-gate-phase-";
export const MARKER_SUFFIX = ".invalid";
/** The marker that closes the last phase. */
export const END_PHASE = "end";

export interface Packet {
  readonly time: number;
  readonly src: string;
  readonly dst: string;
  readonly dscp: number | null;
  readonly protocol: Transport | "icmp" | "other";
  readonly srcPort: number | null;
  readonly dstPort: number | null;
  /** The question of a DNS query; null for a response. */
  readonly query: string | null;
  /** A DNS response's question and every address it answered. */
  readonly answer: { readonly name: string; readonly addresses: ReadonlyArray<string> } | null;
  readonly sni: string | null;
}

export type Party = "app" | "browser" | "system";

export interface Flow {
  readonly party: Party;
  readonly protocol: Transport;
  readonly dst: string;
  readonly dstPort: number | null;
  readonly opened: number;
  readonly packets: number;
  /** The TLS server name it sent; without one, every looked-up name that answered its address. */
  readonly names: ReadonlyArray<string>;
  readonly namedBy: "sni" | "lookup" | "none";
}

export interface PhaseReport {
  readonly phase: string;
  readonly seconds: number;
  readonly flows: Readonly<Record<Party, ReadonlyArray<Flow>>>;
  /** Names looked up in the phase whose addresses no flow reached; lookups carry no UID. */
  readonly unreached: ReadonlyArray<string>;
}

export interface Verdict {
  readonly failures: ReadonlyArray<string>;
  readonly phases: ReadonlyArray<PhaseReport>;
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
  "dns.flags.response",
  "dns.qry.name",
  "dns.a",
  "dns.aaaa",
  "tls.handshake.extensions_server_name",
] as const;

/**
 * Reads tshark's `-T fields -E separator=/t -E occurrence=a -E aggregator=|` output. A field's
 * first value is the outer header's; only answers keep every value. Rows that aren't IP are
 * skipped; a row that can't be read is counted, and fails the gate.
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
    const time = Number(columns[0]);
    if (columns.length !== TSHARK_FIELDS.length || !Number.isFinite(time)) {
      unreadable += 1;
      continue;
    }
    const field = (name: (typeof TSHARK_FIELDS)[number]) =>
      columns[TSHARK_FIELDS.indexOf(name)]!.split("|")[0] ?? "";
    const all = (name: (typeof TSHARK_FIELDS)[number]) =>
      columns[TSHARK_FIELDS.indexOf(name)]!.split(/[|,]/).filter((value) => value !== "");
    const src = field("ip.src") || field("ipv6.src");
    const dst = field("ip.dst") || field("ipv6.dst");
    if (src === "" || dst === "") continue;
    const next = field("ip.proto") || field("ipv6.nxt");
    const protocol =
      next === "6"
        ? "tcp"
        : next === "17"
          ? "udp"
          : next === "1" || next === "58"
            ? "icmp"
            : "other";
    const port = (value: string) => (value === "" ? null : Number(value));
    const dscp = field("ip.dsfield.dscp") || field("ipv6.tclass.dscp");
    const response = field("dns.flags.response");
    const name = field("dns.qry.name");
    const isResponse = response === "1" || response === "True";
    packets.push({
      time,
      src,
      dst,
      dscp: dscp === "" ? null : Number(dscp),
      protocol,
      srcPort: port(field("tcp.srcport") || field("udp.srcport")),
      dstPort: port(field("tcp.dstport") || field("udp.dstport")),
      query: name !== "" && !isResponse ? name.toLowerCase() : null,
      answer:
        name !== "" && isResponse
          ? { name: name.toLowerCase(), addresses: [...all("dns.a"), ...all("dns.aaaa")] }
          : null,
      sni: field("tls.handshake.extensions_server_name").toLowerCase() || null,
    });
  }
  return { packets, unreadable };
}

// The emulator's user-mode network: the guest is 10.0.2.15 (and fec0::/64), 10.0.2.3 its resolver.
const isGuest = (address: string) => address === "10.0.2.15" || address.startsWith("fec0::");
const isOffGuest = (address: string) =>
  !address.startsWith("10.0.2.") &&
  !address.startsWith("224.") &&
  address !== "255.255.255.255" &&
  !address.startsWith("ff0") &&
  !address.startsWith("fe80:") &&
  !address.startsWith("fec0:");

const partyOf = (dscp: number | null): Party =>
  dscp === APP_DSCP ? "app" : dscp === BROWSER_DSCP ? "browser" : "system";

const markerName = (packet: Packet) =>
  packet.query?.startsWith(MARKER_PREFIX) && packet.query.endsWith(MARKER_SUFFIX)
    ? packet.query.slice(MARKER_PREFIX.length, -MARKER_SUFFIX.length)
    : null;

/** Judges the app's flows in each phase against the allowlist, and reports every party's. */
export function judge(
  capture: { readonly packets: ReadonlyArray<Packet>; readonly unreadable: number },
  allowlist: OutboundAllowlist,
): Verdict {
  const failures: string[] = [];
  const { packets } = capture;
  if (packets.length === 0) return { failures: ["the capture is empty"], phases: [] };
  if (capture.unreadable > 0) failures.push(`${capture.unreadable} capture rows could not be read`);

  const markers: Array<{ readonly name: string; readonly time: number }> = [];
  for (const packet of packets) {
    const name = markerName(packet);
    if (name !== null && isGuest(packet.src) && !markers.some((marker) => marker.name === name)) {
      markers.push({ name, time: packet.time });
    }
  }
  const expected = [...allowlist.phases.map((phase) => phase.phase), END_PHASE];
  const found = markers.map((marker) => marker.name);
  if (found.join() !== expected.join()) {
    failures.push(`the capture's phases are [${found.join(", ")}], not [${expected.join(", ")}]`);
    return { failures, phases: [] };
  }
  const phaseAt = (time: number) => {
    const index = markers.findIndex(
      (marker, at) =>
        at < markers.length - 1 && marker.time <= time && time < markers[at + 1]!.time,
    );
    return index === -1 ? null : markers[index]!.name;
  };

  const lookups: Array<{ readonly name: string; readonly time: number }> = [];
  const answers: Array<{ readonly time: number; readonly name: string; readonly address: string }> =
    [];
  const flows = new Map<string, { flow: Flow; sni: string | null }>();
  const unknownProtocols: string[] = [];
  for (const packet of packets) {
    if (packet.answer !== null) {
      for (const address of packet.answer.addresses) {
        answers.push({ time: packet.time, name: packet.answer.name, address });
      }
    }
    if (!isGuest(packet.src) || !isOffGuest(packet.dst)) {
      if (packet.query !== null && markerName(packet) === null && isGuest(packet.src)) {
        lookups.push({ name: packet.query, time: packet.time });
      }
      continue;
    }
    if (packet.protocol === "icmp") continue;
    const party = partyOf(packet.dscp);
    if (packet.protocol === "other") {
      if (party === "app")
        unknownProtocols.push(`${packet.dst} at ${phaseAt(packet.time) ?? "no phase"}`);
      continue;
    }
    const key = `${packet.protocol} ${packet.srcPort} ${packet.dst} ${packet.dstPort}`;
    const known = flows.get(key);
    if (known) {
      flows.set(key, {
        flow: { ...known.flow, packets: known.flow.packets + 1 },
        sni: known.sni ?? packet.sni,
      });
    } else {
      flows.set(key, {
        flow: {
          party,
          protocol: packet.protocol,
          dst: packet.dst,
          dstPort: packet.dstPort,
          opened: packet.time,
          packets: 1,
          names: [],
          namedBy: "none",
        },
        sni: packet.sni,
      });
    }
  }
  for (const where of unknownProtocols)
    failures.push(`the app sent a packet that is neither TCP nor UDP to ${where}`);

  const named = [...flows.values()].map(({ flow, sni }): Flow => {
    if (sni !== null) return { ...flow, names: [sni], namedBy: "sni" };
    const looked = [
      ...new Set(
        answers
          .filter((answer) => answer.address === flow.dst && answer.time <= flow.opened)
          .map((answer) => answer.name),
      ),
    ].sort();
    return looked.length > 0 ? { ...flow, names: looked, namedBy: "lookup" } : flow;
  });

  const describe = (flow: Flow) =>
    `${flow.names.join(" / ") || flow.dst} (${flow.protocol}/${flow.dstPort}, ${flow.dst})`;
  for (const flow of named) {
    const phase = phaseAt(flow.opened);
    if (flow.party !== "app") continue;
    if (phase === null) {
      failures.push(`the app reached ${describe(flow)} outside every phase`);
    } else if (flow.namedBy === "none") {
      failures.push(
        `${phase}: the app reached ${describe(flow)}, with no TLS server name or lookup to name it`,
      );
    } else {
      const listed = allowlist.hosts.filter(
        (host) => host.phase === phase && flow.names.some((name) => hostMatches(host.name, name)),
      );
      if (listed.length === 0) {
        failures.push(`${phase}: the app reached ${describe(flow)}, not listed for ${phase}`);
      } else if (!listed.some((host) => host.transport.includes(flow.protocol))) {
        failures.push(
          `${phase}: the app reached ${describe(flow)} over ${flow.protocol}, listed only over ${listed[0]!.transport.join(", ")}`,
        );
      }
    }
  }

  const phases = markers.slice(0, -1).map((marker, index): PhaseReport => {
    const end = markers[index + 1]!.time;
    const inPhase = named.filter((flow) => flow.opened >= marker.time && flow.opened < end);
    const reached = new Set(inPhase.flatMap((flow) => flow.names));
    const unreached = [
      ...new Set(
        lookups
          .filter(
            (lookup) =>
              lookup.time >= marker.time && lookup.time < end && !reached.has(lookup.name),
          )
          .map((lookup) => lookup.name),
      ),
    ].sort();
    return {
      phase: marker.name,
      seconds: end - marker.time,
      flows: {
        app: inPhase.filter((flow) => flow.party === "app"),
        browser: inPhase.filter((flow) => flow.party === "browser"),
        system: inPhase.filter((flow) => flow.party === "system"),
      },
      unreached,
    };
  });
  for (const phase of allowlist.phases) {
    const report = phases.find((candidate) => candidate.phase === phase.phase)!;
    if (phase.appTraffic && report.flows.app.length === 0) {
      failures.push(`${phase.phase}: the app reached nothing, so the phase proves nothing`);
    }
    for (const host of allowlist.browser.filter((entry) => entry.phase === phase.phase)) {
      const loaded = report.flows.browser.some((flow) =>
        flow.names.some((name) => hostMatches(host.name, name)),
      );
      if (!loaded) failures.push(`${phase.phase}: the browser never reached ${host.name}`);
    }
  }
  return { failures, phases };
}

/** The report, as Markdown: each phase's hosts per party, then the verdict. */
export function formatReport(verdict: Verdict): string {
  const lines: string[] = ["# Dynamic outbound gate", ""];
  const hosts = (flows: ReadonlyArray<Flow>) => {
    const byName = new Map<string, { flows: number; packets: number; how: Set<string> }>();
    for (const flow of flows) {
      const name = flow.names.join(" / ") || `${flow.dst} (unnamed)`;
      const entry = byName.get(name) ?? { flows: 0, packets: 0, how: new Set<string>() };
      entry.flows += 1;
      entry.packets += flow.packets;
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
          `  - ${name}: ${[...entry.how].sort().join(", ")}, ${entry.flows} connection(s), ${entry.packets} packet(s)`,
        );
      }
    }
    if (phase.unreached.length > 0) {
      lines.push(`- looked up, reached by no one: ${phase.unreached.join(", ")}`);
    }
    lines.push("");
  }
  lines.push(
    verdict.failures.length === 0
      ? "**Passed**: the app reached only the hosts listed for each phase."
      : `**Failed**:\n\n${verdict.failures.map((failure) => `- ${failure}`).join("\n")}`,
    "",
  );
  return lines.join("\n");
}
