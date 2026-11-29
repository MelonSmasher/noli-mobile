import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

import pin from "../noli-contracts-provenance.json";
import { App } from "./App";
import type * as DeviceSettings from "./features/settings/device-settings";
import { licenceManifest } from "./licences/load";

const FINGERPRINT = "aee972a722f66b11ebfa2bc85af12c960b1b72e8";
// The schema file the installed contracts package ships, hashed independently
// of the SCHEMA_SHA256 table the screen reads.
const CLIENT_SCHEMA_SHA256 = createHash("sha256")
  .update(
    readFileSync(require.resolve("@melonsmasher/noli-contracts/schemas/noli-client.schema.json")),
  )
  .digest("hex");

// Theme storage and Open VSX I/O are native modules the mocked
// expo-modules-core below cannot load; these tests start from no saved
// appearance and never reach Open VSX.
jest.mock("./appearance/native-io", () => ({
  appearanceFile: { read: () => null, write: () => undefined },
  nativeOpenVsxIo: {},
}));

// Likewise the radio's settings and artist cache files.
jest.mock("./features/radio/native-io", () => ({
  radioSettingsFile: { read: () => null, write: () => undefined },
  radioArtistFile: { read: () => null, write: () => undefined },
}));

// And this phone's settings file.
jest.mock("./features/settings/device-settings-native", () => {
  const actual: typeof DeviceSettings = jest.requireActual("./features/settings/device-settings");
  return {
    deviceSettings: new actual.DeviceSettingsStore(
      { read: () => null, write: () => undefined },
      () => undefined,
    ),
  };
});

// Terminal settings are a file in the document directory too (defaults here).
jest.mock("./features/terminal/preferences-native", () => {
  const { PreferenceStore } = jest.requireActual("./features/terminal/preferences");
  return { terminalPreferences: new PreferenceStore({ read: () => null, write: () => undefined }) };
});

// And the composer's preferences file and native pickers.
jest.mock("./features/composer/native-io", () => ({
  nativePreferencesFile: { read: () => null, write: () => undefined },
}));

// Share copies live in the OS cache through expo-file-system; the app removes
// any a killed process left behind when it starts.
const mockRemoveShareCopies = jest.fn();
jest.mock("./features/conversation/share", () => ({
  removeShareCopies: () => mockRemoveShareCopies(),
  shareBytes: async () => undefined,
}));

// The app config embedded in the binary (ExponentConstants.manifest), which
// About reads; see build-info.ts.
jest.mock("expo-modules-core", () => {
  const actual: { requireOptionalNativeModule: (name: string) => unknown } =
    jest.requireActual("expo-modules-core");
  const constants = {
    manifest: {
      version: "0.1.0",
      extra: {
        appVariant: "preview",
        nativeFingerprint: { ios: FINGERPRINT, android: FINGERPRINT },
      },
    },
  };
  return {
    ...actual,
    requireOptionalNativeModule: (name: string) =>
      name === "ExponentConstants" ? constants : actual.requireOptionalNativeModule(name),
  };
});

// LegendList only mounts rows after native layout measurement, which the test
// renderer never performs. Rendering every row keeps the assertion about the
// data the screen shows, not about virtualization.
jest.mock("@legendapp/list/react-native", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    LegendList: <T,>(props: {
      data: readonly T[];
      keyExtractor: (item: T) => string;
      renderItem: (info: { item: T; index: number }) => React.ReactElement;
      testID?: string;
    }) => (
      <View testID={props.testID}>
        {props.data.map((item, index) => (
          <View key={props.keyExtractor(item)}>{props.renderItem({ item, index })}</View>
        ))}
      </View>
    ),
  };
});

const rowId = (entry: (typeof licenceManifest.entries)[number]) =>
  `licences.item.${entry.kind}:${entry.name}@${entry.version}`;

describe("app shell", () => {
  it("removes leftover plaintext share copies when it starts", async () => {
    await render(<App />);
    expect(await screen.findByText("No machines paired")).toBeOnTheScreen();
    await waitFor(() => expect(mockRemoveShareCopies).toHaveBeenCalledTimes(1));
  });

  it("walks the smoke path: Home empty state -> Settings -> About -> licences -> licence text", async () => {
    await render(<App />);
    expect(await screen.findByText("No machines paired")).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId("home.settings"));
    await fireEvent.press(await screen.findByTestId("settings.about"));

    expect(await screen.findByTestId("about.variant")).toHaveTextContent("preview");
    expect(screen.getByTestId("about.version")).toHaveTextContent("0.1.0");
    expect(screen.getByTestId("about.fingerprint")).toHaveTextContent(FINGERPRINT);
    expect(screen.getByTestId("about.contracts.version")).toHaveTextContent(pin.version);
    expect(screen.getByTestId("about.contracts.commit")).toHaveTextContent(pin.sourceCommit);
    expect(screen.getByTestId("about.contracts.schema")).toHaveTextContent(CLIENT_SCHEMA_SHA256);
    expect(screen.getByTestId("about.contracts.protocol")).toHaveTextContent("wire 1 · UI API 1");

    await fireEvent.press(screen.getByTestId("about.licences"));
    await screen.findByTestId("licences.list");
    for (const entry of licenceManifest.entries) {
      expect(screen.getByTestId(rowId(entry))).toHaveTextContent(
        `${entry.name} ${entry.version}${entry.license}`,
      );
    }

    const font = licenceManifest.entries.find((entry) => entry.kind === "asset")!;
    await fireEvent.press(screen.getByTestId(rowId(font)));
    const text = licenceManifest.texts[font.textId]!;
    expect(await screen.findByTestId("licence.text")).toHaveTextContent(text.trim().slice(0, 60), {
      exact: false,
    });
    // Rendering every manifest row is slow under a parallel test run.
  }, 60_000);
});
