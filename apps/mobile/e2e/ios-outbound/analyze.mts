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

/** Only what the reader may keep leaves tshark: the Mac's own traffic stays in the capture. */
export function displayFilter(pids: ReadonlyArray<number>): string {
  const set = [...new Set(pids)].join(", ");
  return [
    set === "" ? null : `frame.darwin.process_info.pid in {${set}}`,
    set === "" ? null : `frame.darwin.process_info.epid in {${set}}`,
    `frame.darwin.process_info.pname in {"ping", "ping6", "dig"}`,
    "dns.flags.response == 1",
    // Packets naming no process, or the kernel: kept only where their connection is the simulator's.
    "!frame.darwin.process_info.pid || frame.darwin.process_info.pid == 0",
  ]
    .filter((clause) => clause !== null)
    .join(" || ");
}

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
  const filter = displayFilter(processes.map((process) => process.pid));
  const tshark = NodeChildProcess.spawnSync(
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
      ...PKTAP_FIELDS.flatMap((field) => ["-e", field]),
    ],
    { encoding: "utf8", maxBuffer: 1 << 30 },
  );
  if (tshark.error !== undefined || tshark.status !== 0) {
    const reason = tshark.error?.message ?? tshark.stderr.trim().split("\n").slice(-3).join(" ");
    return { failures: [`tshark could not read the capture: ${reason}`], phases: [], review: [] };
  }
  const network = macNetwork(host);
  return judge(
    pktapPacketsFrom(tshark.stdout, processes, network),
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
