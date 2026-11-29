import {
  ICON_NAMES,
  PROVIDER_MARKS,
  type ProviderMarkName,
} from "@melonsmasher/noli-presentation/brand";
import { useNavigation, useRoute } from "@react-navigation/native";
import { createContext, type ReactNode, useContext, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { MONO_FONT_FAMILY } from "../../fonts";
import { SPACE } from "../../ui/metrics";
import { makeStyles, useTheme } from "../../ui/theme";
import { TYPE_SCALE, type TypeRoleName } from "../../ui/typography";
import { BrailleSpinner, OmpProgress, StreamingCursor } from "../Braille";
import { ScrollViewability, ViewableRow } from "../clock/visibility";
import { EffortBrain } from "../EffortBrain";
import { Glow, TimelineSweep } from "../Glow";
import { NoliIcon, ProviderMark } from "../NoliIcon";
import { NoliMark, NoliWordmark } from "../NoliLogo";
import { STATUS_KINDS, STATUS_TEXT, StatusGlyph } from "../StatusGlyph";
import { SubagentAvatar } from "../SubagentAvatar";
import { TaskGlyph } from "../TaskGlyph";
import { ThreadStatusGlyph, type ThreadStatusProps } from "../ThreadStatusGlyph";
import { ClockMeter } from "./ClockMeter";

const PROVIDERS = Object.keys(PROVIDER_MARKS) as ProviderMarkName[];
const EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const THREAD_STATES: readonly (readonly [string, Omit<ThreadStatusProps, "testID">])[] = [
  ["running", { activity: "running", unread: false, attention: false, settled: false }],
  ["starting", { activity: "starting", unread: false, attention: false, settled: false }],
  ["settling", { activity: "settling", unread: true, attention: false, settled: false }],
  ["settling, attention", { activity: "settling", unread: true, attention: true, settled: false }],
  ["waiting", { activity: "waiting", unread: false, attention: false, settled: false }],
  ["needs input", { activity: "needs_input", unread: true, attention: false, settled: false }],
  ["done, unread", { activity: "idle", unread: true, attention: false, settled: false }],
  ["failed, unread", { activity: "failed", unread: true, attention: false, settled: false }],
  ["settled", { activity: "idle", unread: true, attention: false, settled: true }],
  ["read", { activity: "idle", unread: false, attention: false, settled: false }],
  [
    "3 agents",
    { activity: "running", unread: false, attention: false, settled: false, activeAgentCount: 3 },
  ],
  [
    "offline",
    {
      activity: "running",
      unread: false,
      attention: false,
      settled: false,
      offline: "workstation",
    },
  ],
];
const AVATAR_NAMES = ["explore", "Reviewer", "task", "designer", ""] as const;
/**
 * Icons per gallery section: seven rows of five on a phone, so a linked section
 * fits one screen and its screenshot is never cut off by the screen's edge.
 */
const ICON_PAGE = 35;
const ICON_PAGES = Array.from({ length: Math.ceil(ICON_NAMES.length / ICON_PAGE) }, (_, page) =>
  ICON_NAMES.slice(page * ICON_PAGE, (page + 1) * ICON_PAGE),
);

/** The gallery's scroll viewability; sections pause their motifs while off screen. */
const GalleryViewability = createContext<ScrollViewability | null>(null);
/** The one section a `?section=<title>` link shows; null shows them all. */
const OnlySection = createContext<string | null>(null);

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  const styles = useStyles();
  const viewability = useContext(GalleryViewability)!;
  const only = useContext(OnlySection);
  if (only !== null && only !== title) return null;
  return (
    <View
      style={styles.section}
      onLayout={(event) => viewability.onSectionLayout(title, event)}
      testID={`brand.section.${title}`}
    >
      <Text style={styles.heading} accessibilityRole="header">
        {title}
      </Text>
      <ViewableRow store={viewability.store} rowKey={title}>
        {children}
      </ViewableRow>
    </View>
  );
}

function Labelled({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.cell}>
      <View style={styles.cellArt}>{children}</View>
      <Text style={styles.caption} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/**
 * Development builds only (Settings → About → Brand): every brand motif in
 * every state and size, for screenshot tests and design review. A
 * `settings/BrandGallery?section=<title>` link shows that one section at the
 * top, unscrolled, which is what e2e/brand-gallery.yaml compares with its
 * baselines.
 */
export function BrandGalleryScreen() {
  const styles = useStyles();
  const { colors } = useTheme();
  const navigation = useNavigation();
  const only = (useRoute().params as { section?: string } | undefined)?.section ?? null;
  const [viewability] = useState(() => new ScrollViewability());
  return (
    <GalleryViewability.Provider value={viewability}>
      <OnlySection.Provider value={only}>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          onLayout={viewability.onLayout}
          onScroll={viewability.onScroll}
          // Section visibility only needs coarse updates.
          scrollEventThrottle={100}
          testID="brand.gallery"
        >
          {only === null ? (
            <>
              <ClockMeter />
              <Pressable
                accessibilityRole="button"
                onPress={() => navigation.navigate("Settings", { screen: "BrandStress" })}
                style={styles.link}
                testID="brand.stress"
              >
                <Text style={styles.linkText}>Stress list (100 rows)</Text>
              </Pressable>
            </>
          ) : null}

          <Section title="Mark and wordmark">
            <View style={styles.row}>
              {[16, 24, 48].map((height) => (
                <Labelled key={`mark-${height}`} label={`idle ${height}`}>
                  <NoliMark working={false} height={height} />
                </Labelled>
              ))}
              <Labelled label="working 48">
                <NoliMark working height={48} testID="brand.mark.working" />
              </Labelled>
            </View>
            <View style={styles.row}>
              <Labelled label="wordmark idle">
                <NoliWordmark working={false} height={32} />
              </Labelled>
              <Labelled label="working">
                <NoliWordmark working height={32} testID="brand.wordmark.working" />
              </Labelled>
            </View>
            <View style={[styles.row, { backgroundColor: colors.logoAccent }]}>
              <Labelled label="accent < 2:1 → body">
                <NoliWordmark working={false} height={32} background={colors.logoAccent} />
              </Labelled>
            </View>
          </Section>

          <Section title="Progress">
            <View style={styles.row}>
              <Labelled label="π idle">
                <OmpProgress active={false} />
              </Labelled>
              <Labelled label="OmpProgress 100ms">
                <OmpProgress active testID="brand.omp" />
              </Labelled>
              <Labelled label="spinner 80ms">
                <BrailleSpinner testID="brand.spinner" />
              </Labelled>
              <Labelled label="spinner sm">
                <BrailleSpinner size="sm" />
              </Labelled>
              <Labelled label="spinner text">
                <BrailleSpinner color={colors.text} />
              </Labelled>
              <Labelled label="cursor">
                <StreamingCursor testID="brand.cursor" />
              </Labelled>
              <Labelled label="cursor ended">
                <StreamingCursor ended />
              </Labelled>
            </View>
          </Section>

          <Section title="TaskGlyph">
            <View style={styles.row}>
              {(["pending", "in_progress", "completed", "blocked", "abandoned"] as const).map(
                (status) => (
                  <Labelled key={status} label={status}>
                    <TaskGlyph status={status} label={status} testID={`brand.task.${status}`} />
                  </Labelled>
                ),
              )}
            </View>
          </Section>

          <Section title="Thinking effort">
            <View style={styles.row}>
              {EFFORT_LEVELS.map((level) => (
                <Labelled key={level} label={level}>
                  <EffortBrain level={level} compact testID={`brand.effort.${level}`} />
                </Labelled>
              ))}
            </View>
            <View style={styles.row}>
              {(["high", "xhigh", "max"] as const).map((level) => (
                <EffortBrain key={level} level={level} />
              ))}
            </View>
          </Section>

          <Section title="Thread status">
            <View style={styles.row}>
              {THREAD_STATES.map(([label, props]) => (
                <Labelled key={label} label={label}>
                  <ThreadStatusGlyph {...props} />
                </Labelled>
              ))}
            </View>
          </Section>

          <Section title="Attention glow">
            <View style={styles.row}>
              <Glow color={colors.warn} radius={8}>
                <View style={[styles.badge, { backgroundColor: colors.warnSoft }]}>
                  <NoliIcon name="ghost" size={14} color={colors.warnText} />
                  <Text style={[styles.badgeText, { color: colors.warnText }]}>Agents 2</Text>
                </View>
              </Glow>
              <Glow color={colors.warn} radius={10}>
                <View style={[styles.chip, { backgroundColor: colors.warnSoft }]}>
                  <StatusGlyph kind="waiting" label="Waiting on you" size={12} />
                  <Text style={[styles.badgeText, { color: colors.warnText }]}>Waiting on you</Text>
                </View>
              </Glow>
            </View>
          </Section>

          <Section title="Timeline sweep">
            <TimelineSweep radius={12} style={styles.liveRow} testID="brand.sweep">
              <View style={styles.liveContent}>
                <BrailleSpinner />
                <Text style={styles.body}>Running tests…</Text>
              </View>
            </TimelineSweep>
          </Section>

          <Section title="Status glyphs">
            <View style={styles.row}>
              {STATUS_KINDS.map((kind) => (
                <Labelled key={kind} label={STATUS_TEXT[kind]}>
                  <StatusGlyph kind={kind} />
                </Labelled>
              ))}
            </View>
          </Section>

          <Section title="Sub-agent avatars">
            <View style={styles.row}>
              {AVATAR_NAMES.map((name, i) => (
                <Labelled key={name} label={name}>
                  <SubagentAvatar name={name} id={`agent-${i}`} />
                </Labelled>
              ))}
              <Labelled label="advisor">
                <SubagentAvatar name="advisor" id="adv" kind="advisor" />
              </Labelled>
              <Labelled label="40">
                <SubagentAvatar name="Reviewer" id="r" size={40} />
              </Labelled>
              <Labelled label="20">
                <SubagentAvatar name="explore" id="e" size={20} />
              </Labelled>
            </View>
          </Section>

          {ICON_PAGES.map((names, page) => {
            const first = page * ICON_PAGE + 1;
            return (
              <Section
                key={first}
                title={`Icons ${first}-${first + names.length - 1} of ${ICON_NAMES.length}`}
              >
                <View style={styles.row}>
                  {names.map((name) => (
                    <Labelled key={name} label={name}>
                      <NoliIcon
                        name={name}
                        size={20}
                        color={colors.text}
                        testID={`brand.icon.${name}`}
                      />
                    </Labelled>
                  ))}
                </View>
              </Section>
            );
          })}

          <Section title="Provider marks">
            <View style={styles.row}>
              {PROVIDERS.map((name) => (
                <Labelled key={name} label={name}>
                  <View style={styles.marks}>
                    <ProviderMark name={name} size={16} color={colors.text} />
                    <ProviderMark name={name} size={28} color={colors.accent} />
                  </View>
                </Labelled>
              ))}
            </View>
          </Section>
        </ScrollView>
      </OnlySection.Provider>
    </GalleryViewability.Provider>
  );
}

const text = (role: TypeRoleName) => ({
  fontSize: TYPE_SCALE[role].fontSize,
  lineHeight: TYPE_SCALE[role].lineHeight,
});

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    section: { paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm, gap: SPACE.xs },
    heading: { ...text("headline"), color: colors.text, fontWeight: "700" },
    row: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", gap: SPACE.sm },
    cell: { alignItems: "center", gap: SPACE.xxs, minWidth: 64, maxWidth: 96 },
    cellArt: { minHeight: 28, alignItems: "center", justifyContent: "center" },
    caption: { ...text("micro"), color: colors.muted, fontFamily: MONO_FONT_FAMILY },
    body: { ...text("footnote"), color: colors.text },
    link: { paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm },
    linkText: { ...text("body"), color: colors.accentText },
    badge: {
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.xxs,
      borderRadius: 8,
      paddingHorizontal: SPACE.xs,
      paddingVertical: SPACE.xxs,
    },
    chip: {
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.xxs,
      borderRadius: 10,
      paddingHorizontal: SPACE.xs,
      paddingVertical: SPACE.xxs,
    },
    badgeText: { ...text("caption"), fontWeight: "600" },
    liveRow: { backgroundColor: colors.card },
    liveContent: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, padding: SPACE.sm },
    marks: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
  }),
);
