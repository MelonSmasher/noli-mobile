import { describe, expect, it } from "vite-plus/test";

import type { Process } from "./pktap.mts";
import {
  domainOf,
  droppedIn,
  observe,
  parsePs,
  type PsRow,
  seconds,
  simulatorProcesses,
} from "./processes.mts";

const LAUNCHD = 100;
const HOME = "/Devices/SIM-1/data/Containers/Bundle/";
const row = (pid: number, ppid: number, path: string, started = 1000): PsRow => ({
  pid,
  ppid,
  started,
  path,
});

describe("the iOS gate's process watcher", () => {
  it("reads ps's elapsed times and rows, dating each process from its start", () => {
    expect(seconds("05")).toBe(5);
    expect(seconds("01:05")).toBe(65);
    expect(seconds("02:01:05")).toBe(7265);
    expect(seconds("1-02:01:05")).toBe(93_665);
    expect(parsePs("  201   100   01:05 /Sim Runtime/App.app/App\n junk\n", 2000)).toEqual([
      { pid: 201, ppid: 100, started: 1935, path: "/Sim Runtime/App.app/App" },
    ]);
  });

  it("finds every descendant of the simulator's launchd_sim, with its topmost ancestor", () => {
    const rows = [
      row(LAUNCHD, 1, "/usr/libexec/launchd_sim"),
      row(201, LAUNCHD, `${HOME}X/Noli.app/Noli`),
      row(202, 201, "/usr/bin/helper"),
      row(203, 202, "/usr/bin/grandchild"),
      row(204, LAUNCHD, "/usr/libexec/assetsd"),
      // Another simulator's process, and the Mac's.
      row(301, 300, "/usr/libexec/assetsd"),
      row(401, 1, "/Applications/Noli.app/Contents/MacOS/Noli"),
    ];
    expect(
      simulatorProcesses(rows, LAUNCHD, HOME).map((found) => [found.pid, found.ancestor]),
    ).toEqual([
      [201, null],
      [202, 201],
      [203, 201],
      [204, null],
    ]);
    // The app is found by its home even when its parent isn't launchd_sim.
    expect(
      simulatorProcesses([row(501, 77, `${HOME}Y/Noli.app/Noli`)], LAUNCHD, HOME).map(
        (found) => found.pid,
      ),
    ).toEqual([501]);
  });

  it("sees a process again, closes it at the first look that misses it, and tells a reused PID apart", () => {
    const processes = new Map<number, Process[]>();
    const app = row(201, LAUNCHD, `${HOME}X/Noli.app/Noli`);
    expect(observe(processes, [app], 1010)).toEqual([app]);
    processes.set(201, [{ pid: 201, path: app.path, party: "app", from: 1000, to: 1010 }]);
    // Seen again, then exiting under ps's parenthesised name: the same process.
    expect(observe(processes, [app], 1020)).toEqual([]);
    expect(observe(processes, [{ ...app, path: "(Noli)" }], 1030)).toEqual([]);
    expect(processes.get(201)!.at(-1)).toMatchObject({ to: 1030 });
    // Gone: closed at this look, not at the last one that saw it.
    expect(observe(processes, [], 1031)).toEqual([]);
    expect(processes.get(201)!.at(-1)).toMatchObject({ to: 1031, ended: 1031 });
    // The PID again, later: a new process.
    const reused = row(201, LAUNCHD, "/usr/libexec/other", 1500);
    expect(observe(processes, [reused], 1510)).toEqual([reused]);
  });

  it("takes a service's owner only from a domain line launchctl prints", () => {
    expect(
      domainOf("\tbundle id = com.apple.WebKit.Networking\n\tdomain = pid/79574 [MobileSafari]\n"),
    ).toBe(79574);
    expect(domainOf("\tdomain = system\n")).toBe("system");
    expect(domainOf("\tdomain = user/501\n")).toBe("system");
    // An error printed with success, or a format this doesn't know: a failed read.
    expect(domainOf("Could not find service in domain\n")).toBeNull();
    expect(domainOf("\tdomain = com.apple.xpc.launchd.domain.pid.Noli.79574\n")).toBeNull();
    expect(domainOf("\tdomain = pid/unknown\n")).toBeNull();
    expect(domainOf("")).toBeNull();
  });

  it("reads tcpdump's drop count: the kernel's line required, every count summed", () => {
    expect(
      droppedIn(
        "862 packets captured\n868 packets received by filter\n0 packets dropped by kernel\n",
      ),
    ).toBe(0);
    expect(droppedIn("13107 packets dropped by kernel\n4 packets dropped by interface\n")).toBe(
      13_111,
    );
    expect(droppedIn("862 packets captured\n")).toBeNull();
    expect(droppedIn("")).toBeNull();
  });
});
