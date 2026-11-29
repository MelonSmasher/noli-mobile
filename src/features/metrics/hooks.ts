import type { UsageProject, UsageProjectIcon } from "@melonsmasher/noli-contracts";
import { useContext, useEffect, useMemo, useState } from "react";

import { AppDataContext, type AppData, type ServerEntry } from "../../data";
import { utf8Length } from "../../storage/limits";
import { SNAPSHOT_BYTES } from "../../storage/snapshots";
import { gatewayRead, type GatewayRead, type GatewayReadResult } from "./gateway-read";
import type { MachineFocus } from "./periods";
import type { GatewayReader, UsagePage } from "./usage-page";

/**
 * Gateway reads through the data layer (`data.call`, never journaled). Without
 * a data layer (render tests, before the store opens) every read fails as the
 * offline machine it is.
 */
export function readerFor(data: AppData | null): GatewayReader {
  return <R extends GatewayRead>(
    machineId: string,
    request: R,
  ): Promise<GatewayReadResult<R["op"]>> =>
    data
      ? gatewayRead((id, call) => data.call(id, call), machineId, request)
      : Promise.reject(new Error("No data layer."));
}

export function useGatewayReader(): GatewayReader {
  const data = useContext(AppDataContext);
  return useMemo(() => readerFor(data), [data]);
}

/** Last-known Metrics pages, saved per server (data layer `snapshots`). */
export interface SnapshotStore {
  read(key: string): Promise<{ value: UsagePage; savedMs: number } | null>;
  write(machineId: string, key: string, page: UsagePage): void;
}

// Older snapshots stored projects inline or omitted them entirely. Metadata
// and its shared thumbnail dictionary never displace the raw usage page.
type SavedProject = Omit<UsageProject, "icon"> & {
  readonly icon?: UsageProjectIcon | null;
  readonly iconHash?: string | null;
};
type SavedUsagePage = Omit<UsagePage, "projects"> & {
  readonly projects?: readonly SavedProject[];
  readonly icons?: Readonly<Record<string, UsageProjectIcon>>;
};
const SAVED_ICON_BYTES = 64 * 1024;

function saveUsagePage(page: UsagePage): SavedUsagePage {
  const icons: Record<string, UsageProjectIcon> = Object.create(null);
  const saved: SavedUsagePage = {
    ...page,
    projects: page.projects.map(({ icon, ...project }) => ({
      ...project,
      iconHash: icon?.source_hash ?? null,
    })),
    icons,
  };
  const bytes = utf8Length(JSON.stringify(saved));
  if (bytes > SNAPSHOT_BYTES) {
    const { projects: _projects, ...plain } = page;
    return plain;
  }
  let remaining = Math.min(SAVED_ICON_BYTES, SNAPSHOT_BYTES - bytes);
  // The metadata follows the ledger's ranked row order. Keep the first icons
  // that fit; missing thumbnails restore as badges, never as missing names.
  for (const { icon } of page.projects) {
    if (!icon || icons[icon.source_hash]) continue;
    const bytes =
      utf8Length(JSON.stringify(icon)) + utf8Length(JSON.stringify(icon.source_hash)) + 2;
    if (bytes > remaining) continue;
    icons[icon.source_hash] = icon;
    remaining -= bytes;
  }
  return saved;
}

function restoreUsagePage(saved: SavedUsagePage): UsagePage {
  const { projects, icons, ...page } = saved;
  return {
    ...page,
    projects: (projects ?? []).map(({ iconHash, icon, ...project }) => ({
      ...project,
      icon: icon ?? (iconHash ? icons?.[iconHash] : null) ?? null,
    })),
  };
}

export function snapshotStore(
  data: AppData | null,
  servers: readonly ServerEntry[],
): SnapshotStore {
  return {
    /** The newest last-known page for `key` across every server. */
    async read(key: string): Promise<{ value: UsagePage; savedMs: number } | null> {
      if (!data) return null;
      const found = await Promise.all(
        servers.map((server) =>
          data.snapshots.get<SavedUsagePage>(server.machineId, key).catch(() => null),
        ),
      );
      const newest = found.reduce<{ value: SavedUsagePage; savedMs: number } | null>(
        (newest, item) => (item && (!newest || item.savedMs > newest.savedMs) ? item : newest),
        null,
      );
      return newest ? { ...newest, value: restoreUsagePage(newest.value) } : null;
    },
    write(machineId: string, key: string, page: UsagePage): void {
      // Rows alone may exceed the store bound; metadata never consumes their budget.
      void data?.snapshots.put(machineId, key, saveUsagePage(page)).catch(() => undefined);
    },
  };
}

/**
 * Which connected machine answers. Every machine's usage is replicated, so
 * one connected machine answers for the fleet; a picked, connected machine
 * answers for itself so its own plan limits show (desktop `homeId`/`focusMachine`).
 */
export function answeringMachine(
  servers: readonly ServerEntry[],
  focus: MachineFocus | null,
): { machineId: string | null; focusConnected: boolean } {
  const picked = focus
    ? servers.find((server) => server.online && server.serverId === focus.key)
    : undefined;
  const home = servers.find((server) => server.online);
  return { machineId: picked?.machineId ?? home?.machineId ?? null, focusConnected: !!picked };
}

/** The current time, ticking each minute (ages and resets). */
export function useMinuteClock(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
