import { useRoute } from "@react-navigation/native";
import { useEffect, useState } from "react";

import { frameMeter } from "../../../../modules/noli-frame-meter";

import { useRouteVisible } from "../../../navigation/useRouteVisible";
import { InboxList, type InboxServer } from "../InboxScreen";
import { ProjectIconCache, systemIconClock, type IconSource } from "../../projects/icon-cache";
import { ProjectIconCacheContext } from "../../projects/ProjectIcon";
import { stressInbox } from "./generate";
import { STRESS_ICONS } from "./icons";

/** Threads and machines the scroll check runs on. */
export const STRESS_THREADS = 1_000;
export const STRESS_MACHINES = 3;

const resolved = () => Promise.resolve();

/**
 * The real inbox list over a generated 1,000-thread, three-machine inbox, for
 * measuring scroll frame times on the emulator and devices, and for the
 * nav-map UI tests that open a thread from a row (`settings/InboxStress`).
 * Its machines aren't paired, so actions report them offline and an opened
 * thread shows its unpaired state; only rows, scrolling and taps are under test.
 * Rows carry generated project icons unless the link says
 * `?icons=off`, so a scroll run compares both. With `?connections=mixed` the
 * second machine is reconnecting and the third offline, so a UI test sees
 * each row state. Each second it logs the frames the native
 * meter counted (`[inbox-stress] frames …`).
 */
export function InboxStressScreen() {
  const visible = useRouteVisible();
  const params = useRoute().params as InboxStressParams | undefined;
  const withIcons = params?.icons !== "off";
  useFrameLog(withIcons);
  const mixed = params?.connections === "mixed";
  const [machines] = useState(() =>
    stressInbox(STRESS_THREADS, STRESS_MACHINES, Date.now()).map((machine, index) =>
      mixed && index > 0
        ? {
            ...machine,
            online: false,
            connecting: index === 1 ? ("reconnecting" as const) : null,
            source: "cache" as const,
          }
        : machine,
    ),
  );
  useEffect(() => {
    // warn reaches the device log (logcat ReactNativeJS, the simulator log) in release builds too.
    console.warn(`[inbox-stress] ${STRESS_THREADS} threads on ${STRESS_MACHINES} machines`);
  }, []);
  const [servers] = useState<InboxServer[]>(() =>
    machines.map((machine) => ({
      machineId: machine.machineId,
      label: machine.label,
      online: machine.online,
      connection: {
        state: machine.online ? "connected" : (machine.connecting ?? "offline"),
      },
      cachedAtMs: null,
    })),
  );
  const [icons] = useState(
    () =>
      new ProjectIconCache(stressIconSource(withIcons ? WITH_ICONS : new Set()), systemIconClock),
  );
  useEffect(() => () => icons.dispose(), [icons]);
  return (
    <ProjectIconCacheContext value={icons}>
      <InboxList visible={visible} servers={servers} machines={machines} onRefresh={resolved} />
    </ProjectIconCacheContext>
  );
}

export interface InboxStressParams extends Record<string, unknown> {
  /** `off`: every row shows the two-letter fallback. */
  readonly icons?: string;
  /** `mixed`: one machine connected, one reconnecting, one offline. */
  readonly connections?: string;
}

/** Projects with an icon; the rest show the two-letter fallback. */
const WITH_ICONS: ReadonlySet<string> = new Set(["p0", "p1", "p2", "p3", "p4", "p5"]);

/** Logs presented frames, missed refreshes and the longest gap, once a second. */
function useFrameLog(withIcons: boolean) {
  useEffect(() => {
    const native = frameMeter();
    if (!native) return;
    native.start();
    const timer = setInterval(() => {
      void native
        .sample()
        .then((frames) =>
          console.warn(
            `[inbox-stress] frames icons=${withIcons ? "on" : "off"} presented=${Math.round(frames.frames / Math.max(frames.seconds, 0.001))} missed=${frames.missed} gap=${Math.round(frames.longestGapMs)}`,
          ),
        );
    }, 1000);
    return () => {
      clearInterval(timer);
      native.stop();
    };
  }, [withIcons]);
}

/**
 * The stress machines' "server side": every machine online, `projects.icon`
 * answering the generated icons, nothing stored. Badges go through the real
 * cache, scheduler and component, so scroll runs include the icons.
 */
function stressIconSource(withIcons: ReadonlySet<string>): IconSource {
  const none = () => () => undefined;
  return {
    online: () => true,
    namespace: () => "stress",
    subscribeServers: none,
    subscribeCleared: none,
    active: () => true,
    subscribeActive: none,
    load: () => Promise.resolve(new Map()),
    shared: () => Promise.resolve(null),
    read: (_machineId, projectId) =>
      Promise.resolve(withIcons.has(projectId) ? (STRESS_ICONS[projectId] ?? null) : null),
    save: () => Promise.resolve(),
    prune: () => Promise.resolve(),
  };
}
