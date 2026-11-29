import type { Project, ProjectIconAsset } from "@melonsmasher/noli-contracts";
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { AppState, Image, PixelRatio, StyleSheet, View } from "react-native";

import { NoliIcon } from "../../brand";
import { AppDataContext, type AppData } from "../../data";
import { useRouteVisible, useStoreWhileVisible } from "../../navigation/useRouteVisible";
import { AppText } from "../../ui/AppText";
import { mix, requireColor, toHex, withContrast, type Rgba } from "../../ui/theme/color";
import { useTheme } from "../../ui/theme";
import { repositoryKey as badgeRepository } from "../inbox/model/inbox";
import { badgeHue, badgeInitials } from "../inbox/model/status";
import { ICON_PENDING, ProjectIconCache, systemIconClock, type IconSource } from "./icon-cache";
import { projectIconVariant, type IconCheckout } from "./model/icons";

export type ProjectIconSize = "inline" | "small" | "option";

/** Rendered side in points; the variant is picked for this times the pixel ratio. */
export const PROJECT_ICON_POINTS: Record<ProjectIconSize, number> = {
  /** Beside a caption line (the thread header's subtitle). */
  inline: 14,
  small: 20,
  option: 28,
};

/** The app's icons come from AppData: its store and `projects.icon` on each machine. */
export function appDataIconSource(data: AppData): IconSource {
  const online = (machineId: string) =>
    data.servers.peek().find((server) => server.machineId === machineId)?.online ?? false;
  return {
    online,
    namespace: (machineId) => data.projectIcons.namespace(machineId),
    subscribeServers: (listener) => data.servers.subscribe(listener),
    subscribeCleared: (listener) => data.cacheCleared.subscribe(listener),
    active: () => AppState.currentState !== "background",
    subscribeActive: (listener) => {
      const subscription = AppState.addEventListener("change", listener);
      return () => subscription.remove();
    },
    load: (machineId, projectIds) => data.projectIcons.load(machineId, projectIds),
    shared: (machineId, repositoryKey, accept) =>
      data.projectIcons.shared(machineId, repositoryKey, accept),
    read: async (machineId, projectId) => {
      const answer = await data.call(machineId, {
        command: { command: "projects.icon", project_id: projectId },
      });
      if (answer.command !== "projects.icon") throw new Error("Unexpected projects.icon answer.");
      return answer.result;
    },
    save: (machineId, projectId, write) => data.projectIcons.put(machineId, projectId, write),
    prune: (machineId, projectIds) => data.projectIcons.prune(machineId, projectIds),
  };
}

const caches = new WeakMap<AppData, ProjectIconCache>();

function cacheFor(data: AppData): ProjectIconCache {
  let cache = caches.get(data);
  if (!cache) {
    cache = new ProjectIconCache(appDataIconSource(data), systemIconClock);
    caches.set(data, cache);
  }
  return cache;
}

/**
 * A cache other than the app's (the development stress list, tests). Absent,
 * badges use the app data's.
 */
export const ProjectIconCacheContext = createContext<ProjectIconCache | null>(null);

/** The icon cache badges read: the provided one, else the app data's, else none. */
export function useProjectIconCache(): ProjectIconCache | null {
  const provided = useContext(ProjectIconCacheContext);
  const data = useContext(AppDataContext);
  return provided ?? (data ? cacheFor(data) : null);
}

/**
 * Drops the stored icons of projects a machine no longer has, whenever its
 * live inbox (the machine's full project list) changes membership.
 */
export function usePruneProjectIcons(
  machines: readonly {
    readonly machineId: string;
    readonly source: string;
    readonly projects: readonly Project[];
  }[],
): void {
  const cache = useProjectIconCache();
  const live = machines
    .filter((machine) => machine.source === "live")
    .map((machine) => [machine.machineId, machine.projects.map((project) => project.id).sort()]);
  const signature = JSON.stringify(live);
  useEffect(() => {
    if (!cache) return;
    for (const [machineId, projectIds] of JSON.parse(signature) as [string, string[]][]) {
      cache.prune(machineId, projectIds);
    }
  }, [cache, signature]);
}

const noop = () => undefined;
const subscribeNothing = () => noop;

export interface ProjectIconProps {
  /** The machine the project is on; its icon comes from there. */
  readonly machineId: string | null;
  /** Null for a project-less thread or a project this phone has no record of. */
  readonly project: Project | null;
  /** The thread's project id when `project` is unknown; null for project-less. */
  readonly fallbackId?: string | null;
  readonly size?: ProjectIconSize;
  readonly testID?: string;
}

/**
 * A project's badge (desktop `ProjectBadge`): its icon from its machine, at
 * the variant for the rendered size and pixel ratio; else the two-letter
 * badge in the project's stable colour; a ghost for a project-less thread.
 * Memoized, and it only reads the cache, so recycled list rows stay cheap.
 */
export const ProjectIcon = memo(function ProjectIcon({
  machineId,
  project,
  fallbackId = null,
  size = "small",
  testID,
}: ProjectIconProps) {
  const cache = useProjectIconCache();
  const id = project?.id;
  const path = project?.path;
  const repositoryKey = project?.repository?.key ?? null;
  const cloning = project?.clone != null;
  // Keyed on the icon identity only, not on every revision of the project.
  const checkout = useMemo<IconCheckout | null>(
    () =>
      machineId && id !== undefined && path !== undefined
        ? { machineId, projectId: id, path, repositoryKey, cloning }
        : null,
    [machineId, id, path, repositoryKey, cloning],
  );
  const subscribe = useCallback(
    (listener: () => void) => (cache && checkout ? cache.subscribe(checkout, listener) : noop),
    [cache, checkout],
  );
  const getSnapshot = useCallback(
    () => (cache && checkout ? cache.view(checkout) : null),
    [cache, checkout],
  );
  // A covered route keeps its rows mounted: they drop their subscriptions
  // (no refreshes for them) and hold the icon they last showed.
  const visible = useRouteVisible();
  const view = useStoreWhileVisible(
    cache && checkout ? subscribe : subscribeNothing,
    getSnapshot,
    visible,
  );
  // While the store is still being read (an icon evicted from memory coming
  // back), keep the image this badge last showed for this checkout rather
  // than passing through the fallback; switch once the read says otherwise.
  const identity = checkout ? JSON.stringify(checkout) : null;
  const [held, setHeld] = useState<{
    readonly identity: string | null;
    readonly asset: ProjectIconAsset | null;
  }>({ identity: null, asset: null });
  const asset = view === ICON_PENDING ? (held.identity === identity ? held.asset : null) : view;
  // Remembered as React suggests for values derived from props: during render, only on change.
  if (view !== ICON_PENDING && (held.identity !== identity || held.asset !== asset)) {
    setHeld({ identity, asset });
  }
  const points = PROJECT_ICON_POINTS[size];
  const uri = useMemo(
    () => (asset ? projectIconVariant(asset, points, PixelRatio.get()) : null),
    [asset, points],
  );
  const [failed, setFailed] = useState<string | null>(null);
  if (uri && failed !== uri) {
    return (
      <Image
        source={{ uri }}
        resizeMode="contain"
        onError={() => setFailed(uri)}
        accessible={false}
        accessibilityIgnoresInvertColors
        style={[
          styles.image,
          size === "inline" && styles.inlineBadge,
          { width: points, height: points },
        ]}
        testID={testID ? `${testID}.image` : undefined}
      />
    );
  }
  return (
    <ProjectBadge
      name={project?.name ?? fallbackId}
      identity={project ? (badgeRepository(project) ?? project.id) : fallbackId}
      size={size}
      testID={testID}
    />
  );
});

/** hsl(hue, 60%, 50%) as RGB. */
function hueColor(hue: number): Rgba {
  const f = (n: number) => {
    const k = (n + hue / 30) % 12;
    return 255 * (0.5 - 0.3 * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return { r: f(0), g: f(8), b: f(4), a: 1 };
}

/**
 * The fallback (desktop `ProjectBadge` without an image): the project's two
 * letters in a stable per-repository colour, tinted onto the theme's card so
 * the text keeps contrast; a ghost for a project-less thread.
 */
export function ProjectBadge({
  name,
  identity,
  size,
  testID,
}: {
  readonly name: string | null;
  readonly identity: string | null;
  readonly size: ProjectIconSize;
  readonly testID: string | undefined;
}) {
  const { colors } = useTheme();
  const projectless = identity === null;
  const paint = useMemo(() => {
    if (projectless) return { background: colors.groupedSection, text: colors.muted };
    const card = requireColor(colors.card, "card");
    const hue = hueColor(badgeHue(identity ?? ""));
    const background = mix(card, hue, colors.appearance === "dark" ? 0.32 : 0.18);
    const text = withContrast(hue, [background], requireColor(colors.text, "text"));
    return { background: toHex(background), text: toHex(text) };
  }, [colors, identity, projectless]);
  const side = PROJECT_ICON_POINTS[size];
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.badge,
        size === "inline" && styles.inlineBadge,
        { width: side, height: side, backgroundColor: paint.background },
      ]}
      testID={testID}
    >
      {projectless ? (
        <NoliIcon name="ghost" size={GLYPH[size]} color={paint.text} />
      ) : (
        <AppText
          variant={size === "option" ? "label" : "micro"}
          weight="bold"
          style={[size === "inline" && styles.inlineText, { color: paint.text }]}
          allowFontScaling={false}
          aria-hidden
        >
          {badgeInitials(name ?? "?")}
        </AppText>
      )}
    </View>
  );
}

const GLYPH: Record<ProjectIconSize, number> = { inline: 10, small: 12, option: 16 };

const styles = StyleSheet.create({
  badge: { borderRadius: 6, alignItems: "center", justifyContent: "center" },
  inlineText: { fontSize: 7, lineHeight: 9 },
  image: { borderRadius: 6 },
  inlineBadge: { borderRadius: 4 },
});
