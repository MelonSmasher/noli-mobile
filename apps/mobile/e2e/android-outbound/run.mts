// oxlint-disable effecttsgo/node-builtin-import -- A device script run by hand at promotion.
/**
 * The dynamic outbound gate's session on the Android emulator (README.md): a fresh read-only boot
 * captured with -tcpdump, the production release installed, the app's and the browser's packets
 * marked by UID, the phases of .noli-port/outbound-allowed.json walked, then the capture judged.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { analyzeAndReport } from "./analyze.mts";
import {
  APP_DSCP,
  BROWSER_DSCP,
  CONTROL_DSCP,
  CONTROL_IPV4,
  CONTROL_IPV6,
  END_PHASE,
  MARKER_PREFIX,
  MARKER_SUFFIX,
} from "./outbound.mts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    apk: { type: "string" },
    avd: { type: "string" },
    port: { type: "string", default: "5556" },
    out: { type: "string" },
    package: { type: "string", default: "codes.noli.mobile" },
    scheme: { type: "string", default: "noli" },
    browser: { type: "string", default: "com.android.chrome" },
  },
});
if (options.apk === undefined || !NodeFS.existsSync(options.apk) || options.avd === undefined) {
  console.error(
    "usage: node apps/mobile/e2e/android-outbound/run.mts --apk <production release apk> --avd <name> [--port 5556] [--out <dir>]",
  );
  process.exit(2);
}
const APK = options.apk;
const AVD = options.avd;
const PORT = Number(options.port);
// The emulator's console ports are the even ones from 5554 to 5682; adb takes the next.
if (!Number.isInteger(PORT) || PORT % 2 !== 0 || PORT < 5554 || PORT > 5682) {
  console.error("--port must be an even number from 5554 to 5682");
  process.exit(2);
}
const PACKAGE = options.package;
const SERIAL = `emulator-${PORT}`;
const OUT =
  options.out ?? `/tmp/noli-android-outbound-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const PCAP = NodePath.join(OUT, "session.pcap");
const SDK = process.env.ANDROID_HOME ?? NodePath.join(process.env.HOME ?? "", "Android/Sdk");
// The shell's UID: its pings are the control that proves marks reach the capture.
const SHELL_UID = 2000;
const EGRESS = "noli_gate_egress";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message: string) =>
  console.log(`${new Date().toISOString().slice(11, 19)} ${message}`);

function adb(...args: string[]): string {
  // Once this run's emulator is gone, its serial may be another's: nothing more goes to it.
  if (exited()) throw new Error("this run's emulator has exited");
  return NodeChildProcess.execFileSync("adb", ["-s", SERIAL, ...args], {
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}
const shell = (command: string) => adb("shell", command);

// The emulator this run started, once it has proven it is the one on the port.
let emulator: NodeChildProcess.ChildProcess | null = null;
let owned = false;
const exited = () =>
  emulator === null || emulator.exitCode !== null || emulator.signalCode !== null;

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = NodeNet.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

/** Whether the process listening on the console port is the emulator this run started, or its child. */
function holdsConsole(): boolean {
  const listing = NodeChildProcess.execFileSync("ss", ["-ltnpH", `sport = :${PORT}`], {
    encoding: "utf8",
  });
  const pids = [...listing.matchAll(/pid=(\d+)/g)].map((match) => Number(match[1]));
  return pids.some((pid) => {
    for (let at = pid, depth = 0; at > 1 && depth < 4; depth += 1) {
      if (at === emulator?.pid) return true;
      const stat = NodeFS.readFileSync(`/proc/${at}/stat`, "utf8");
      at = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    }
    return false;
  });
}

async function boot(): Promise<void> {
  if (NodeChildProcess.execFileSync("adb", ["devices"], { encoding: "utf8" }).includes(SERIAL)) {
    throw new Error(`${SERIAL} is already running; pick a free --port`);
  }
  if (!(await portFree(PORT)) || !(await portFree(PORT + 1))) {
    throw new Error(`port ${PORT} or ${PORT + 1} is taken; pick a free --port`);
  }
  NodeFS.mkdirSync(OUT, { recursive: true });
  emulator = NodeChildProcess.spawn(
    NodePath.join(SDK, "emulator/emulator"),
    // Read-only: changes are thrown away when it exits, and the AVD stays as it was.
    [
      "-avd",
      AVD,
      "-port",
      String(PORT),
      "-read-only",
      "-no-snapshot",
      "-no-window",
      "-no-audio",
      "-no-boot-anim",
      "-memory",
      "4096",
      "-gpu",
      "swiftshader_indirect",
      "-tcpdump",
      PCAP,
    ],
    { stdio: ["ignore", NodeFS.openSync(NodePath.join(OUT, "emulator.log"), "w"), "inherit"] },
  );
  for (let wait = 0; wait < 120; wait += 1) {
    await sleep(2_000);
    // Never act on a device unless this run's emulator is alive and holds the port.
    if (exited()) throw new Error("the emulator exited while booting (see emulator.log)");
    let booted = false;
    try {
      booted = shell("getprop sys.boot_completed").trim() === "1";
    } catch {
      // Not up yet.
    }
    if (booted) {
      if (!holdsConsole()) throw new Error(`${SERIAL} is not the emulator this run started`);
      owned = true;
      return;
    }
  }
  throw new Error(`${SERIAL} did not boot`);
}

interface Node {
  readonly label: string;
  readonly className: string;
  readonly clickable: boolean;
  readonly checked: boolean;
  readonly center: readonly [number, number];
}

const unescape = (value: string) =>
  value
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** What uiautomator sees on screen: each node's text, or else its description. */
async function screen(): Promise<Node[]> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      shell("uiautomator dump /sdcard/noli-gate-ui.xml");
      const xml = adb("exec-out", "cat", "/sdcard/noli-gate-ui.xml");
      return [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(([, attributes]) => {
        const attribute = (name: string) =>
          unescape(new RegExp(`\\b${name}="([^"]*)"`).exec(attributes!)?.[1] ?? "");
        const [x1, y1, x2, y2] = (attribute("bounds").match(/\d+/g) ?? ["0", "0", "0", "0"]).map(
          Number,
        );
        return {
          label: attribute("text") || attribute("content-desc"),
          className: attribute("class"),
          clickable: attribute("clickable") === "true",
          checked: attribute("checked") === "true",
          center: [Math.round((x1! + x2!) / 2), Math.round((y1! + y2!) / 2)] as const,
        };
      });
    } catch {
      await sleep(1_000);
    }
  }
  throw new Error("uiautomator could not read the screen");
}

/** Waits for a node, the clickable one first when several match. */
async function find(
  match: (node: Node) => boolean,
  what: string,
  timeoutMs = 15_000,
): Promise<Node> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const nodes = (await screen())
      .filter(match)
      .sort((a, b) => Number(b.clickable) - Number(a.clickable));
    if (nodes[0] !== undefined) return nodes[0];
    if (Date.now() > deadline) throw new Error(`never on screen: ${what}`);
    await sleep(1_000);
  }
}
const press = (node: Node) => shell(`input tap ${node.center[0]} ${node.center[1]}`);
async function tap(label: string, timeoutMs?: number): Promise<void> {
  press(await find((node) => node.label === label, label, timeoutMs));
  log(`tapped ${label}`);
  await sleep(1_500);
}
const back = () => shell("input keyevent 4");
function top(): void {
  for (let swipe = 0; swipe < 5; swipe += 1) shell("input swipe 540 700 540 1900 200");
}
async function scrollTo(label: string): Promise<void> {
  for (let swipe = 0; swipe < 10; swipe += 1) {
    const node = (await screen()).find((candidate) => candidate.label === label);
    if (node !== undefined) {
      press(node);
      log(`tapped ${label}`);
      await sleep(1_500);
      return;
    }
    shell("input swipe 540 1700 540 700 400");
    await sleep(800);
  }
  throw new Error(`never on screen: ${label}`);
}
function screenshot(name: string): void {
  if (exited()) throw new Error("this run's emulator has exited");
  NodeFS.writeFileSync(
    NodePath.join(OUT, `${name}.png`),
    NodeChildProcess.execFileSync("adb", ["-s", SERIAL, "exec-out", "screencap", "-p"], {
      maxBuffer: 1 << 26,
      timeout: 60_000,
    }),
  );
}
const quietly = (command: string) => {
  try {
    shell(command);
  } catch {
    // The control pings get no answer, and the marker lookups no address: both are the point.
  }
};

/** A phase starts at its marker: a lookup of a reserved name that never resolves. */
async function phase(name: string): Promise<void> {
  quietly(`ping -c 1 -W 1 ${MARKER_PREFIX}${name}${MARKER_SUFFIX}`);
  log(`phase ${name}`);
  await sleep(1_000);
}

/** The shell's pings to documentation addresses over each family, with the control's mark. */
function control(): void {
  quietly(`su ${SHELL_UID} ping -c 1 -W 1 ${CONTROL_IPV4}`);
  quietly(`su ${SHELL_UID} ping6 -c 1 -W 1 ${CONTROL_IPV6}`);
}

const uidOf = (name: string) => {
  const line = shell("pm list packages -U")
    .split("\n")
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate.startsWith(`package:${name} uid:`));
  if (line === undefined) throw new Error(`${name} is not installed`);
  return Number(line.slice(line.lastIndexOf(":") + 1));
};
let appUid = 0;

async function prepare(): Promise<void> {
  adb("root");
  await sleep(2_000);
  adb("wait-for-device");
  for (const scale of [
    "window_animation_scale",
    "transition_animation_scale",
    "animator_duration_scale",
  ]) {
    shell(`settings put global ${scale} 0`);
  }
  // The emulator's -tcpdump sees only its mobile-data link; Wi-Fi goes through netsim, uncaptured.
  shell("svc wifi disable");
  shell("settings put global private_dns_mode off");
  for (let wait = 0; !shell("ip route get 1.1.1.1").includes("dev eth0"); wait += 1) {
    if (wait > 30) throw new Error("the default route never moved to the mobile-data link");
    await sleep(1_000);
  }
  if (
    shell("pm list packages")
      .split("\n")
      .some((line) => line.trim() === `package:${PACKAGE}`)
  ) {
    shell(`pm uninstall ${PACKAGE}`);
  }
  adb("install", APK);
  appUid = uidOf(PACKAGE);
  const browser = uidOf(options.browser);
  for (const tables of ["iptables", "ip6tables"]) {
    for (const [uid, dscp] of [
      [appUid, APP_DSCP],
      [browser, BROWSER_DSCP],
      [SHELL_UID, CONTROL_DSCP],
    ] as const) {
      shell(
        `${tables} -w -t mangle -I OUTPUT -m owner --uid-owner ${uid} -j DSCP --set-dscp ${dscp}`,
      );
    }
    // Only the captured link: the app can't reach out by any other interface unseen.
    shell(`${tables} -w -N ${EGRESS}`);
    shell(`${tables} -w -A ${EGRESS} -o lo -j RETURN`);
    shell(`${tables} -w -A ${EGRESS} -o eth0 -j RETURN`);
    shell(`${tables} -w -A ${EGRESS} -j REJECT`);
    shell(`${tables} -w -I OUTPUT -m owner --uid-owner ${appUid} -j ${EGRESS}`);
  }
  log(
    `${PACKAGE} (uid ${appUid}) marked ${APP_DSCP}, ${options.browser} (uid ${browser}) ${BROWSER_DSCP}`,
  );
  await sleep(20_000);
  control();
}

/** The capture's setup still holds: Wi-Fi off, the mobile-data route, the app's marks, no escape. */
function checkSetup(): void {
  const problems: string[] = [];
  if (shell("settings get global wifi_on").trim() !== "0") problems.push("Wi-Fi came back on");
  if (!shell("ip route get 1.1.1.1").includes("dev eth0")) problems.push("the route left eth0");
  for (const tables of ["iptables", "ip6tables"]) {
    const mangle = shell(`${tables} -w -t mangle -nvxL OUTPUT`);
    const output = shell(`${tables} -w -nvxL OUTPUT`);
    const egress = shell(`${tables} -w -nvxL ${EGRESS}`);
    NodeFS.writeFileSync(NodePath.join(OUT, `${tables}.txt`), `${mangle}\n${output}\n${egress}`);
    // The reject chain proves nothing unless the app's packets still pass through it.
    const hooked = output
      .split("\n")
      .find((line) => line.includes(`owner UID match ${appUid}`) && line.includes(EGRESS));
    if (hooked === undefined)
      problems.push(`${tables} no longer sends the app's packets past its guard`);
    else if (tables === "iptables" && Number(hooked.trim().split(/\s+/)[0]) === 0) {
      problems.push("iptables sent none of the app's packets past its guard");
    }
    const marked = mangle
      .split("\n")
      .find((line) => line.includes(`owner UID match ${appUid}`) && line.includes("DSCP set 0x2e"));
    if (marked === undefined) problems.push(`${tables} lost the app's mark`);
    else if (tables === "iptables" && Number(marked.trim().split(/\s+/)[0]) === 0) {
      problems.push("iptables marked none of the app's packets");
    }
    const rejected = egress.split("\n").find((line) => line.includes("REJECT"));
    if (rejected === undefined || Number(rejected.trim().split(/\s+/)[0]) !== 0) {
      problems.push(`${tables} saw the app try another interface`);
    }
  }
  if (problems.length > 0) throw new Error(`the capture's setup broke: ${problems.join("; ")}`);
}

async function session(): Promise<void> {
  await phase("launch");
  shell(`am start -W -n ${PACKAGE}/.MainActivity`);
  await sleep(120_000);
  screenshot("1-launch");

  await phase("firstrun");
  await tap("Get started");
  // The button appears once the control plane hands out a sign-in link.
  await tap("Sign in to Tailscale", 60_000);
  // A fresh browser profile runs its own first run before the page.
  const skips = new Set(["Use without an account", "No thanks", "No, thanks", "Accept & continue"]);
  const deadline = Date.now() + 90_000;
  for (;;) {
    const nodes = await screen();
    // The page itself, over a sound connection: an error page shows the address too.
    const atPage = nodes.some((node) => node.label.includes("login.tailscale.com"));
    if (atPage && nodes.some((node) => node.label === "Connection is secure")) break;
    if (Date.now() > deadline) throw new Error("the sign-in page never opened");
    const skip = nodes.find((node) => node.clickable && skips.has(node.label));
    if (skip !== undefined) press(skip);
    await sleep(2_000);
  }
  await sleep(15_000);
  screenshot("2-sign-in");
  shell(`am start -n ${PACKAGE}/.MainActivity`);
  await tap("Turn off Noli Mesh");
  await find((node) => node.label === "Turn on Noli Mesh", "Noli Mesh off");
  // Later phases judge any browser connection: nothing after this one should open it.
  shell(`am force-stop ${options.browser}`);
  await tap("Back to Welcome");
  await tap("Not now");

  await phase("radio");
  await tap("Settings");
  await scrollTo("Labs");
  const nodes = await screen();
  const hint = nodes.find((node) => node.label.startsWith("Turning it on does not start playback"));
  const toggle = nodes
    .filter((node) => node.className === "android.widget.Switch" && !node.checked)
    .sort(
      (a, b) =>
        Math.abs(a.center[1] - (hint?.center[1] ?? 0)) -
        Math.abs(b.center[1] - (hint?.center[1] ?? 0)),
    )[0];
  if (hint === undefined || toggle === undefined)
    throw new Error("never on screen: the Radio switch");
  press(toggle);
  await tap("Open the player");
  // A preset only: a searched station streams from whatever host it names.
  await tap("Play radio");
  const live = Date.now() + 45_000;
  for (;;) {
    const labels = (await screen()).map((node) => node.label);
    if (labels.some((label) => label.startsWith("Stream unavailable")))
      throw new Error("the radio could not play");
    if (labels.includes("Pause radio") && !labels.includes("Connecting…")) break;
    if (Date.now() > live) throw new Error("the radio never went live");
    await sleep(1_000);
  }
  await sleep(40_000);
  screenshot("3-radio");
  await tap("Find a station");
  shell("input text jazz");
  shell("input keyevent 66");
  await sleep(10_000);
  await tap("Stop radio");
  await tap("Close");
  await sleep(5_000);

  await phase("openvsx");
  back();
  await sleep(1_500);
  top();
  await tap("Appearance");
  await scrollTo("Search for Dracula");
  press(
    await find(
      (node) => node.clickable && node.label.startsWith("Install "),
      "an Install button",
      30_000,
    ),
  );
  await find((node) => node.label.startsWith("Remove "), "the installed theme", 30_000);
  await sleep(10_000);
  screenshot("4-openvsx");

  await phase("browse");
  top();
  for (const label of ["Ocean theme", "Dark appearance", "System appearance"]) await tap(label);
  back();
  await sleep(1_500);
  for (const page of ["General", "Chat", "Thread rows", "Navigation tabs", "Keyboard", "Voice"]) {
    top();
    await scrollTo(page);
    await sleep(2_000);
    back();
    await sleep(1_500);
  }
  // Without a machine the composer can't be reached; the new-chat flow's search is the nearest.
  shell(`am start -a android.intent.action.VIEW -d ${options.scheme}://new ${PACKAGE}`);
  await tap("Search projects");
  shell("input text hello%sfrom%sthe%sgate");
  back();
  await sleep(1_000);
  back();
  await sleep(20_000);
  screenshot("5-browse");

  await phase("mesh");
  await tap("Settings");
  top();
  press(
    await find((node) => node.clickable && node.label.startsWith("Noli Mesh"), "the Noli Mesh row"),
  );
  await tap("Turn on Noli Mesh");
  await sleep(60_000);
  screenshot("6-mesh");
  // Stopped inside the phase, so nothing of the app's is left running past its end.
  shell(`am force-stop ${PACKAGE}`);
  await sleep(3_000);
  checkSetup();
  control();
  await phase(END_PHASE);
}

async function stop(): Promise<void> {
  if (emulator === null || exited()) return;
  try {
    // Only an emulator this run proved it owns is asked to stop by its serial; that flushes the capture.
    if (owned) adb("emu", "kill");
    else emulator.kill();
  } catch {
    emulator.kill();
  }
  const gone = (ms: number) =>
    new Promise<boolean>((resolve) => {
      if (exited()) return resolve(true);
      const timer = setTimeout(() => resolve(false), ms);
      emulator!.once("exit", () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  if (await gone(60_000)) return;
  emulator.kill("SIGKILL");
  await gone(10_000);
}
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  process.once(signal, () => {
    emulator?.kill();
    process.exit(code);
  });
}

let failed: unknown = null;
try {
  await boot();
  await prepare();
  await session();
} catch (error) {
  failed = error;
} finally {
  if (owned) {
    try {
      screenshot("last");
    } catch {
      // The device may be gone.
    }
  }
  await stop();
}
if (failed !== null) {
  console.error(`the session did not finish, so its capture proves nothing: ${String(failed)}`);
  process.exit(1);
}
process.exit(analyzeAndReport(PCAP));
