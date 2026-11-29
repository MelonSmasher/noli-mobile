import { compactNumber } from "@melonsmasher/noli-presentation/metrics";
import {
  EVERGRUV_ID,
  paletteFor,
  type Appearance,
  type ThemeListing,
  type ThemeVariant,
} from "@melonsmasher/noli-presentation/themes";
import type { ReactNode } from "react";
import { Image, Platform, StyleSheet, View } from "react-native";

import { useAppearance, type AppearanceValue } from "../appearance/AppearanceProvider";
import type { Mode } from "../appearance/store";
import {
  THEME_SORTS,
  THEME_SUGGESTIONS,
  useListingIcon,
  useThemeInstaller,
  useThemeSearch,
} from "../appearance/useOpenVsx";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { ConnectionStatusPill } from "../ui/ConnectionStatusPill";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { useWindowLayout } from "../ui/layout";
import { ListRow, ListRowLayout } from "../ui/ListRow";
import { ListSection } from "../ui/ListSection";
import { RADII, SPACE } from "../ui/metrics";
import { Notice } from "../ui/Notice";
import { Pill } from "../ui/Pill";
import { Screen } from "../ui/Screen";
import { SearchField } from "../ui/SearchField";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Touchable } from "../ui/Touchable";
import {
  ThemeProvider,
  useDiffColors,
  useMarkdownColors,
  useSyntaxColors,
  useTerminalColors,
  useTheme,
  type ThemeRecord,
} from "../ui/theme";

const MODE_SEGMENTS: readonly { readonly value: Mode; readonly label: string }[] = [
  { value: "system", label: "System" },
  { value: "day-night", label: "Day/Night" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** A variant's canvas, side panel and accent (desktop's theme swatch). */
function Swatch({
  variant,
  size = 22,
}: {
  readonly variant: ThemeVariant;
  readonly size?: number;
}) {
  const palette = paletteFor(variant);
  return (
    <View
      aria-hidden
      style={[
        styles.swatch,
        {
          width: size,
          height: size,
          backgroundColor: palette["--bg"],
          borderColor: palette["--border-strong"],
        },
      ]}
    >
      <View style={[styles.swatchPanel, { backgroundColor: palette["--panel"] }]} />
      <View style={[styles.swatchAccent, { backgroundColor: palette["--accent"] }]} />
    </View>
  );
}

interface SelectRowProps {
  readonly leading: ReactNode;
  readonly label: string;
  readonly description?: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
  /** A separate trailing control, outside the row's own button. */
  readonly trailing?: ReactNode;
  readonly testID: string;
}

/** A selectable row with a checkmark; its trailing control stays its own button. */
function SelectRow({
  leading,
  label,
  description,
  selected,
  onSelect,
  trailing,
  testID,
}: SelectRowProps) {
  const { colors } = useTheme();
  return (
    <View style={styles.selectRow}>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={[label, description].filter(Boolean).join(", ")}
        accessibilityState={{ selected }}
        onPress={onSelect}
        style={styles.selectMain}
        testID={testID}
      >
        <ListRowLayout
          leading={leading}
          label={label}
          description={description}
          accessory={
            selected ? <Icon name="check" color={colors.accentText} size={16} /> : undefined
          }
        />
      </Touchable>
      {trailing}
    </View>
  );
}

function ThemeRow({ theme }: { readonly theme: ThemeRecord }) {
  const { theme: active, selectTheme, uninstall } = useAppearance();
  const styleCount = `${theme.variants.length} ${theme.variants.length === 1 ? "style" : "styles"}`;
  return (
    <SelectRow
      leading={<Swatch variant={theme.variants[0]!} />}
      label={theme.name}
      description={`${theme.publisher} · ${styleCount}`}
      selected={active.id === theme.id}
      onSelect={() => selectTheme(theme.id)}
      trailing={
        // Evergruv ships with the app and cannot be removed.
        theme.id === EVERGRUV_ID ? undefined : (
          <IconButton
            icon="close"
            accessibilityLabel={`Remove ${theme.name}`}
            onPress={() => uninstall(theme.id)}
            testID={`appearance.remove.${theme.id}`}
          />
        )
      }
      testID={`appearance.theme.${theme.id}`}
    />
  );
}

function VariantRows({ appearance }: { readonly appearance: Appearance }) {
  const { theme, slots, selectVariant } = useAppearance();
  const variants = theme.variants.filter((v) => v.appearance === appearance);
  if (variants.length < 2) return null;
  return (
    <ListSection title={appearance === "light" ? "Light style" : "Dark style"}>
      {variants.map((variant) => (
        <SelectRow
          key={variant.label}
          leading={<Swatch variant={variant} />}
          label={variant.label}
          selected={slots[appearance] === variant}
          onSelect={() => selectVariant(variant)}
          testID={`appearance.variant.${variant.label}`}
        />
      ))}
    </ListSection>
  );
}

function modeFooter(
  mode: Mode,
  slots: AppearanceValue["slots"],
  daylightDescription: string,
): string {
  switch (mode) {
    case "system":
      return `Follows the phone: ${slots.light.label} · ${slots.dark.label}`;
    case "day-night":
      return `${daylightDescription}. Estimated from your time zone; no location is used.`;
    default:
      return `Always ${slots[mode].label}.`;
  }
}

/** One sample of the design system in a given appearance. */
function ThemePreview() {
  const { appearance, colors } = useTheme();
  return (
    <View style={[styles.preview, { backgroundColor: colors.screen }]}>
      <Card>
        <AppText variant="headline" weight="bold">
          {appearance === "dark" ? "Dark" : "Light"}
        </AppText>
        <AppText variant="footnote" tone="muted">
          Secondary text stays readable on every surface.
        </AppText>
        <View style={styles.pills}>
          <Pill label="Draft" />
          <Pill label="Working" tone="accent" />
          <Pill label="Approval" tone="warn" />
        </View>
        <ConnectionStatusPill status={{ kind: "connected" }} />
      </Card>
    </View>
  );
}

/** Code, markdown, diff and terminal as the active theme draws them. */
function TokenSamples() {
  const syntax = useSyntaxColors();
  const markdown = useMarkdownColors();
  const diff = useDiffColors();
  const terminal = useTerminalColors();
  return (
    <Card testID="appearance.samples">
      <View
        style={[styles.code, { backgroundColor: markdown.codeBackground }]}
        testID="appearance.sample.code"
      >
        <AppText variant="footnote" mono>
          <AppText variant="footnote" mono style={{ color: syntax.comment }}>
            {"// greet the machine\n"}
          </AppText>
          <AppText variant="footnote" mono style={{ color: syntax.keyword }}>
            {"export function "}
          </AppText>
          <AppText variant="footnote" mono style={{ color: syntax.title }}>
            greet
          </AppText>
          {"(name) {\n  return "}
          <AppText variant="footnote" mono style={{ color: syntax.string }}>
            {'"hi "'}
          </AppText>
          {" + name + "}
          <AppText variant="footnote" mono style={{ color: syntax.number }}>
            42
          </AppText>
          {";\n}"}
        </AppText>
      </View>
      <View style={styles.markdown} testID="appearance.sample.markdown">
        <AppText variant="footnote" style={{ color: markdown.text }}>
          {"Read the "}
          <AppText variant="footnote" style={{ color: markdown.link }}>
            design notes
          </AppText>
          {" or run "}
          <AppText
            variant="footnote"
            mono
            style={{ color: markdown.codeText, backgroundColor: markdown.codeBackground }}
          >
            noli status
          </AppText>
        </AppText>
        <View style={[styles.quote, { borderLeftColor: markdown.quoteRule }]}>
          <AppText variant="footnote" style={{ color: markdown.quoteText }}>
            Quoted text keeps its rule.
          </AppText>
        </View>
      </View>
      <View
        style={[styles.code, styles.diff, { backgroundColor: markdown.codeBackground }]}
        testID="appearance.sample.diff"
      >
        <View style={{ backgroundColor: diff.hunkBackground }}>
          <AppText variant="footnote" mono style={[styles.diffLine, { color: diff.hunkText }]}>
            @@ -1,2 +1,2 @@
          </AppText>
        </View>
        <View
          style={[
            styles.diffRow,
            { backgroundColor: diff.delBackground, borderLeftColor: diff.delRule },
          ]}
        >
          <AppText variant="footnote" mono style={[styles.diffLine, { color: diff.delText }]}>
            - theme: evergruv
          </AppText>
        </View>
        <View
          style={[
            styles.diffRow,
            { backgroundColor: diff.addBackground, borderLeftColor: diff.addRule },
          ]}
        >
          <AppText variant="footnote" mono style={[styles.diffLine, { color: diff.addText }]}>
            + theme: installed
          </AppText>
        </View>
      </View>
      <View
        style={[styles.terminal, { backgroundColor: terminal.background }]}
        testID="appearance.sample.terminal"
      >
        <AppText variant="footnote" mono style={{ color: terminal.foreground }}>
          ~/noli $ ls --color
        </AppText>
        <View style={styles.ansi}>
          {terminal.ansi.map((colour, index) => (
            <View key={index} aria-hidden style={[styles.ansiCell, { backgroundColor: colour }]} />
          ))}
        </View>
      </View>
    </Card>
  );
}

interface ListingCardProps {
  readonly listing: ThemeListing;
  /** The listing being installed, if any. */
  readonly installing: string | null;
  readonly onInstall: (listing: ThemeListing) => void;
}

function ListingCard({ listing, installing, onInstall }: ListingCardProps) {
  const appearance = useAppearance();
  const { colors } = useTheme();
  const installed = appearance.installed.find((t) => t.id === listing.id);
  const current = installed?.version === listing.version || listing.id === EVERGRUV_ID;
  const inUse = appearance.theme.id === listing.id;
  const icon = useListingIcon(listing.icon);
  const styleCount = `${listing.variants.length} ${listing.variants.length === 1 ? "style" : "styles"}`;
  return (
    <Card testID={`appearance.listing.${listing.id}`}>
      <View style={styles.listingHead}>
        {icon ? (
          <Image
            source={{ uri: icon }}
            style={styles.listingIcon}
            accessibilityIgnoresInvertColors
          />
        ) : (
          <View style={[styles.listingIcon, { backgroundColor: colors.groupedSection }]}>
            <AppText weight="bold" tone="muted">
              {listing.name.slice(0, 1).toUpperCase()}
            </AppText>
          </View>
        )}
        <View style={styles.listingTitle}>
          <AppText weight="semibold" numberOfLines={1}>
            {listing.name}
          </AppText>
          <AppText variant="footnote" tone="muted" numberOfLines={1}>
            {`${listing.publisher} · ${compactNumber(listing.downloads)} downloads`}
          </AppText>
        </View>
      </View>
      <AppText variant="footnote" tone="text2" numberOfLines={2} style={styles.listingDescription}>
        {listing.description || "A VS Code color theme."}
      </AppText>
      <View style={styles.listingFoot}>
        <AppText variant="footnote" tone="muted">
          {styleCount}
        </AppText>
        {current ? (
          <Button
            label={inUse ? "In use" : "Use"}
            tone="neutral"
            disabled={inUse}
            onPress={() => appearance.selectTheme(listing.id)}
            testID={`appearance.use.${listing.id}`}
          />
        ) : (
          <Button
            label={installing === listing.id ? "Installing…" : installed ? "Update" : "Install"}
            busy={installing === listing.id}
            disabled={installing !== null}
            onPress={() => onInstall(listing)}
            accessibilityLabel={`${installed ? "Update" : "Install"} ${listing.name}`}
            testID={`appearance.install.${listing.id}`}
          />
        )}
      </View>
    </Card>
  );
}

function OpenVsxSection() {
  const search = useThemeSearch();
  const { install } = useAppearance();
  const installer = useThemeInstaller(install);
  const { results, query } = search;
  return (
    <View style={styles.market} testID="appearance.openvsx">
      <AppText variant="footnote" tone="muted" weight="medium" style={styles.sectionTitle}>
        Find themes on Open VSX
      </AppText>
      <SearchField
        value={search.query}
        onChangeText={search.setQuery}
        placeholder="Search VS Code themes…"
        accessibilityLabel="Search Open VSX themes"
        busy={search.searching}
        testID="appearance.search"
      />
      <View style={styles.chips}>
        {THEME_SUGGESTIONS.map((suggestion) => (
          <Pill
            key={suggestion}
            label={suggestion}
            tone={query === suggestion ? "accent" : "neutral"}
            onPress={() => search.setQuery(suggestion)}
            testID={`appearance.suggestion.${suggestion}`}
          />
        ))}
      </View>
      <SegmentedControl
        segments={THEME_SORTS}
        value={search.sort}
        onChange={search.setSort}
        accessibilityLabel="Sort themes"
        testID="appearance.sort"
      />
      <View accessibilityLiveRegion="polite" accessibilityRole="text">
        <AppText variant="footnote" tone="muted" testID="appearance.searchStatus">
          {search.searching
            ? "Searching themes…"
            : results
              ? `${results.length} ${results.length === 1 ? "theme" : "themes"} found`
              : "Openly licensed color themes, checked and installed on this phone."}
        </AppText>
      </View>
      {search.error ? (
        <Notice tone="bad" title={search.error} testID="appearance.searchError" />
      ) : null}
      {installer.error ? (
        <Notice tone="bad" title={installer.error} testID="appearance.installError" />
      ) : null}
      {results && results.length === 0 ? (
        <AppText variant="footnote" tone="muted" style={styles.none}>
          {`No open-source color themes match “${query.trim()}”.`}
        </AppText>
      ) : null}
      {results?.map((listing) => (
        <ListingCard
          key={listing.id}
          listing={listing}
          installing={installer.installing}
          onInstall={installer.install}
        />
      ))}
    </View>
  );
}

export function AppearanceScreen() {
  const appearance = useAppearance();
  const { theme, themes, choice, slots, daylightDescription } = appearance;
  const { fontScale } = useWindowLayout();
  return (
    <Screen testID="appearance.screen">
      {appearance.storageNotice ? (
        <Notice tone="warn" title={appearance.storageNotice} testID="appearance.storageNotice" />
      ) : null}
      <ListSection
        title="Theme"
        footer="Saved on this phone. Evergruv ships with Noli; other VS Code themes install from Open VSX below."
      >
        {themes.map((t) => (
          <ThemeRow key={t.id} theme={t} />
        ))}
      </ListSection>
      <View style={styles.modeSection}>
        <AppText variant="footnote" tone="muted" weight="medium" style={styles.sectionTitle}>
          Style
        </AppText>
        <SegmentedControl
          segments={MODE_SEGMENTS}
          value={choice.mode}
          onChange={appearance.setMode}
          accessibilityLabel="Style"
          testID="appearance.mode"
        />
        <AppText
          variant="footnote"
          tone="muted"
          style={styles.sectionTitle}
          testID="appearance.modeDetail"
        >
          {modeFooter(choice.mode, slots, daylightDescription)}
        </AppText>
      </View>
      <VariantRows appearance="dark" />
      <VariantRows appearance="light" />
      <ListSection
        title="Text size"
        footer={
          Platform.OS === "ios"
            ? "Follows Settings → Display & Brightness → Text Size and Accessibility larger text."
            : "Follows Settings → Display → Font size."
        }
      >
        <ListRow
          label="Text size"
          detail={`System · ${Math.round(fontScale * 100)} %`}
          detailTestID="appearance.textSize"
        />
      </ListSection>
      <ListSection title="Preview">
        <ThemeProvider theme={theme} slots={choice} appearance="light">
          <ThemePreview />
        </ThemeProvider>
        <ThemeProvider theme={theme} slots={choice} appearance="dark">
          <ThemePreview />
        </ThemeProvider>
      </ListSection>
      <TokenSamples />
      <OpenVsxSection />
    </Screen>
  );
}

const styles = StyleSheet.create({
  swatch: { overflow: "hidden", borderWidth: 1, borderRadius: 6 },
  swatchPanel: { position: "absolute", top: 0, bottom: 0, left: 0, width: "35%" },
  swatchAccent: {
    position: "absolute",
    right: "22%",
    bottom: "22%",
    width: "30%",
    height: "30%",
    borderRadius: RADII.pill,
  },
  selectRow: { flexDirection: "row", alignItems: "center" },
  selectMain: { flex: 1 },
  modeSection: { gap: SPACE.xs },
  sectionTitle: { paddingHorizontal: Platform.OS === "android" ? SPACE.md : SPACE.xs },
  preview: { padding: SPACE.md },
  pills: { flexDirection: "row", gap: SPACE.xs, marginVertical: SPACE.sm },
  code: { borderRadius: 8, padding: SPACE.sm },
  markdown: { gap: SPACE.xs, marginVertical: SPACE.sm },
  quote: { borderLeftWidth: 3, paddingLeft: SPACE.sm },
  diff: { paddingHorizontal: 0, marginBottom: SPACE.sm },
  diffRow: { borderLeftWidth: 2 },
  diffLine: { paddingHorizontal: SPACE.sm },
  terminal: { borderRadius: 8, padding: SPACE.sm, gap: SPACE.xs },
  ansi: { flexDirection: "row", flexWrap: "wrap", gap: 2 },
  ansiCell: { width: 16, height: 12, borderRadius: 2 },
  market: { gap: SPACE.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs },
  none: { textAlign: "center", paddingVertical: SPACE.lg },
  listingHead: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  listingIcon: {
    width: 32,
    height: 32,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
  },
  listingTitle: { flex: 1, minWidth: 0 },
  listingDescription: { marginTop: SPACE.xs },
  listingFoot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: SPACE.sm,
  },
});
