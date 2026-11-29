import { useNavigation } from "@react-navigation/native";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Linking, StyleSheet, Switch, View } from "react-native";

import type { VoicePermissions } from "../../../modules/noli-voice";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { SPACE } from "../../ui/metrics";
import { Screen } from "../../ui/Screen";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { useTheme } from "../../ui/theme";
import { MAX_RECORDING_MS, type DictationController } from "./dictation";
import {
  chosenLanguage,
  engineFor,
  findLanguage,
  NETWORK_PROVIDER,
  networkNotice,
  supportLabel,
} from "./engine";
import type { VoiceMode } from "./settings";
import { useDictationController } from "./useComposerDictation";

const MODES = [
  { value: "toggle" as const, label: "Tap to start" },
  { value: "push" as const, label: "Hold to talk" },
];

function useVoice(controller: DictationController) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const settings = useSyncExternalStore(controller.settings.subscribe, controller.settings.get);
  // Opening Settings → Voice re-reads the languages (a language pack may have changed).
  useEffect(() => {
    void controller.loadSupport(true);
  }, [controller]);
  return { support: snapshot.support, settings };
}

/**
 * Settings → Voice: voice input on or off, the language and
 * how this phone recognizes it, the network notice and its answer for a
 * language only Apple's or Google's servers can recognize, tap or hold,
 * auto-send, and the microphone permission.
 */
export function VoiceSettingsScreen() {
  const navigation = useNavigation();
  const { colors } = useTheme();
  const controller = useDictationController();
  const { support, settings } = useVoice(controller);
  const [permissions, setPermissions] = useState<VoicePermissions | null>(null);
  useEffect(() => {
    let live = true;
    void controller.permissions().then((value) => {
      if (live) setPermissions(value);
    });
    return () => {
      live = false;
    };
  }, [controller]);

  const tag = support ? chosenLanguage(settings, support) : null;
  const language = support && tag ? findLanguage(support, tag) : null;
  const engine = support && tag ? engineFor(support, tag, settings.network) : null;
  const networkChoice =
    engine && language && language.network && language.onDevice !== "installed"
      ? language.tag
      : null;
  const denied =
    permissions !== null &&
    (permissions.microphone === "denied" || permissions.speech === "denied");
  // Not asked yet: the composer asks on first use; this asks now.
  const askable =
    permissions !== null &&
    !denied &&
    (permissions.microphone !== "granted" || permissions.speech !== "granted");
  const track = { true: colors.accent, false: colors.border };

  return (
    <Screen testID="voiceSettings.screen">
      <ListSection footer="Dictation uses this phone's built-in speech recognition. Noli downloads no speech model.">
        <ListRow
          label="Voice input"
          accessory={
            <Switch
              value={settings.enabled}
              onValueChange={(enabled) => controller.settings.update({ enabled })}
              trackColor={track}
              accessibilityLabel="Voice input"
              testID="voiceSettings.enabled"
            />
          }
          testID="voiceSettings.enabledRow"
        />
      </ListSection>
      {settings.enabled ? (
        <>
          <ListSection
            title="Language"
            footer={
              !support
                ? "Reading this phone's speech languages…"
                : !support.available
                  ? "This phone has no speech recognizer."
                  : engine
                    ? supportLabel(engine)
                    : undefined
            }
          >
            <ListRow
              label="Language"
              detail={
                settings.language === null
                  ? `Phone language${language ? ` (${language.name})` : ""}`
                  : (language?.name ?? settings.language)
              }
              onPress={() => navigation.navigate("Settings", { screen: "VoiceLanguages" })}
              testID="voiceSettings.language"
            />
          </ListSection>
          {networkChoice && language ? (
            <ListSection
              title="Network recognition"
              footer={networkNotice(language.name)}
              testID="voiceSettings.network"
            >
              <ListRow
                label={`Use ${NETWORK_PROVIDER}'s servers for ${language.name}`}
                accessory={
                  <Switch
                    value={settings.network[networkChoice] === "accepted"}
                    onValueChange={(allowed) =>
                      controller.settings.setNetworkConsent(
                        networkChoice,
                        allowed ? "accepted" : "declined",
                      )
                    }
                    trackColor={track}
                    accessibilityLabel={`Use ${NETWORK_PROVIDER}'s servers for ${language.name}`}
                    testID="voiceSettings.networkConsent"
                  />
                }
              />
            </ListSection>
          ) : null}
          <ListSection
            title="Recording"
            footer={`Recordings stop after ${MAX_RECORDING_MS / 60_000} minutes. Auto-send sends the message when you stop dictating; it never sends an empty or unfinished transcript.`}
          >
            <View style={styles.segments}>
              <SegmentedControl<VoiceMode>
                segments={MODES}
                value={settings.mode}
                onChange={(mode) => controller.settings.update({ mode })}
                accessibilityLabel="Microphone button"
                testID="voiceSettings.mode"
              />
            </View>
            <ListRow
              label="Auto-send"
              accessory={
                <Switch
                  value={settings.autoSend}
                  onValueChange={(autoSend) => controller.settings.update({ autoSend })}
                  trackColor={track}
                  accessibilityLabel="Auto-send"
                  testID="voiceSettings.autoSend"
                />
              }
            />
          </ListSection>
          {denied ? (
            <ListSection footer="Dictation needs microphone access (and on iPhone, speech recognition).">
              <ListRow
                label="Allow in Settings"
                onPress={() => void Linking.openSettings()}
                testID="voiceSettings.openSettings"
              />
            </ListSection>
          ) : askable ? (
            <ListSection footer="The microphone is used only while you dictate; nothing is recorded otherwise.">
              <ListRow
                label="Allow microphone access"
                onPress={() =>
                  void controller.requestPermissions().then((value) => {
                    if (value) setPermissions(value);
                  })
                }
                testID="voiceSettings.allow"
              />
            </ListSection>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}

/** Settings → Voice → Language: the phone's language or one the recognizer lists. */
export function VoiceLanguagesScreen() {
  const navigation = useNavigation();
  const controller = useDictationController();
  const { support, settings } = useVoice(controller);
  const choose = (language: string | null) => {
    controller.settings.update({ language });
    navigation.goBack();
  };
  const system = support ? findLanguage(support, support.systemLanguage) : null;
  return (
    <Screen testID="voiceLanguages.screen">
      <ListSection>
        <ListRow
          label="Phone language"
          description={
            support && system
              ? `${system.name}: ${supportLabel(engineFor(support, system.tag, settings.network))}`
              : undefined
          }
          detail={settings.language === null ? "✓" : undefined}
          onPress={() => choose(null)}
          testID="voiceLanguages.system"
        />
      </ListSection>
      <ListSection footer={support ? undefined : "Reading this phone's speech languages…"}>
        {support
          ? support.languages.map((language) => (
              <ListRow
                key={language.tag}
                label={language.name}
                description={supportLabel(engineFor(support, language.tag, settings.network))}
                detail={settings.language === language.tag ? "✓" : undefined}
                onPress={() => choose(language.tag)}
                testID={`voiceLanguages.${language.tag}`}
              />
            ))
          : null}
      </ListSection>
    </Screen>
  );
}

const styles = StyleSheet.create({
  segments: { paddingHorizontal: SPACE.md, paddingVertical: SPACE.xs },
});
