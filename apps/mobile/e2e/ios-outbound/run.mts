// oxlint-disable effecttsgo/node-builtin-import -- A device script run by hand at promotion.
/**
 * The dynamic outbound gate's session on the iOS Simulator (README.md), run on the Mac: a fresh
 * simulator of its own, the production Release app installed, the whole Mac captured with PKTAP
 * through the scoped root wrapper, the simulator's processes listed as they come, the phases of
 * the allowlist walked with Maestro, then the capture judged on the Mac and deleted.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  CONTROL_IPV4,
  CONTROL_IPV6,
  END_PHASE,
  MARKER_PREFIX,
  MARKER_SUFFIX,
} from "../android-outbound/outbound.mts";
import { ALLOWLIST, analyzeAndReport, displayFilter, type Host } from "./analyze.mts";
import type { Process } from "./pktap.mts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    app: { type: "string" },
    out: { type: "string" },
    bundle: { type: "string", default: "codes.noli.mobile" },
    device: { type: "string", default: "com.apple.CoreSimulator.SimDeviceType.iPhone-16" },
    runtime: { type: "string", default: "com.apple.CoreSimulator.SimRuntime.iOS-27-0" },
    allowlist: { type: "string" },
    // Debugging only: the capture stays for re-judging, and must be cleaned by hand.
    "keep-capture": { type: "boolean", default: false },
  },
});
if (options.app === undefined || !NodeFS.existsSync(NodePath.join(options.app, "Info.plist"))) {
  console.error(
    "usage: node apps/mobile/e2e/ios-outbound/run.mts --app <Noli.app, a Release simulator build> [--out <dir>] [--device <type>] [--runtime <runtime>]",
  );
  process.exit(2);
}
const APP = NodePath.resolve(options.app);
const BUNDLE = options.bundle;
const STAMP = new Date().toISOString().replace(/[:.]/g, "-").toLowerCase();
const OUT = options.out ?? `/tmp/noli-ios-outbound-${STAMP}`;
// The wrapper's capture name: [a-z0-9-]{1,40}.
const CAPTURE = `noli-gate-${STAMP.slice(0, 19).replace(/[^a-z0-9]/g, "")}`.slice(0, 40);
const WRAPPER = "/usr/local/sbin/noli-pktap-capture";
const CAPTURED = `/private/var/noli-pktap/${CAPTURE}.pcapng`;
const FLOWS = NodePath.join(import.meta.dirname, "flows");
const SAFARI = "com.apple.mobilesafari";
// The wrapper stops by itself after an hour; the session takes about fifteen minutes.
const CAPTURE_LIMIT_MS = 45 * 60_000;
NodeFS.mkdirSync(OUT, { recursive: true });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message: string) =>
  console.log(`${new Date().toISOString().slice(11, 19)} ${message}`);
const run = (command: string, args: ReadonlyArray<string>, timeoutMs = 120_000) => {
  const result = NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 1 << 26,
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `${command} ${args.slice(0, 3).join(" ")} failed: ${
        result.error?.message ??
        `${result.stdout}\n${result.stderr}`
          .split("\n")
          .filter((line) => line.trim() !== "" && !line.startsWith("WARNING"))
          .slice(-6)
          .join(" ")
      }`,
    );
  }
  return result.stdout;
};
const simctl = (...args: string[]) => run("xcrun", ["simctl", ...args]);

let udid: string | null = null;
let capturing = false;
const started = Date.now();

/** The Mac's own addresses, resolvers and router, as the judge needs them. */
function host(): Host {
  const addresses = new Set<string>();
  for (const line of run("ifconfig", ["-a"]).split("\n")) {
    const match = /^\s+inet6?\s+([0-9a-f.:]+)/i.exec(line);
    if (match !== null) addresses.add(match[1]!.toLowerCase());
  }
  const resolvers = new Set<string>();
  for (const line of run("scutil", ["--dns"]).split("\n")) {
    const match = /nameserver\[\d+\]\s*:\s*([0-9a-f.:]+)/i.exec(line);
    if (match !== null) resolvers.add(match[1]!.toLowerCase());
  }
  const gateway = (family: string[]) => {
    try {
      const match = /gateway:\s*([0-9a-f.:]+)/i.exec(run("route", ["-n", "get", ...family]));
      return match?.[1]?.toLowerCase() ?? null;
    } catch {
      return null;
    }
  };
  const gateway4 = gateway(["default"]);
  const gateway6 = gateway(["-inet6", "default"]);
  if (gateway4 === null) throw new Error("the Mac has no IPv4 default gateway");
  if (resolvers.size === 0) throw new Error("the Mac has no resolver");
  return {
    addresses: [...addresses],
    resolvers: [...resolvers],
    gateway: gateway4,
    router: [gateway4, ...(gateway6 === null ? [] : [gateway6])],
    ipv6: gateway6 !== null,
  };
}

/**
 * The simulator's processes, found as children of its launchd_sim and kept with when they were
 * seen. The app is Noli.app's executable, the browser MobileSafari; any other process that runs
 * in one of their launchd domains (a web view's WebKit networking, an extension) is theirs.
 */
// Every process seen, by PID; a PID the Mac hands out again gets an entry of its own.
const processes = new Map<number, Process[]>();
const current = (pid: number) => processes.get(pid)?.at(-1);
let simLaunchd: number | null = null;
let sweeps = 0;
// ps's elapsed time, [[dd-]hh:]mm:ss, in seconds.
const seconds = (elapsed: string) => {
  const [days, clock] = elapsed.includes("-") ? elapsed.split("-") : ["0", elapsed];
  return (
    Number(days) * 86_400 + clock!.split(":").reduce((total, part) => total * 60 + Number(part), 0)
  );
};
async function watchProcesses(): Promise<void> {
  const exec = NodeUtil.promisify(NodeChildProcess.execFile);
  for (let owned = udid; owned !== null; owned = udid) {
    try {
      const now = Date.now() / 1000;
      const { stdout } = await exec("ps", ["-axo", "pid=,ppid=,etime=,comm="], {
        maxBuffer: 1 << 24,
      });
      const rows = stdout
        .split("\n")
        .map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line))
        .filter((match) => match !== null)
        .map((match) => ({
          pid: Number(match[1]),
          ppid: Number(match[2]),
          // When it started, not when this look first saw it.
          started: now - seconds(match[3]!),
          path: match[4]!,
        }));
      if (simLaunchd === null) {
        const { stdout: commands } = await exec("ps", ["-axo", "pid=,command="]);
        const line = commands
          .split("\n")
          .find((row) => row.includes("launchd_sim") && row.includes(owned));
        simLaunchd = line === undefined ? null : Number(line.trim().split(/\s+/)[0]);
      }
      // The simulator's processes: launchd_sim's children, and the app wherever it hangs, by its
      // home in this simulator's own data.
      const home = `/Devices/${owned}/`;
      const children = rows.filter(
        (row) =>
          row.ppid === simLaunchd || (row.path.includes(home) && row.path.includes("/Noli.app/")),
      );
      const fresh: typeof children = [];
      for (const child of children) {
        const known = current(child.pid);
        // ps names an exiting process in parentheses: still the same one.
        const exiting = /^\(.*\)$/.test(child.path);
        if (known !== undefined && (known.path === child.path || exiting)) known.to = now;
        else fresh.push(child);
      }
      // Hosts are named before the services that may run for them, a few lookups at a time.
      for (const batch of [
        fresh.filter((c) => isHost(c.path)),
        fresh.filter((c) => !isHost(c.path)),
      ]) {
        for (let at = 0; at < batch.length; at += 8) {
          const named = await Promise.all(
            batch.slice(at, at + 8).map(async (child) => ({
              child,
              party: await partyOf(child.pid, child.path),
            })),
          );
          for (const { child, party } of named) {
            processes.set(child.pid, [
              ...(processes.get(child.pid) ?? []),
              { pid: child.pid, path: child.path, party, from: child.started, to: now },
            ]);
          }
        }
      }
      sweeps += 1;
    } catch {
      // A sweep that fails is followed by the next.
    }
    await sleep(500);
  }
}
const isHost = (path: string) =>
  path.includes("/Noli.app/Noli") || path.endsWith("/MobileSafari.app/MobileSafari");
async function partyOf(pid: number, path: string): Promise<Process["party"]> {
  if (path.includes("/Noli.app/")) return "app";
  if (path.includes("/MobileSafari.app/")) return "browser";
  // Only an extension or an XPC service runs in another app's domain (a web view's WebKit
  // networking, say); daemons are the simulator's own.
  if (!/\.(appex|xpc)\/|com\.apple\.WebKit\./.test(path)) return "system";
  try {
    const exec = NodeUtil.promisify(NodeChildProcess.execFile);
    const { stdout } = await exec("xcrun", [
      "simctl",
      "spawn",
      udid!,
      "launchctl",
      "procinfo",
      String(pid),
    ]);
    const domain = /domain = pid\/(\d+)/.exec(stdout);
    if (domain !== null) {
      const owner = current(Number(domain[1]));
      if (owner !== undefined && owner.party !== "system") return owner.party;
    }
  } catch {
    // Gone already: judged by its path alone.
  }
  return "system";
}

/** A phase starts at its marker: a lookup of a reserved name that never resolves (RFC 6761). */
async function phase(name: string, resolver: string): Promise<void> {
  NodeChildProcess.spawnSync(
    "dig",
    [`@${resolver}`, "+time=1", "+tries=1", `${MARKER_PREFIX}${name}${MARKER_SUFFIX}`],
    { timeout: 5_000 },
  );
  log(`phase ${name}`);
  await sleep(1_000);
}

/** Pings to documentation addresses over each family, from `ping`: proof the capture names processes. */
function control(): void {
  NodeChildProcess.spawnSync("ping", ["-c", "1", "-t", "1", CONTROL_IPV4], { timeout: 5_000 });
  NodeChildProcess.spawnSync("ping6", ["-c", "1", "-i", "1", CONTROL_IPV6], { timeout: 5_000 });
}

function flow(name: string): void {
  log(`flow ${name}`);
  run(
    "maestro",
    [
      "--device",
      udid!,
      "test",
      "--test-output-dir",
      NodePath.join(OUT, "maestro", name),
      NodePath.join(FLOWS, `${name}.yaml`),
    ],
    5 * 60_000,
  );
}

function screenshot(name: string): void {
  simctl("io", udid!, "screenshot", NodePath.join(OUT, `${name}.png`));
}

/**
 * The app is stopped at each phase's end, inside it, and launched again in the next: URLSession
 * answers a server's idle close with two records, at the server's moment, so nothing pooled may
 * cross a phase. Stopped, the app leaves the kernel to close its sockets, with no record at all.
 */
async function endPhase(): Promise<void> {
  simctl("terminate", udid!, BUNDLE);
  await sleep(5_000);
}
async function launch(): Promise<void> {
  simctl("launch", udid!, BUNDLE);
  await sleep(3_000);
}

async function session(resolver: string): Promise<void> {
  await phase("launch", resolver);
  await launch();
  await sleep(120_000);
  screenshot("1-launch");
  await endPhase();

  await phase("firstrun", resolver);
  await launch();
  flow("firstrun-open");
  await sleep(15_000);
  screenshot("2-sign-in");
  flow("firstrun-leave");
  // Later phases judge any browser connection: nothing after this one should open it.
  simctl("terminate", udid!, SAFARI);
  flow("firstrun-done");
  await endPhase();

  await phase("radio", resolver);
  await launch();
  flow("radio-play");
  await sleep(40_000);
  screenshot("3-radio");
  flow("radio-search");
  await sleep(10_000);
  flow("radio-stop");
  await endPhase();

  await phase("openvsx", resolver);
  await launch();
  flow("openvsx");
  await sleep(10_000);
  screenshot("4-openvsx");
  await endPhase();

  await phase("browse", resolver);
  await launch();
  flow("browse");
  await sleep(20_000);
  screenshot("5-browse");
  await endPhase();

  await phase("mesh", resolver);
  await launch();
  flow("mesh");
  await sleep(60_000);
  screenshot("6-mesh");
  await endPhase();
  if (Date.now() - started > CAPTURE_LIMIT_MS) throw new Error("the session outran its capture");
  control();
  await phase(END_PHASE, resolver);
}

async function cleanUp(): Promise<void> {
  if (capturing) {
    NodeChildProcess.spawnSync("sudo", ["-n", WRAPPER, "stop", CAPTURE], { timeout: 30_000 });
    capturing = false;
  }
  if (udid !== null) {
    const owned = udid;
    udid = null;
    NodeChildProcess.spawnSync("xcrun", ["simctl", "shutdown", owned], { timeout: 120_000 });
    NodeChildProcess.spawnSync("xcrun", ["simctl", "delete", owned], { timeout: 120_000 });
  }
}
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  process.once(signal, () => {
    void cleanUp().then(() => {
      NodeChildProcess.spawnSync("sudo", ["-n", WRAPPER, "clean", CAPTURE], { timeout: 30_000 });
      process.exit(code);
    });
  });
}

let failed: unknown = null;
let network: Host | null = null;
let watcher: Promise<void> | null = null;
try {
  for (const tool of ["maestro", "dig", "/opt/homebrew/bin/tshark"]) run("which", [tool]);
  // The judgement's filter compiles before anything is captured, so a run is never wasted on it.
  run("/opt/homebrew/bin/dftest", [displayFilter([1, 2])]);
  run("sudo", ["-n", WRAPPER, "status", CAPTURE]);
  network = host();
  udid = simctl(
    "create",
    `noli-gate-${STAMP.slice(0, 19)}`,
    options.device,
    options.runtime,
  ).trim();
  log(`simulator ${udid}`);
  simctl("boot", udid);
  run("xcrun", ["simctl", "bootstatus", udid, "-b"], 300_000);
  simctl("install", udid, APP);
  watcher = watchProcesses();
  // The simulator's processes are all known before anything is judged.
  for (let wait = 0; sweeps < 2; wait += 1) {
    if (wait > 600) throw new Error("the process watcher never finished a look");
    await sleep(500);
  }
  run("sudo", ["-n", WRAPPER, "start", CAPTURE]);
  capturing = true;
  // tcpdump takes a moment to open PKTAP: the control's pings go out more than once.
  await sleep(5_000);
  for (let ping = 0; ping < 3; ping += 1) {
    control();
    await sleep(1_000);
  }
  await session(network.resolvers[0]!);
  await sleep(2_000);
} catch (error) {
  failed = error;
} finally {
  try {
    if (udid !== null) screenshot("last");
  } catch {
    // The simulator may be gone.
  }
  await cleanUp();
  await watcher;
}
NodeFS.writeFileSync(
  NodePath.join(OUT, "processes.json"),
  `${JSON.stringify([...processes.values()].flat(), null, 2)}\n`,
);
if (network !== null) {
  NodeFS.writeFileSync(NodePath.join(OUT, "network.json"), `${JSON.stringify(network, null, 2)}\n`);
}
// A run that never saw the app's process can't have judged it.
if (failed === null && ![...processes.values()].flat().some((process) => process.party === "app")) {
  failed = new Error("the run never saw the app's process");
}
if (failed !== null || network === null) {
  NodeChildProcess.spawnSync("sudo", ["-n", WRAPPER, "clean", CAPTURE], { timeout: 30_000 });
  console.error(`the session did not finish, so its capture proves nothing: ${String(failed)}`);
  process.exit(1);
}
let code = 1;
try {
  code = analyzeAndReport(
    CAPTURED,
    [...processes.values()].flat(),
    network,
    NodePath.join(OUT, "session-report.md"),
    options.allowlist ?? ALLOWLIST,
  );
} finally {
  // The capture holds all of the Mac's traffic: it never outlives its judgement, unless kept to debug.
  if (options["keep-capture"]) {
    console.error(`kept ${CAPTURED}: clean it with sudo -n ${WRAPPER} clean ${CAPTURE}`);
  } else {
    NodeChildProcess.spawnSync("sudo", ["-n", WRAPPER, "clean", CAPTURE], { timeout: 30_000 });
  }
}
process.exit(code);
