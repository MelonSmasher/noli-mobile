// oxlint-disable effecttsgo/node-builtin-import -- A script run by hand at promotion.
/**
 * Judges a PKTAP capture of the iOS Simulator against the allowlist (README.md), on the Mac:
 * `node apps/mobile/e2e/ios-outbound/analyze.mts <capture.pcapng> <run dir> [allowlist.json]`,
 * where the run dir holds run.mts's processes.json and network.json. Needs Homebrew's tshark, run
 * with name resolution off, so reading the capture looks nothing up.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { forPlatform, readAllowlist } from "../../../../scripts/lib/outbound-allowlist.ts";
import { formatReport, judge, type Verdict } from "../android-outbound/outbound.mts";
import { macNetwork, PKTAP_FIELDS, type Process, pktapPacketsFrom } from "./pktap.mts";

const ROOT = NodePath.resolve(import.meta.dirname, "../../../..");
export const ALLOWLIST = NodePath.join(ROOT, ".noli-port/outbound-allowed.json");
const TSHARK = "/opt/homebrew/bin/tshark";
// Streams on these ports speak TLS too, so their server names are read like 443's.
const TLS_PORTS = [8010, 8443];

/** The Mac's own addresses, resolvers and router (run.mts's network.json). */
export interface Host {
  readonly addresses: ReadonlyArray<string>;
  readonly resolvers: ReadonlyArray<string>;
  readonly gateway: string;
  readonly router: ReadonlyArray<string>;
  readonly ipv6: boolean;
}

/** The simulator's processes, as a filter: any packet naming one, or acting for one. */
export function processFilter(pids: ReadonlyArray<number>): string {
  const set = [...new Set(pids)].join(", ");
  return set === ""
    ? "frame.darwin.process_info.pid == -1"
    : `frame.darwin.process_info.pid in {${set}} || frame.darwin.process_info.epid in {${set}}`;
}

/**
 * Only what the reader may keep leaves tshark: every packet on a connection the simulator's
 * processes touched (whatever process the packet names, so the reader can give it its
 * connection's party), the control's pings, the markers, and DNS answers. The Mac's own traffic
 * stays in the capture.
 */
export function displayFilter(
  pids: ReadonlyArray<number>,
  streams: { readonly tcp: ReadonlyArray<number>; readonly udp: ReadonlyArray<number> },
): string {
  const set = (values: ReadonlyArray<number>) => [...new Set(values)].join(", ");
  return [
    `(${processFilter(pids)})`,
    streams.tcp.length === 0 ? null : `tcp.stream in {${set(streams.tcp)}}`,
    streams.udp.length === 0 ? null : `udp.stream in {${set(streams.udp)}}`,
    `frame.darwin.process_info.pname in {"ping", "ping6", "dig"}`,
    // Answers the Mac's resolver gives, not other devices' mDNS, which the gate never uses.
    "(dns.flags.response == 1 && !mdns)",
  ]
    .filter((clause) => clause !== null)
    .join(" || ");
}

const tshark = (pcap: string, filter: string, fields: ReadonlyArray<string>) =>
  NodeChildProcess.spawnSync(
    TSHARK,
    [
      "-n",
      "-r",
      pcap,
      ...TLS_PORTS.flatMap((port) => ["-d", `tcp.port==${port},tls`]),
      "-Y",
      filter,
      "-T",
      "fields",
      "-E",
      "separator=/t",
      "-E",
      "occurrence=a",
      "-E",
      "aggregator=|",
      ...fields.flatMap((field) => ["-e", field]),
    ],
    { encoding: "utf8", maxBuffer: 1 << 30 },
  );
const failed = (result: ReturnType<typeof tshark>) =>
  result.error !== undefined || result.status !== 0
    ? (result.error?.message ?? result.stderr.trim().split("\n").slice(-3).join(" "))
    : null;

export function analyze(
  pcap: string,
  processes: ReadonlyArray<Process>,
  host: Host,
  allowlistPath = ALLOWLIST,
): Verdict {
  const { allowlist, problems } = readAllowlist(NodeFS.readFileSync(allowlistPath, "utf8"));
  if (allowlist === null) {
    return {
      failures: problems.map((problem) => `the allowlist: ${problem}`),
      phases: [],
      review: [],
    };
  }
  const pids = processes.map((process) => process.pid);
  // First, every connection the simulator's processes touched.
  const touched = tshark(pcap, processFilter(pids), ["tcp.stream", "udp.stream"]);
  const first = failed(touched);
  if (first !== null) {
    return { failures: [`tshark could not read the capture: ${first}`], phases: [], review: [] };
  }
  const streams = { tcp: new Set<number>(), udp: new Set<number>() };
  for (const line of touched.stdout.split("\n")) {
    const [tcp, udp] = line.split("\t");
    if (tcp !== undefined && tcp !== "") streams.tcp.add(Number(tcp.split(/[|,]/)[0]));
    if (udp !== undefined && udp !== "") streams.udp.add(Number(udp.split(/[|,]/)[0]));
  }
  // Then all of their packets, and the rest the reader needs.
  const rows = tshark(
    pcap,
    displayFilter(pids, { tcp: [...streams.tcp], udp: [...streams.udp] }),
    PKTAP_FIELDS,
  );
  const second = failed(rows);
  if (second !== null) {
    return { failures: [`tshark could not read the capture: ${second}`], phases: [], review: [] };
  }
  const network = macNetwork(host);
  return judge(
    pktapPacketsFrom(rows.stdout, processes, network),
    forPlatform(allowlist, "ios"),
    network,
  );
}

/** Writes the report, prints it, and returns the exit code: 1 on any failure. */
export function analyzeAndReport(
  pcap: string,
  processes: ReadonlyArray<Process>,
  host: Host,
  report: string,
  allowlistPath = ALLOWLIST,
): number {
  const verdict = analyze(pcap, processes, host, allowlistPath);
  const text = formatReport(verdict);
  NodeFS.writeFileSync(report, text);
  console.log(text);
  console.log(`report: ${report}`);
  return verdict.failures.length > 0 ? 1 : verdict.review.length > 0 ? 3 : 0;
}

if (process.argv[1] === import.meta.filename) {
  const [pcap, dir, allowlist] = process.argv.slice(2);
  if (pcap === undefined || dir === undefined) {
    console.error(
      "usage: node apps/mobile/e2e/ios-outbound/analyze.mts <capture.pcapng> <run dir> [allowlist.json]",
    );
    process.exit(2);
  }
  const read = (name: string) => JSON.parse(NodeFS.readFileSync(NodePath.join(dir, name), "utf8"));
  process.exit(
    analyzeAndReport(
      pcap,
      read("processes.json") as Process[],
      read("network.json") as Host,
      NodePath.join(dir, "session-report.md"),
      allowlist,
    ),
  );
}
