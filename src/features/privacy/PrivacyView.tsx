import { useCallback, useState } from "react";
import { Alert } from "react-native";

import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { Notice } from "../../ui/Notice";
import { Screen } from "../../ui/Screen";
import { OutcomeSummary } from "./OutcomeSummary";
import { clearCacheOutcome, LOST_PHONE, type PrivacyOutcome } from "./outcomes";
import type { ClearCacheReport } from "../../data";
import type { CacheDiscard } from "./protected-storage";

export type CacheStatus = "opening" | "ready" | "locked" | "unavailable" | "failed";

export interface PrivacyViewProps {
  readonly platform: "ios" | "android";
  readonly cache: { readonly state: CacheStatus; readonly discarded: CacheDiscard | null };
  /**
   * Clears the local cache (the data layer's `clearCache`): rejects only when
   * nothing was removed, resolves with what did not finish after that.
   */
  readonly clearCache: (drafts: "keep" | "delete") => Promise<ClearCacheReport>;
  readonly openMachines: () => void;
  readonly openSystemSettings: () => void;
}

const KEYSTORE = {
  ios: "the iOS Keychain, on this device only",
  android: "the Android Keystore",
} as const;

/** The protected-storage banner: why the cache is closed, or why it started empty. */
function CacheNotice({ cache }: { readonly cache: PrivacyViewProps["cache"] }) {
  switch (cache.state) {
    case "locked":
      return (
        <Notice
          tone="warn"
          title="Cache locked"
          detail="This phone has not been unlocked since it started, so its cache key is not available yet. Cached threads open after you unlock it. Nothing was erased."
          testID="privacy.cache.locked"
        />
      );
    case "unavailable":
      return (
        <Notice
          tone="bad"
          title="Cache unavailable"
          detail="The phone's keystore did not release the cache key, so Noli keeps the cache closed rather than open it unprotected."
          testID="privacy.cache.unavailable"
        />
      );
    case "failed":
      return (
        <Notice
          tone="bad"
          title="Cache could not open"
          detail="Noli could not open its cache on this phone."
          testID="privacy.cache.failed"
        />
      );
    default:
      break;
  }
  if (cache.discarded === null) return null;
  return (
    <Notice
      tone="info"
      title="Started with an empty cache"
      detail={
        cache.discarded === "key_missing"
          ? "This phone's cache was restored or moved without its key, so it could not be read and was erased. Threads on your machines are untouched."
          : "This phone's cache could not be decrypted with its key, so it was erased. Threads on your machines are untouched."
      }
      testID={`privacy.cache.discarded.${cache.discarded}`}
    />
  );
}

/**
 * Settings → Privacy: what Noli keeps on this phone and how,
 * what Tailscale still sees, clearing the cache, and what
 * to do about a lost phone.
 */
export function PrivacyView({
  platform,
  cache,
  clearCache,
  openMachines,
  openSystemSettings,
}: PrivacyViewProps) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<PrivacyOutcome | null>(null);

  const runClear = useCallback(
    (drafts: "keep" | "delete") => {
      setBusy(true);
      clearCache(drafts)
        .then(
          (report) => setOutcome(clearCacheOutcome({ result: { ok: true, report }, drafts })),
          (error: unknown) =>
            setOutcome(clearCacheOutcome({ result: { ok: false, error }, drafts })),
        )
        .finally(() => setBusy(false));
    },
    [clearCache],
  );

  const confirmClear = useCallback(() => {
    Alert.alert(
      "Clear the cache?",
      "Cached threads and attachment files on this phone are erased. Threads on your machines are not touched.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Clear, keep drafts", onPress: () => runClear("keep") },
        { text: "Clear with drafts", style: "destructive", onPress: () => runClear("delete") },
      ],
    );
  }, [runClear]);

  return (
    <Screen testID="privacy.screen">
      <CacheNotice cache={cache} />
      {outcome ? <OutcomeSummary outcome={outcome} testID="privacy.outcome" /> : null}

      <ListSection
        title="On this phone"
        footer={`Keys are software keys held by ${KEYSTORE[platform]}, which is protected by the phone's hardware; they are not Secure Enclave or StrongBox keys. Nothing here is backed up or moved to a new phone: a reinstall or restore starts with a new identity, and you pair again.`}
        testID="privacy.stored"
      >
        <ListRow
          label="Noli Mesh identity"
          description={`This phone's identity and Tailscale node state, encrypted under a key in ${KEYSTORE[platform]}.`}
        />
        <ListRow
          label="Paired machines"
          description="Each machine's pinned key. A paired phone has full control of the machine as its account."
        />
        <ListRow
          label="Cached threads, drafts and files"
          description="Encrypted (SQLCipher and AES-GCM) under a key that never leaves the phone's keystore."
        />
        <ListRow
          label="Sign-ins and credentials"
          detail="Stay on your machines"
          detailTestID="privacy.credentials"
        />
      </ListSection>

      <ListSection
        title="What Tailscale sees"
        footer="Noli traffic is encrypted end to end (WireGuard, then Noli's mutual TLS 1.3); Tailscale cannot read it."
        testID="privacy.tailscale"
      >
        <ListRow
          label="Coordination server"
          description="Node and machine keys, OS and version, this phone's device name, network addresses and the tailnet map (controlplane.tailscale.com)."
        />
        <ListRow
          label="Relays"
          description="When a direct path fails, DERP relays carry encrypted packets and see node keys, IP addresses and timing."
        />
        <ListRow
          label="Connectivity checks"
          description="STUN requests to find this phone's public address."
        />
        <ListRow
          label="Sign-in"
          description="Your browser sign-in to Tailscale, under Tailscale's own policy."
        />
        <ListRow
          label="Client logs"
          detail="Not uploaded"
          description="Noli Mesh turns off Tailscale's log upload, so Tailscale support cannot see this phone's logs."
          detailTestID="privacy.tailscale.logs"
        />
      </ListSection>

      <ListSection
        title="Erase and forget"
        footer="These only change this phone. Threads on your machines stay, and a machine keeps this phone's access until you revoke it there."
        testID="privacy.erase"
      >
        <ListRow
          label="Clear cache"
          description="Erase cached threads and files; optionally drafts too."
          labelTone="bad"
          disabled={busy || cache.state !== "ready"}
          onPress={busy || cache.state !== "ready" ? undefined : confirmClear}
          testID="privacy.clearCache"
        />
        <ListRow
          label="Forget a machine or reset this phone"
          description="In Machines & Noli Mesh."
          onPress={openMachines}
          testID="privacy.machines"
        />
      </ListSection>

      <ListSection title="If this phone is lost" footer={LOST_PHONE.caveat} testID="privacy.lost">
        {LOST_PHONE.steps.map((step) => (
          <ListRow key={step} label={step} />
        ))}
      </ListSection>

      <ListSection
        title="Permissions"
        footer="Noli asks for camera, photos, microphone or local network access only when you first use something that needs it. If you said no, change it in Settings."
        testID="privacy.permissions"
      >
        <ListRow label="Open Settings" onPress={openSystemSettings} testID="privacy.openSettings" />
      </ListSection>

      <ListSection footer="Noli collects nothing about how you use it and updates only through the app store or a new install.">
        <ListRow label="Analytics" detail="None" detailTestID="privacy.analytics" />
        <ListRow label="Crash reporting" detail="None" detailTestID="privacy.crashes" />
        <ListRow label="Over-the-air updates" detail="None" detailTestID="privacy.ota" />
      </ListSection>
    </Screen>
  );
}
