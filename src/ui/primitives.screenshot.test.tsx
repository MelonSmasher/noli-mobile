import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Switch, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import {
  contrastFailures,
  DEVICE,
  SAFE_AREA_METRICS,
  setDevice,
  stable,
} from "../__render__/render-checks";
import { AppText } from "./AppText";
import { Button } from "./Button";
import { Card } from "./Card";
import {
  CONNECTION_VOCABULARY,
  ConnectionStatusPill,
  type ConnectionKind,
} from "./ConnectionStatusPill";
import { ContextMenu } from "./ContextMenu";
import { EmptyState } from "./EmptyState";
import { GlassCapsule } from "./GlassCapsule";
import { IconButton } from "./IconButton";
import { ListRow } from "./ListRow";
import { ListSection } from "./ListSection";
import { MonoMeta } from "./MonoMeta";
import { Notice } from "./Notice";
import { Badge, Pill } from "./Pill";
import { Screen, SheetScreen } from "./Screen";
import { SearchField } from "./SearchField";
import { SectionHeader } from "./SectionHeader";
import { SegmentedControl } from "./SegmentedControl";
import { StaleLabel } from "./StaleLabel";
import { SwipeableRow } from "./SwipeableRow";
import { BUNDLED_THEME, mobileColorsFor, ThemeProvider, useTheme, variantFor } from "./theme";
import { TYPE_SCALE, type TypeRoleName } from "./typography";

function Surface({ children }: { readonly children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View testID="surface" style={{ backgroundColor: colors.screen, padding: 14, gap: 14 }}>
      {children}
    </View>
  );
}

const noop = () => undefined;
const FIVE_MINUTES_AGO = Date.now() - 5 * 60_000;

/** One entry per primitive: its states and variants side by side. */
const GALLERY: Record<string, ReactNode> = {
  AppText: Object.keys(TYPE_SCALE).map((variant) => (
    <AppText key={variant} variant={variant as TypeRoleName}>
      {variant}
    </AppText>
  )),
  AppTextTones: (
    ["text", "text2", "muted", "accent", "ok", "warn", "bad", "info", "merged"] as const
  ).map((tone) => (
    <AppText key={tone} tone={tone}>
      {tone}
    </AppText>
  )),
  ListSection: (
    <ListSection title="Section" footer="Footer explains the section.">
      <ListRow label="Plain row" />
      <ListRow label="With detail" detail="Evergruv" />
      <ListRow label="Pressable" description="Opens a screen" onPress={noop} />
      <ListRow label="Mono value" detail="c8fea1876461954080f5d5bc23d2ce4d1a3afce4" detailMono />
      <ListRow label="Disabled" disabled onPress={noop} />
    </ListSection>
  ),
  // A switch accessory centred in its row, on and off.
  SwitchRow: (
    <ListSection>
      <ListRow label="Haptics" accessory={<Switch value onValueChange={noop} />} />
      <ListRow
        label="Radio"
        description="Turning the radio on does not start playback."
        accessory={<Switch value={false} onValueChange={noop} />}
      />
    </ListSection>
  ),
  SectionHeader: (
    <>
      <SectionHeader title="Snoozed" count={2} collapsed onToggle={noop} />
      <SectionHeader title="Settled" count={3} collapsed={false} onToggle={noop} />
    </>
  ),
  SwipeableRow: (
    <ListSection>
      <SwipeableRow
        actions={[
          { id: "settle", label: "Settle", tone: "accent", onPress: noop },
          { id: "snooze", label: "Snooze", tone: "warn", onPress: noop },
          { id: "archive", label: "Archive", tone: "bad", onPress: noop },
        ]}
      >
        <ListRow label="Swipe me" />
      </SwipeableRow>
    </ListSection>
  ),
  Card: (
    <Card>
      <AppText variant="headline" weight="bold">
        Card
      </AppText>
      <AppText variant="footnote" tone="muted">
        Tonal in dark, shadowed in light.
      </AppText>
    </Card>
  ),
  Pill: (["neutral", "accent", "ok", "warn", "bad", "info", "merged"] as const).map((tone) => (
    <Pill key={tone} label={tone} tone={tone} />
  )),
  Chip: <Pill label="PR !12" tone="merged" onPress={noop} />,
  Badge: (
    <>
      <Badge count={3} />
      <Badge count={120} />
      <Badge count={0} />
    </>
  ),
  IconButton: (
    <>
      <IconButton icon="settings" accessibilityLabel="Settings" onPress={noop} />
      <IconButton icon="changes" accessibilityLabel="Changes" badge={4} onPress={noop} />
      <IconButton icon="more" accessibilityLabel="More" attention onPress={noop} />
      <IconButton icon="terminal" accessibilityLabel="Terminal" disabled onPress={noop} />
    </>
  ),
  GlassCapsule: (
    <GlassCapsule>
      <IconButton icon="terminal" accessibilityLabel="Terminal" onPress={noop} />
      <IconButton icon="more" accessibilityLabel="Session" onPress={noop} />
    </GlassCapsule>
  ),
  SegmentedControl: (
    <SegmentedControl
      accessibilityLabel="Mode"
      segments={[
        { value: "system", label: "System" },
        { value: "light", label: "Light" },
        { value: "dark", label: "Dark" },
      ]}
      value="system"
      onChange={noop}
    />
  ),
  Button: (
    <>
      <Button label="Install" onPress={noop} />
      <Button label="Installing…" busy disabled onPress={noop} />
      <Button label="Use" tone="neutral" onPress={noop} />
      <Button label="In use" tone="neutral" disabled onPress={noop} />
    </>
  ),
  SearchField: (
    <>
      <SearchField
        value=""
        onChangeText={noop}
        placeholder="Search VS Code themes…"
        accessibilityLabel="Search"
      />
      <SearchField
        value="Dracula"
        onChangeText={noop}
        placeholder=""
        accessibilityLabel="Search"
        busy
      />
    </>
  ),
  ContextMenu: (
    <ContextMenu
      trigger="longPress"
      items={[
        { id: "rename", title: "Rename" },
        { id: "archive", title: "Archive", checked: false },
        { id: "delete", title: "Delete", destructive: true },
      ]}
      onSelect={noop}
    >
      <ListRow label="Long-press for actions" />
    </ContextMenu>
  ),
  EmptyStatePlain: (
    <EmptyState
      title="No machines paired"
      detail="Machines you pair appear here."
      action={{ label: "Pair a machine", onPress: noop }}
    />
  ),
  EmptyStateCard: (
    <EmptyState
      variant="card"
      title="No projects"
      detail="Projects appear here."
      action={{ label: "Browse", onPress: noop }}
    />
  ),
  Notice: (["info", "warn", "bad"] as const).map((tone) => (
    <Notice key={tone} tone={tone} title={`${tone} notice`} detail="Detail line." onPress={noop} />
  )),
  StaleLabel: <StaleLabel at={FIVE_MINUTES_AGO} />,
  MonoMeta: <MonoMeta parts={["noli", "workstation", null, "main"]} />,
  ConnectionStatusPill: (Object.keys(CONNECTION_VOCABULARY) as ConnectionKind[]).map((kind) => (
    <ConnectionStatusPill
      key={kind}
      status={kind === "offline" ? { kind, lastUpdatedAt: FIVE_MINUTES_AGO } : ({ kind } as never)}
    />
  )),
};

const APPEARANCES: Appearance[] = ["light", "dark"];

async function renderIn(appearance: Appearance, children: ReactNode) {
  await render(
    <GestureHandlerRootView>
      <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
        <ThemeProvider appearance={appearance}>
          <Surface>{children}</Surface>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>,
  );
}

const screenColour = (appearance: Appearance) =>
  mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;

beforeEach(() => setDevice());

describe.each(APPEARANCES)(`primitives on ${DEVICE.name}, Evergruv %s`, (appearance) => {
  it.each(Object.keys(GALLERY))("%s", async (name) => {
    await renderIn(appearance, GALLERY[name]);
    const tree = screen.toJSON();
    expect(contrastFailures(tree, screenColour(appearance))).toEqual([]);
    expect(Array.isArray(tree) || !tree ? tree : stable(tree)).toMatchSnapshot();
  });

  it("Screen and SheetScreen", async () => {
    await renderIn(
      appearance,
      <>
        <Screen>
          <AppText>Screen body</AppText>
        </Screen>
        <SheetScreen title="Sheet" onClose={noop}>
          <AppText>Sheet body</AppText>
        </SheetScreen>
      </>,
    );
    expect(screen.toJSON()).toMatchSnapshot();
  });
});

describe("Dynamic Type", () => {
  it("moves row detail under the label at accessibility sizes", async () => {
    setDevice(2);
    await renderIn(
      "dark",
      <ListSection>
        <ListRow label="Theme" detail="Evergruv" detailTestID="detail" />
      </ListSection>,
    );
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it.each(APPEARANCES)(
    "keeps a switch row's switch centred at accessibility sizes, %s",
    async (appearance) => {
      setDevice(2);
      await renderIn(
        appearance,
        <ListSection>
          <ListRow label="Haptics" accessory={<Switch value onValueChange={noop} />} />
        </ListSection>,
      );
      expect(screen.toJSON()).toMatchSnapshot();
    },
  );
});
