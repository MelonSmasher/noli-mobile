import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import {
  contrastFailures,
  DEVICE,
  SAFE_AREA_METRICS,
  setDevice,
  stable,
} from "../../__render__/render-checks";
import { Notice } from "../../ui/Notice";
import {
  BUNDLED_THEME,
  mobileColorsFor,
  ThemeProvider,
  useTheme,
  variantFor,
} from "../../ui/theme";
import type { TerminalViewState } from "./controller";
import { TerminalKeyBar } from "./TerminalKeyBar";
import { noticeFor, SelectionBar } from "./TerminalScreen";

// The terminal's own chrome in Evergruv light and dark: the
// key bar, with and without a pending modifier and disabled, every notice the
// terminal shows, and the selection actions. The terminal surface itself is
// native; its drawing is checked by ios/Tests and the Android tests.

const LIVE: TerminalViewState = {
  status: "live",
  error: "",
  warning: "",
  gap: false,
  legacy: false,
  modifier: null,
  terminalId: "term-1",
  waitingForGrid: false,
  unmeasured: false,
};

const STATES: Record<string, TerminalViewState> = {
  waitingForGrid: { ...LIVE, status: "starting", terminalId: null, waitingForGrid: true },
  unmeasured: { ...LIVE, unmeasured: true },
  reconnecting: { ...LIVE, status: "reconnecting" },
  missing: { ...LIVE, status: "missing" },
  limit: { ...LIVE, status: "limit" },
  failed: { ...LIVE, status: "failed", error: "The thread workspace is missing." },
  exited: { ...LIVE, status: "exited" },
  gap: { ...LIVE, gap: true },
  legacy: { ...LIVE, legacy: true },
  warning: {
    ...LIVE,
    warning: "This paste is 300 KiB; the terminal takes at most 256 KiB at once. Nothing was sent.",
  },
};

function Surface({ children }: { readonly children: ReactNode }) {
  const { colors } = useTheme();
  return <View style={{ backgroundColor: colors.screen, padding: 14, gap: 14 }}>{children}</View>;
}

const noop = () => undefined;

const GALLERY: Record<string, ReactNode> = {
  KeyBar: (
    <>
      <TerminalKeyBar modifier={null} disabled={false} onAction={noop} />
      <TerminalKeyBar modifier="ctrl" disabled={false} onAction={noop} />
      <TerminalKeyBar modifier={null} disabled onAction={noop} />
    </>
  ),
  Notices: Object.entries(STATES).map(([name, state]) => {
    const notice = noticeFor(state, "workstation")!;
    return <Notice key={name} tone={notice.tone} title={notice.title} detail={notice.detail} />;
  }),
  SelectionBar: <SelectionBar onCopy={noop} onAttach={noop} onClear={noop} />,
};

const APPEARANCES: Appearance[] = ["light", "dark"];

beforeEach(() => setDevice());

describe.each(APPEARANCES)(`terminal chrome on ${DEVICE.name}, Evergruv %s`, (appearance) => {
  it.each(Object.keys(GALLERY))("%s", async (name) => {
    await render(
      <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
        <ThemeProvider appearance={appearance}>
          <Surface>{GALLERY[name]}</Surface>
        </ThemeProvider>
      </SafeAreaProvider>,
    );
    const tree = screen.toJSON();
    expect(
      contrastFailures(tree, mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen),
    ).toEqual([]);
    expect(Array.isArray(tree) || !tree ? tree : stable(tree)).toMatchSnapshot();
  });
});

test("a live terminal shows no notice", () => {
  expect(noticeFor(LIVE, "workstation")).toBeNull();
});

test("a reclaimed terminal is described without claiming why", () => {
  const notice = noticeFor(STATES.missing!, "workstation")!;
  expect(notice.title).toBe("Terminal is no longer available");
  expect(notice.restart).toBe(true);
  expect(`${notice.title} ${notice.detail}`).not.toMatch(/expired|timed out|restarted/i);
});

test("a refused input is shown even while the shell runs unmeasured", () => {
  const refused =
    "Terminal input queue is full. This input was not sent; Ctrl+C cancels the pending input.";
  expect(noticeFor({ ...LIVE, unmeasured: true, warning: refused }, "workstation")?.title).toBe(
    refused,
  );
  expect(
    noticeFor(
      { ...LIVE, status: "starting", waitingForGrid: true, warning: refused },
      "workstation",
    )?.title,
  ).toBe(refused);
});
