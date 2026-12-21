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
import {
  domainOf,
  droppedIn,
  observe,
  parsePs,
  type PsRow,
  simulatorProcesses,
} from "./processes.mts";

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
// Every command runs without blocking, so the process watcher keeps looking through each of them.
const exec = NodeUtil.promisify(NodeChildProcess.execFile);
async function run(command: string, args: ReadonlyArray<string>, timeoutMs = 120_000) {
  try {
    const { stdout } = await exec(command, args, { timeout: timeoutMs, maxBuffer: 1 << 26 });
    return stdout;
  } catch (error) {
    const {
      stdout = "",
      stderr = "",
      message,
    } = error as {
      stdout?: string;
      stderr?: string;
      message: string;
    };
    const said = `${stdout}\n${stderr}`
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("WARNING"))
      .slice(-6)
      .join(" ");
    throw new Error(`${command} ${args.slice(0, 3).join(" ")} failed: ${said || message}`, {
      cause: error,
    });
  }
}
const simctl = (...args: string[]) => run("xcrun", ["simctl", ...args]);
// Each look of the watcher, and the longest gap between two while capturing.
const LOOK_EVERY_MS = 500;
const LONGEST_GAP_SECONDS = 4;

let udid: string | null = null;
let capturing = false;
const started = Date.now();

/** The Mac's own addresses, resolvers and router, as the judge needs them. */
async function host(): Promise<Host> {
  // A system proxy would carry the app's traffic through a local process the gate can't follow.
  const proxies = (await run("scutil", ["--proxy"]))
    .split("\n")
    .filter((line) =>
      /(HTTPEnable|HTTPSEnable|SOCKSEnable|ProxyAutoConfigEnable|ProxyAutoDiscoveryEnable)\s*:\s*1/.test(
        line,
      ),
    );
  if (proxies.length > 0) {
    throw new Error(
      `the Mac uses a system proxy (${proxies.map((line) => line.trim()).join(", ")})`,
    );
  }
  const addresses = new Set<string>();
  for (const line of (await run("ifconfig", ["-a"])).split("\n")) {
    const match = /^\s+inet6?\s+([0-9a-f.:]+)/i.exec(line);
    if (match !== null) addresses.add(match[1]!.toLowerCase());
  }
  const resolvers = new Set<string>();
  for (const line of (await run("scutil", ["--dns"])).split("\n")) {
    const match = /nameserver\[\d+\]\s*:\s*([0-9a-f.:]+)/i.exec(line);
    if (match !== null) resolvers.add(match[1]!.toLowerCase());
  }
  const gateway = async (family: string[]) => {
    try {
      const match = /gateway:\s*([0-9a-f.:]+)/i.exec(await run("route", ["-n", "get", ...family]));
      return match?.[1]?.toLowerCase() ?? null;
    } catch {
      return null;
    }
  };
  const gateway4 = await gateway(["default"]);
  const gateway6 = await gateway(["-inet6", "default"]);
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
 * The simulator's processes (processes.mts): every descendant of its launchd_sim, each kept from
 * its start to the first look that finds it gone. The app is Noli.app's executable, the browser
 * MobileSafari; a process they spawn is theirs, and so is an extension or XPC service in their
 * launchd domain (a web view's WebKit networking), read with the simulator's launchctl.
 */
// Every process seen, by PID; a PID the Mac hands out again gets an entry of its own.
const processes = new Map<number, Process[]>();
const current = (pid: number) => processes.get(pid)?.at(-1);
let simLaunchd: number | null = null;
let sweeps = 0;
let lastLook: number | null = null;
// Each gap while capturing, ending when, and what was then under way.
const gaps: Array<{ readonly seconds: number; readonly at: number; readonly during: string }> = [];
let doing = "starting";
// Services whose owner couldn't be read yet, and how often that's been tried.
const tries = new Map<number, number>();
const OWNER_TRIES = 5;
async function watchProcesses(): Promise<void> {
  for (let owned = udid; owned !== null; owned = udid) {
    try {
      const now = Date.now() / 1000;
      const rows = parsePs(
        (
          await exec("ps", ["-axo", "pid=,ppid=,etime=,comm="], {
            maxBuffer: 1 << 24,
            timeout: 10_000,
          })
        ).stdout,
        now,
      );
      // Found again whenever its PID is gone, or no longer launchd_sim's (a PID the Mac reused).
      const root = rows.find((row) => row.pid === simLaunchd);
      if (simLaunchd === null || root === undefined || !root.path.endsWith("/launchd_sim")) {
        const { stdout: commands } = await exec("ps", ["-axo", "pid=,command="], {
          maxBuffer: 1 << 24,
          timeout: 10_000,
        });
        const line = commands
          .split("\n")
          .find((row) => row.includes("launchd_sim") && row.includes(owned));
        simLaunchd = line === undefined ? null : Number(line.trim().split(/\s+/)[0]);
      }
      // A look without the simulator's launchd_sim sees only the app: it counts as no look.
      if (simLaunchd === null) {
        if (capturing) unrooted = true;
        throw new Error("launchd_sim not found");
      }
      // The look itself: what matters for a process coming and going unseen is how often ps runs.
      if (capturing && lastLook !== null)
        gaps.push({ seconds: now - lastLook, at: now, during: doing });
      lastLook = now;
      const seen = simulatorProcesses(
        rows,
        simLaunchd,
        `/Devices/${owned}/data/Containers/Bundle/`,
      );
      const fresh = observe(processes, seen, now);
      // Ancestors before their children, hosts before services; every process is recorded at
      // once, those whose owner isn't known yet as unknown (judged as the app's) until it is.
      const depth = (row: (typeof seen)[number]) =>
        row.ancestor === null ? (isHost(row.path) ? 0 : 1) : 2;
      for (const row of [...fresh].sort((a, b) => depth(a) - depth(b))) {
        const quick = quickParty(row);
        const entry = record(row, quick === "lookup" || quick === null ? "unknown" : quick, now);
        if (quick === "lookup") void resolve(row, entry);
      }
      // Still unknown and still here: tried again.
      for (const row of seen) {
        const entry = current(row.pid);
        if (entry?.party === "unknown" && !looking.has(row.pid) && quickParty(row) === "lookup") {
          void resolve(row, entry);
        }
      }
      sweeps += 1;
    } catch {
      // A look that fails is followed by the next; the gap it leaves is counted.
    }
    await sleep(LOOK_EVERY_MS);
  }
}
const looking = new Set<number>();
let unrooted = false;
function record(row: PsRow, party: Process["party"], now: number): Process {
  const entry: Process = { pid: row.pid, path: row.path, party, from: row.started, to: now };
  processes.set(row.pid, [...(processes.get(row.pid) ?? []), entry]);
  return entry;
}
/** Reads a service's owner in the background; it stays unknown (the app's) until that succeeds. */
async function resolve(row: PsRow, entry: Process): Promise<void> {
  if ((tries.get(row.pid) ?? 0) >= OWNER_TRIES) return;
  looking.add(row.pid);
  await lookups.run(async () => {
    const party = await domainParty(row);
    if (party !== null) entry.party = party;
  });
  looking.delete(row.pid);
}
// At most a few launchctl lookups at once.
const lookups = (() => {
  let running = 0;
  const waiting: Array<() => void> = [];
  return {
    async run(task: () => Promise<void>): Promise<void> {
      if (running >= 8) await new Promise<void>((resolve) => waiting.push(resolve));
      running += 1;
      try {
        await task();
      } finally {
        running -= 1;
        waiting.shift()?.();
      }
    },
  };
})();
const isHost = (path: string) =>
  path.endsWith("/Noli.app/Noli") || path.endsWith("/MobileSafari.app/MobileSafari");
/**
 * A process's party from its path or its parent: "lookup" when its launchd domain decides, null
 * when its parent's isn't known (it's then unknown, the app's).
 */
function quickParty(
  row: ReturnType<typeof simulatorProcesses>[number],
): Process["party"] | "lookup" | null {
  if (row.path.includes("/Noli.app/")) return "app";
  if (row.path.includes("/MobileSafari.app/")) return "browser";
  // A process the app or the browser spawned is theirs.
  if (row.ancestor !== null) {
    const ancestor = current(row.ancestor);
    if (ancestor === undefined || ancestor.party === "unknown") return null;
    if (ancestor.party !== "system") return ancestor.party;
  }
  // Only an extension or an XPC service runs in another app's domain (a web view's WebKit
  // networking, say); daemons are the simulator's own.
  return /\.(appex|xpc)\/|com\.apple\.WebKit\./.test(row.path) ? "lookup" : "system";
}
/** The owner launchctl names for a service, or null while it can't be read (a failed try). */
async function domainParty(row: PsRow): Promise<Process["party"] | null> {
  const owned = udid;
  tries.set(row.pid, (tries.get(row.pid) ?? 0) + 1);
  if (owned === null) return null;
  try {
    const { stdout } = await exec(
      "xcrun",
      ["simctl", "spawn", owned, "launchctl", "procinfo", String(row.pid)],
      { timeout: 10_000 },
    );
    // Only a domain line decides: another app's pid, or a domain that is no app's at all.
    const domain = domainOf(stdout);
    if (domain === null || domain === "system") return domain;
    const owner = current(domain);
    return owner === undefined || owner.party === "unknown" ? null : owner.party;
  } catch {
    return null;
  }
}

/** A phase starts at its marker: a lookup of a reserved name that never resolves (RFC 6761). */
async function phase(name: string, resolver: string): Promise<void> {
  await run(
    "dig",
    [`@${resolver}`, "+time=1", "+tries=1", `${MARKER_PREFIX}${name}${MARKER_SUFFIX}`],
    10_000,
  ).catch(() => "");
  log(`phase ${name}`);
  doing = `phase ${name}`;
  await sleep(1_000);
}

/** Pings to documentation addresses over each family, from `ping`: proof the capture names processes. */
async function control(): Promise<void> {
  await run("ping", ["-c", "1", "-t", "1", CONTROL_IPV4], 5_000).catch(() => "");
  await run("ping6", ["-c", "1", "-i", "1", CONTROL_IPV6], 5_000).catch(() => "");
}

async function flow(name: string): Promise<void> {
  log(`flow ${name}`);
  doing = `flow ${name}`;
  await run(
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

async function screenshot(name: string): Promise<void> {
  doing = `screenshot ${name}`;
  await simctl("io", udid!, "screenshot", NodePath.join(OUT, `${name}.png`));
}

/**
 * The app is stopped at each phase's end, inside it, and launched again in the next: URLSession
 * answers a server's idle close with two records, at the server's moment, so nothing pooled may
 * cross a phase. It goes to the background first, so what it does on leaving runs in the phase;
 * stopped, it leaves the kernel to close its sockets, with no record at all.
 */
// Each launch of the app, and when it was stopped: a look must have covered each.
const launches: Array<{ readonly from: number; to: number }> = [];
async function endPhase(): Promise<void> {
  await flow("home");
  await sleep(5_000);
  launches.at(-1)!.to = Date.now() / 1000;
  doing = "stopping the app";
  await simctl("terminate", udid!, BUNDLE);
  await sleep(5_000);
}
async function launch(): Promise<void> {
  doing = "launching the app";
  await simctl("launch", udid!, BUNDLE);
  launches.push({ from: Date.now() / 1000, to: Date.now() / 1000 });
  await sleep(3_000);
}

async function session(resolver: string): Promise<void> {
  await phase("launch", resolver);
  await launch();
  await sleep(120_000);
  await screenshot("1-launch");
  await endPhase();

  await phase("firstrun", resolver);
  await launch();
  await flow("firstrun-open");
  await sleep(15_000);
  await screenshot("2-sign-in");
  await flow("firstrun-leave");
  // Later phases judge any browser connection: nothing after this one should open it.
  await simctl("terminate", udid!, SAFARI);
  await flow("firstrun-done");
  await endPhase();

  await phase("radio", resolver);
  await launch();
  await flow("radio-play");
  await sleep(40_000);
  await screenshot("3-radio");
  await flow("radio-search");
  await sleep(10_000);
  await flow("radio-stop");
  await endPhase();

  await phase("openvsx", resolver);
  await launch();
  await flow("openvsx");
  await sleep(10_000);
  await screenshot("4-openvsx");
  await endPhase();

  await phase("browse", resolver);
  await launch();
  await flow("browse");
  await sleep(20_000);
  await screenshot("5-browse");
  await endPhase();

  await phase("mesh", resolver);
  await launch();
  await flow("mesh");
  await sleep(60_000);
  await screenshot("6-mesh");
  await endPhase();
  if (Date.now() - started > CAPTURE_LIMIT_MS) throw new Error("the session outran its capture");
  await control();
  await phase(END_PHASE, resolver);
}

/** The watcher saw what it had to: no long gap between looks, and the app through each launch. */
function coverage(): string | null {
  const long = gaps.filter((gap) => gap.seconds > LONGEST_GAP_SECONDS);
  if (long.length > 0) {
    const when = long
      .map(
        (gap) =>
          `${gap.seconds.toFixed(1)} s to ${new Date(gap.at * 1000).toISOString().slice(11, 19)}, during ${gap.during}`,
      )
      .join("; ");
    return `the process watcher went too long between looks, so a process could have come and gone unseen: ${when}`;
  }
  if (unrooted)
    return "a look while capturing found no launchd_sim, so the simulator's processes went unseen";
  // The app's own executable, not a helper of its, must cover each launch.
  const app = [...processes.values()]
    .flat()
    .filter((process) => process.party === "app" && process.path.endsWith("/Noli.app/Noli"));
  for (const [index, { from, to }] of launches.entries()) {
    const covered = app.some((process) => process.from <= from + 5 && process.to >= to);
    if (!covered) return `no sighting of the app's process covered its launch ${index + 1}`;
  }
  return null;
}

/**
 * The way down, shared by the session's end and a signal, each step run once whoever asks first:
 * the capture stopped (its result kept, for both to report), then the simulator deleted.
 */
let stopped: { readonly ok: boolean; readonly said: string } | null = null;
// Read through a function: the closures above set it, out of TypeScript's sight.
const stopOutcome = () => stopped;
let stopping: Promise<void> | null = null;
let removing: Promise<void> | null = null;
// Whether a capture was ever started: only then is there one to delete.
let everCaptured = false;
function stopCapture(): Promise<void> {
  stopping ??= (async () => {
    await starting?.catch(() => "");
    if (!capturing) {
      stopped = { ok: true, said: "" };
      return;
    }
    const result = await wrapper("stop");
    stopped = { ok: result.status === 0, said: result.said || `exit ${result.status}` };
    // The last stretch, from the last look to the capture's end, counts too.
    if (lastLook !== null) {
      gaps.push({
        seconds: Date.now() / 1000 - lastLook,
        at: Date.now() / 1000,
        during: "the capture's stop",
      });
    }
    capturing = false;
  })();
  return stopping;
}
let creating: Promise<string> | null = null;
let removeFailed: string | null = null;
function removeSimulator(): Promise<void> {
  removing ??= (async () => {
    // A simulator being created is waited for, so it can't outlive the run.
    await creating?.catch(() => "");
    const owned = udid;
    if (owned === null) return;
    udid = null;
    await detached("xcrun", ["simctl", "shutdown", owned], 120_000);
    const deleted = await detached("xcrun", ["simctl", "delete", owned], 120_000);
    if (deleted.status !== 0) {
      removeFailed = `the simulator ${owned} wasn't deleted (${deleted.said || `exit ${deleted.status}`}): delete it with xcrun simctl delete ${owned}`;
    }
  })();
  return removing;
}
async function cleanUp(): Promise<void> {
  await stopCapture();
  await removeSimulator();
}
const stopAdvice = () =>
  `the capture didn't stop (${stopOutcome()?.said}): stop it with sudo -n ${WRAPPER} stop ${CAPTURE}`;
/**
 * Deletes the capture, and confirms it's gone: the whole Mac's traffic never outlives a run
 * unnoticed. Returns why it couldn't, if it couldn't.
 */
function clean(): string | null {
  if (!everCaptured) return null;
  const result = NodeChildProcess.spawnSync("sudo", ["-n", WRAPPER, "clean", CAPTURE], {
    encoding: "utf8",
    timeout: 30_000,
  });
  return confirmGone(result.status, result.error?.message ?? result.stderr.trim());
}
/** The capture is gone only if clean succeeded and the file is known not to be there. */
function confirmGone(status: number | null, said: string): string | null {
  let gone = false;
  try {
    NodeFS.lstatSync(CAPTURED);
  } catch (error) {
    gone = (error as NodeJS.ErrnoException).code === "ENOENT";
  }
  if (status !== 0 || !gone) {
    return `the capture ${CAPTURED} may still be there (clean: ${said || `exit ${status}`}): delete it with sudo -n ${WRAPPER} clean ${CAPTURE}`;
  }
  return null;
}
/**
 * The wrapper, in a process group of its own, for the stop and a signal's clean: a second Ctrl-C at
 * the terminal reaches only this script, which ignores it. (The session's own clean, at its end, is
 * synchronous; a Ctrl-C there still leaves its "may still be there" report.)
 */
function wrapper(
  action: "stop" | "clean",
): Promise<{ status: number | null; said: string; stdout: string }> {
  return detached("sudo", ["-n", WRAPPER, action, CAPTURE], 30_000);
}
/** A command in a process group of its own, out of a terminal Ctrl-C's reach, with its result. */
function detached(
  command: string,
  args: ReadonlyArray<string>,
  timeoutMs: number,
): Promise<{ status: number | null; said: string; stdout: string }> {
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(command, args, {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let said = "";
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (said += chunk.toString()));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ status: null, said: error.message, stdout });
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, said: said.trim(), stdout });
    });
  });
}

/** How many packets tcpdump says the kernel dropped, from the wrapper's log; null if it doesn't say. */
function dropped(): number | null {
  try {
    return droppedIn(NodeFS.readFileSync(CAPTURED.replace(/\.pcapng$/, ".log"), "utf8"));
  } catch {
    return null;
  }
}
let interrupted = false;
let starting: Promise<string> | null = null;
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
] as const) {
  // One way out: no capture starts after this, one starting is waited for, and the capture is
  // stopped and deleted before anything else, out of a second signal's reach.
  process.on(signal, () => {
    if (interrupted) return;
    interrupted = true;
    void (async () => {
      // The same stop the session's end may already have begun: its result, either way.
      await stopCapture();
      const said: string[] = [];
      if (stopOutcome()?.ok === false) said.push(stopAdvice());
      if (everCaptured) {
        const cleaned = await wrapper("clean");
        const left = confirmGone(cleaned.status, cleaned.said);
        if (left !== null) said.push(left);
      }
      try {
        console.error(
          said.length > 0
            ? ["interrupted, and the capture's clean-up didn't finish:", ...said].join("\n")
            : everCaptured
              ? "interrupted: the capture was stopped and deleted"
              : "interrupted before any capture began",
        );
      } catch {
        // The terminal may be gone (SIGHUP).
      }
      await removeSimulator();
      if (removeFailed !== null) {
        try {
          console.error(removeFailed);
        } catch {
          // The terminal may be gone.
        }
      }
      process.exit(code);
    })();
  });
}

let failed: unknown = null;
let network: Host | null = null;
let watcher: Promise<void> | null = null;
try {
  for (const tool of ["maestro", "dig", "/opt/homebrew/bin/tshark"]) await run("which", [tool]);
  // The judgement's filter compiles before anything is captured, so a run is never wasted on it.
  await run("/opt/homebrew/bin/dftest", [displayFilter([1, 2], { tcp: [3], udp: [4] })]);
  await run("sudo", ["-n", WRAPPER, "status", CAPTURE]);
  network = await host();
  // Out of a terminal Ctrl-C's reach, so the device CoreSimulator makes is always named back.
  creating = detached(
    "xcrun",
    ["simctl", "create", `noli-gate-${STAMP.slice(0, 19)}`, options.device, options.runtime],
    120_000,
  ).then((created) => {
    if (created.status !== 0) throw new Error(`simctl create failed: ${created.said}`);
    return created.stdout;
  });
  udid = (await creating).trim();
  if (interrupted) throw new Error("interrupted");
  log(`simulator ${udid}`);
  await simctl("boot", udid);
  await run("xcrun", ["simctl", "bootstatus", udid, "-b"], 300_000);
  await simctl("install", udid, APP);
  watcher = watchProcesses();
  // The simulator's processes are all known before anything is judged.
  for (let wait = 0; sweeps < 2 || looking.size > 0; wait += 1) {
    if (wait > 600) throw new Error("the process watcher never finished its first looks");
    await sleep(500);
  }
  // Never after an interrupt; set first, so a start that times out after tcpdump began is stopped.
  if (interrupted) throw new Error("interrupted");
  capturing = true;
  everCaptured = true;
  starting = run("sudo", ["-n", WRAPPER, "start", CAPTURE]);
  await starting;
  if (interrupted) throw new Error("interrupted");
  // tcpdump takes a moment to open PKTAP: the control's pings go out more than once.
  await sleep(5_000);
  for (let ping = 0; ping < 3; ping += 1) {
    await control();
    await sleep(1_000);
  }
  // The markers go to an IPv4 resolver where there is one: a scoped IPv6 one can't be dug.
  await session(
    network.resolvers.find((resolver) => resolver.includes(".")) ?? network.resolvers[0]!,
  );
  await sleep(2_000);
} catch (error) {
  failed = error;
} finally {
  // Once interrupted, the signal's way out does the rest, and exits: nothing here may cut it short.
  if (interrupted) await new Promise<never>(() => {});
  try {
    if (udid !== null) await screenshot("last");
  } catch {
    // The simulator may be gone.
  }
  await cleanUp();
  await watcher;
  // Lookups still running settle or give up; whatever is left stays unknown, the app's.
  for (let wait = 0; looking.size > 0 && wait < 30; wait += 1) await sleep(500);
}
if (interrupted) await new Promise<never>(() => {});
// Everything after the capture, under one guard: whatever happens, the capture is deleted and
// confirmed gone, unless kept to debug, and a run that can't confirm that fails.
let code = 1;
// The capture's stop is said first, before anything that can throw: tcpdump may still be running.
if (stopOutcome()?.ok === false) {
  console.error(stopAdvice());
  failed ??= new Error("the capture didn't stop");
}
if (removeFailed !== null) {
  console.error(removeFailed);
  failed ??= new Error("the simulator wasn't deleted");
}
try {
  NodeFS.writeFileSync(
    NodePath.join(OUT, "processes.json"),
    `${JSON.stringify([...processes.values()].flat(), null, 2)}\n`,
  );
  if (network !== null) {
    NodeFS.writeFileSync(
      NodePath.join(OUT, "network.json"),
      `${JSON.stringify(network, null, 2)}\n`,
    );
  }
  // A capture that lost packets may have lost a whole connection of the app's.
  if (failed === null) {
    const lost = dropped();
    if (lost === null)
      failed = new Error("the capture's log doesn't say how many packets it dropped");
    else if (lost > 0)
      failed = new Error(
        `the capture dropped ${lost} packets, so a connection of the app's could be missing`,
      );
  }
  // A run whose watcher missed the app, or looked away too long, can't have judged it.
  if (failed === null) {
    const missed = coverage();
    if (missed !== null) failed = new Error(missed);
  }
  if (failed !== null || network === null) {
    console.error(`the session did not finish, so its capture proves nothing: ${String(failed)}`);
  } else {
    code = analyzeAndReport(
      CAPTURED,
      [...processes.values()].flat(),
      network,
      NodePath.join(OUT, "session-report.md"),
      options.allowlist ?? ALLOWLIST,
    );
  }
} catch (error) {
  console.error(`the judgement failed: ${String(error)}`);
  code = 1;
} finally {
  // The capture holds all of the Mac's traffic: it never outlives its judgement, unless kept to debug.
  if (options["keep-capture"] && failed === null) {
    console.error(`kept ${CAPTURED}: clean it with sudo -n ${WRAPPER} clean ${CAPTURE}`);
  } else {
    const left = clean();
    if (left !== null) {
      console.error(left);
      code = 1;
    }
  }
}
process.exit(code);
