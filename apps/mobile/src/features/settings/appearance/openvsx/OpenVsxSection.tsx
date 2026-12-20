import { formatBytes } from "@noli/shared/formatBytes";
import { Image } from "expo-image";
import { msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Platform, View, type TextInputInstance } from "react-native";

import { AppText as Text } from "../../../../components/ui/AppText";
import { Button } from "../../../../components/ui/Button";
import { Chip } from "../../../../components/ui/Chip";
import { ListChoiceRow } from "../../../../components/ui/ListChoiceRow";
import { Notice } from "../../../../components/ui/Notice";
import { SearchField } from "../../../../components/ui/SearchField";
import { SegmentedControl } from "../../../../components/ui/SegmentedControl";
import type { MobileThemeAppearance } from "../../../../lib/mobileTheme";
import { SettingsSection } from "../../components/SettingsSection";
import { useAppearancePreferences } from "../AppearancePreferencesProvider";
import type { ThemeListing } from "./core";
import { openVsxErrorMessage } from "./errors";
import { modeForPickedVariant } from "./selection";
import {
  installedVariantId,
  MAX_INSTALLED_THEMES,
  type InstalledTheme,
  type InstalledVariant,
} from "./store";
import { installedPalette } from "./theme-colors";
import {
  THEME_SORTS,
  THEME_SUGGESTIONS,
  useListingIcon,
  useThemeInstaller,
  useThemeSearch,
  type InstallFailure,
  type InstallProgress,
  type ThemeInstaller,
} from "./useOpenVsx";

const STORAGE_FULL = {
  "too-many": msg`Theme storage is full (${{ count: MAX_INSTALLED_THEMES }} themes). Remove a theme to install another.`,
  "too-large": msg`Theme storage is full (256 KB). Remove a theme to install another.`,
} as const;

/** A variant's canvas, side bar and accent, as the desktop's theme swatch draws them. */
function Swatch(props: { readonly variant: InstalledVariant }) {
  const { colors } = installedPalette(props.variant);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="size-6 overflow-hidden rounded-[2px] border border-border"
      style={{ backgroundColor: colors.canvas }}
    >
      <View
        className="absolute inset-y-0 left-0 w-[35%]"
        style={{ backgroundColor: colors.sidebar }}
      />
      <View
        className="absolute bottom-[22%] right-[22%] size-[30%]"
        style={{ backgroundColor: colors.accent }}
      />
    </View>
  );
}

function InstalledThemeRows(props: {
  readonly theme: InstalledTheme;
  readonly installed: ReadonlyMap<string, InstalledVariant>;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { isReady, themeIds, themeAppearance, themeMode, setThemeIdForAppearance, setThemeMode } =
    useAppearancePreferences();
  const variants = props.theme.variants.flatMap((variant) => {
    const installed = props.installed.get(installedVariantId(props.theme.id, variant.label));
    return installed ? [installed] : [];
  });
  // The colour scheme a pick switched to, so the change is said here, beside the pick, and not
  // only in the mode cards far above.
  const [switched, setSwitched] = useState<{
    readonly to: MobileThemeAppearance;
    readonly variantId: string;
    /** The mode has reached `to`; it is set a moment after the pick. */
    readonly reached: boolean;
  } | null>(null);
  // Each pick that switches the mode, so only its own failed save forgets its note.
  const pickCount = useRef(0);
  const select = (variant: InstalledVariant) => {
    const mode = modeForPickedVariant(themeMode, themeAppearance, variant.appearance);
    if (mode !== null) {
      const pick = ++pickCount.current;
      // A save that fails rolls the mode back: the switch did not happen, so nothing says it did.
      void setThemeMode(mode).then((saved) => {
        if (!saved && pick === pickCount.current) setSwitched(null);
      });
      setSwitched({ to: variant.appearance, variantId: variant.id, reached: false });
    } else {
      // A pick that switches nothing ends the note, so picking the first variant again later
      // does not bring it back.
      setSwitched(null);
    }
    setThemeIdForAppearance(variant.appearance, variant.id);
  };
  // Once the mode has reached the scheme, leaving it forgets the switch, so choosing that scheme
  // by hand later does not bring the note back.
  if (switched !== null && !switched.reached && themeMode === switched.to) {
    setSwitched({ ...switched, reached: true });
  } else if (switched?.reached && themeMode !== switched.to) {
    setSwitched(null);
  }
  // Only while this variant is still the one shown: a later pick elsewhere leaves no stale note.
  const switchedTo =
    switched !== null && themeMode === switched.to && themeIds[switched.to] === switched.variantId
      ? switched.to
      : null;
  const switchNote =
    switchedTo === null
      ? null
      : switchedTo === "light"
        ? gt`Color scheme set to Light to show this theme.`
        : gt`Color scheme set to Dark to show this theme.`;
  const appearanceLabel = (appearance: MobileThemeAppearance) =>
    appearance === "light"
      ? gt({ context: "light appearance" })`Light`
      : gt({ context: "dark appearance" })`Dark`;
  const section = (
    <SettingsSection
      title={props.theme.name}
      trailing={
        <Button
          label={gt`Remove`}
          accessibilityLabel={gt`Remove ${{ theme: props.theme.name }}`}
          tone="text"
          size="compact"
          onPress={props.onRemove}
        />
      }
      footer={`${props.theme.publisher} · ${props.theme.version} · ${props.theme.license}`}
    >
      {variants.map((variant, index) => (
        <ListChoiceRow
          key={variant.id}
          label={variant.label}
          leading={<Swatch variant={variant} />}
          description={appearanceLabel(variant.appearance)}
          selected={themeIds[variant.appearance] === variant.id}
          separated={index > 0}
          disabled={!isReady}
          onPress={() => select(variant)}
        />
      ))}
    </SettingsSection>
  );
  return switchNote === null ? (
    section
  ) : (
    <>
      {section}
      <Notice message={switchNote} icon={switchedTo === "light" ? "sun.max" : "moon"} />
    </>
  );
}

function ListingIcon(props: { readonly listing: ThemeListing }) {
  const icon = useListingIcon(props.listing.icon);
  if (!icon) {
    return (
      <View className="size-8 items-center justify-center rounded-[2px] bg-subtle-strong">
        <Text className="font-chrome-bold text-chrome text-foreground-muted">
          {[...props.listing.name][0]?.toUpperCase() ?? ""}
        </Text>
      </View>
    );
  }
  return (
    <Image
      source={{ uri: icon }}
      cachePolicy="memory"
      accessibilityIgnoresInvertColors
      style={{ width: 32, height: 32, borderRadius: 2 }}
    />
  );
}

function installFailureMessage(failure: InstallFailure, m: ReturnType<typeof useMessages>) {
  return failure.kind === "storage"
    ? m(STORAGE_FULL[failure.problem])
    : openVsxErrorMessage(failure.cause, () => m(msg("That theme could not be installed.")));
}

function ListingRow(props: {
  readonly listing: ThemeListing;
  readonly installedVersion: string | null;
  readonly installer: ThemeInstaller;
  readonly separated: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { listing, installer } = props;
  const progress: InstallProgress | null =
    installer.installing?.id === listing.id ? installer.installing : null;
  const failure = installer.failure?.id === listing.id ? installer.failure : null;
  const current = props.installedVersion === listing.version;
  const styles = listing.variants.length;
  return (
    <View
      className={
        props.separated
          ? "gap-2 border-t border-border-subtle bg-grouped-card px-4 py-3"
          : "gap-2 bg-grouped-card px-4 py-3"
      }
    >
      <View className="flex-row items-center gap-3">
        <ListingIcon listing={listing} />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text textRole="body" className="text-foreground" numberOfLines={1}>
            {listing.name}
          </Text>
          <Text className="font-chrome text-chrome-sm text-foreground-muted" numberOfLines={1}>
            {`${listing.publisher} · ${listing.license} · `}
            {styles === 1 ? gt`1 style` : gt`${{ count: styles }} styles`}
          </Text>
        </View>
        <Button
          label={
            current
              ? gt`Installed`
              : props.installedVersion
                ? gt({ context: "update an installed theme" })`Update`
                : gt`Install`
          }
          accessibilityLabel={
            current
              ? gt`${{ theme: listing.name }} is installed`
              : props.installedVersion
                ? gt`Update ${{ theme: listing.name }}`
                : gt`Install ${{ theme: listing.name }}`
          }
          size="compact"
          tone={current ? "secondary" : "primary"}
          loading={progress !== null}
          disabled={current || (installer.installing !== null && progress === null)}
          onPress={() => installer.install(listing)}
        />
      </View>
      {listing.description ? (
        <Text textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
          {listing.description}
        </Text>
      ) : null}
      {progress ? (
        <Text
          accessibilityLiveRegion="polite"
          className="font-chrome text-chrome-sm text-foreground-muted"
        >
          {progress.total
            ? gt`Downloading ${{ received: formatBytes(progress.received) }} of ${{ total: formatBytes(progress.total) }}`
            : gt`Downloading ${{ received: formatBytes(progress.received) }}`}
        </Text>
      ) : null}
      {failure ? (
        <Text
          accessibilityLiveRegion="polite"
          textRole="footnote"
          className="text-danger-foreground"
        >
          {installFailureMessage(failure, m)}
        </Text>
      ) : null}
    </View>
  );
}

function OpenVsxSearch(props: {
  readonly installer: ThemeInstaller;
  readonly installedVersions: ReadonlyMap<string, string>;
}) {
  const gt = useGT();
  const m = useMessages();
  const search = useThemeSearch();
  const inputRef = useRef<TextInputInstance>(null);
  const { results } = search;
  const status = search.searching
    ? gt`Searching Open VSX…`
    : results
      ? results.length === 1
        ? gt`1 theme found`
        : gt`${{ count: results.length }} themes found`
      : gt`Openly licensed VS Code color themes, checked and installed on this device.`;
  const searchError =
    search.error !== null
      ? openVsxErrorMessage(search.error, () => m(msg("Open VSX search failed.")))
      : null;
  // What a search ended in, not "Searching…" on every keystroke.
  const searchOutcome = search.searching
    ? null
    : (searchError ?? (results !== null ? status : null));
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- announces the search outcome to VoiceOver through AccessibilityInfo
  useEffect(() => {
    // The live region reaches TalkBack; VoiceOver needs an explicit announcement.
    if (Platform.OS === "ios" && searchOutcome !== null) {
      AccessibilityInfo.announceForAccessibility(searchOutcome);
    }
  }, [searchOutcome]);
  return (
    <View className="gap-3">
      <Text className="px-2 font-chrome-medium text-chrome text-foreground-muted">
        {gt`Open VSX`}
      </Text>
      <View className="flex-row">
        <SearchField
          inputRef={inputRef}
          autoFocus={false}
          accessibilityLabel={gt`Search Open VSX themes`}
          clearAccessibilityLabel={gt`Clear search`}
          placeholder={gt`Search VS Code themes`}
          value={search.query}
          onChangeText={search.setQuery}
          onClear={() => search.setQuery("")}
        />
      </View>
      <View className="flex-row flex-wrap gap-2">
        {THEME_SUGGESTIONS.map((suggestion) => (
          <Chip
            key={suggestion}
            label={suggestion}
            size="small"
            selected={search.query.trim() === suggestion}
            accessibilityLabel={gt`Search for ${{ theme: suggestion }}`}
            onPress={() => search.setQuery(suggestion)}
          />
        ))}
      </View>
      <SegmentedControl
        options={THEME_SORTS.map((option) => ({ value: option.value, label: m(option.label) }))}
        selected={search.sort}
        onSelect={search.setSort}
        size="compact"
      />
      <Text
        accessibilityLiveRegion="polite"
        // Status and counts are chrome; the introduction before a search is prose.
        className={
          search.searching || results
            ? "px-2 font-chrome text-chrome-sm text-foreground-muted"
            : "px-2 text-sm text-foreground-muted"
        }
      >
        {status}
      </Text>
      {search.error !== null ? (
        <Text textRole="footnote" className="px-2 text-danger-foreground">
          {searchError}
        </Text>
      ) : null}
      {results && results.length === 0 ? (
        <Text textRole="footnote" className="px-2 text-foreground-muted">
          {gt`No openly licensed color themes match “${{ query: search.query.trim() }}”.`}
        </Text>
      ) : null}
      {results && results.length > 0 ? (
        <SettingsSection>
          {results.map((listing, index) => (
            <ListingRow
              key={listing.id}
              listing={listing}
              installedVersion={props.installedVersions.get(listing.id.toLowerCase()) ?? null}
              installer={props.installer}
              separated={index > 0}
            />
          ))}
        </SettingsSection>
      ) : null}
      <View className="gap-1 px-2">
        <Text className="font-chrome-bold text-chrome-xs uppercase text-foreground-muted">
          {gt`Outside Noli Mesh`}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`Searching and installing connect this device directly to open-vsx.org and its download host, openvsx.eclipsecontent.org, outside Noli Mesh, and only when you search or install. Requests carry no cookies or credentials, and nothing about your threads or machines is sent.`}
        </Text>
      </View>
    </View>
  );
}

/**
 * Settings › Appearance: the themes installed from Open VSX, each style choosable for its
 * appearance, and the Open VSX search that installs more (PORT-PLAN.md §9.2).
 */
export function OpenVsxThemesSection() {
  const gt = useGT();
  const { installedThemes } = useAppearancePreferences();
  const installer = useThemeInstaller();
  const installedVersions = new Map(
    installedThemes.themes.map((theme) => [theme.id.toLowerCase(), theme.version]),
  );
  return (
    <View className="gap-6">
      {installedThemes.themes.length > 0 ? (
        <View className="gap-3">
          <Text className="px-2 font-chrome-medium text-chrome text-foreground-muted">
            {gt`Installed themes`}
          </Text>
          {installedThemes.themes.map((theme) => (
            <InstalledThemeRows
              key={theme.id}
              theme={theme}
              installed={installedThemes.variants}
              onRemove={() => installer.remove(theme.id)}
            />
          ))}
        </View>
      ) : null}
      <OpenVsxSearch installer={installer} installedVersions={installedVersions} />
    </View>
  );
}
