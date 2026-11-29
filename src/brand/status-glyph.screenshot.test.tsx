import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { render, screen } from "@testing-library/react-native";
import { View } from "react-native";

import { DEVICE, setDevice, stable } from "../__render__/render-checks";
import { AppText } from "../ui/AppText";
import { ThemeProvider, useTheme } from "../ui/theme";
import { BrandClockProvider } from "./clock/BrandClock";
import { STATUS_KINDS, STATUS_TEXT, StatusGlyph, type StatusKind } from "./StatusGlyph";

/** One row per kind with the glyph at 12, 16 (a trailing slot) and 24 points, as a list row places it. */
function Row({ kind }: { readonly kind: StatusKind }) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        padding: 12,
        backgroundColor: colors.groupedSection,
      }}
    >
      <AppText variant="body" style={{ flex: 1 }}>
        {STATUS_TEXT[kind]}
      </AppText>
      <StatusGlyph kind={kind} size={12} />
      <StatusGlyph kind={kind} />
      <StatusGlyph kind={kind} size={24} />
    </View>
  );
}

function Surface() {
  const { colors } = useTheme();
  return (
    <View testID="surface" style={{ backgroundColor: colors.screen, padding: 14, gap: 2 }}>
      {STATUS_KINDS.map((kind) => (
        <Row key={kind} kind={kind} />
      ))}
    </View>
  );
}

const APPEARANCES: Appearance[] = ["light", "dark"];

beforeEach(() => setDevice());

describe.each(APPEARANCES)(`StatusGlyph on ${DEVICE.name}, Evergruv %s`, (appearance) => {
  // Reduced motion pins the running spinner to its first frame, so the
  // baseline does not depend on where the clock happened to be.
  it("every kind in a row's trailing slot", async () => {
    await render(
      <ThemeProvider appearance={appearance}>
        <BrandClockProvider reducedMotion>
          <Surface />
        </BrandClockProvider>
      </ThemeProvider>,
    );
    const tree = screen.toJSON();
    expect(Array.isArray(tree) || !tree ? tree : stable(tree)).toMatchSnapshot();
  });
});
