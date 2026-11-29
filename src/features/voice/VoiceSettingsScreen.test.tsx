import { act, fireEvent, screen } from "@testing-library/react-native";

import { renderComposer } from "../composer/testing/render";
import { FakeNative, testDictation } from "./__fixtures__/native";
import { DictationContext } from "./useComposerDictation";
import { VoiceSettingsScreen } from "./VoiceSettingsScreen";

jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual("@react-navigation/native"),
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
}));

async function mount(native: FakeNative) {
  const voice = testDictation({ native });
  await renderComposer(
    <DictationContext.Provider value={voice.controller}>
      <VoiceSettingsScreen />
    </DictationContext.Provider>,
  );
  await act(async () => {
    await voice.controller.loadSupport();
  });
  return voice;
}

describe("Settings → Voice", () => {
  it("asks for access when it was never asked, and drops the row once granted", async () => {
    const native = new FakeNative();
    native.permissionsResult = {
      microphone: "undetermined",
      speech: "undetermined",
      canAskAgain: true,
    };
    await mount(native);
    await act(async () => fireEvent.press(screen.getByTestId("voiceSettings.allow")));
    expect(native.requested).toBe(1);
    expect(screen.queryByTestId("voiceSettings.allow")).toBeNull();
  });

  it("points to the system settings after a denial", async () => {
    const native = new FakeNative();
    native.permissionsResult = { microphone: "denied", speech: "granted", canAskAgain: false };
    await mount(native);
    expect(screen.getByTestId("voiceSettings.openSettings")).toBeTruthy();
    expect(screen.queryByTestId("voiceSettings.allow")).toBeNull();
  });

  it("shows the network notice and its answer for a network-only language", async () => {
    const voice = await mount(new FakeNative());
    await act(async () => voice.settings.update({ language: "fr-FR" }));
    expect(screen.getByText(/Speech for French \(France\) is sent to/)).toBeTruthy();
    await act(async () =>
      fireEvent(screen.getByTestId("voiceSettings.networkConsent"), "valueChange", true),
    );
    expect(voice.settings.get().network["fr-FR"]).toBe("accepted");
  });
});
