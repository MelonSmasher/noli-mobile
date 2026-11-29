import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

export interface BuildInfo {
  readonly variant: string;
  readonly version: string;
  /** Null when this build has no fingerprint embedded (no prebuild ran). */
  readonly nativeFingerprint: string | null;
}

/** The parts of an app config this module reads. */
export interface EmbeddedAppConfig {
  readonly version?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
}

/**
 * The app config expo-constants embedded in the installed binary when it was
 * built (iOS EXConstants.bundle/app.config, Android assets/app.config).
 *
 * Not `Constants.expoConfig`: a dev client prefers the manifest Metro serves,
 * which app.config.ts computes from the current tree. After a native change
 * without a reinstall that manifest carries the new fingerprint while the
 * phone still runs the old binary.
 */
export function embeddedAppConfig(): EmbeddedAppConfig | null {
  const manifest: unknown = requireOptionalNativeModule<{ manifest?: unknown }>(
    "ExponentConstants",
  )?.manifest;
  // Android passes the config as a JSON string.
  const config: unknown = typeof manifest === "string" ? JSON.parse(manifest) : manifest;
  return typeof config === "object" && config !== null ? (config as EmbeddedAppConfig) : null;
}

/** `extra[key][Platform.OS]` when it is a string. */
function forThisPlatform(extra: Readonly<Record<string, unknown>>, key: string): string | null {
  const values = extra[key];
  if (typeof values !== "object" || values === null || !(Platform.OS in values)) return null;
  const value: unknown = (values as Record<string, unknown>)[Platform.OS];
  return typeof value === "string" ? value : null;
}

/**
 * What the installed build is. app.config.ts fills `extra.nativeFingerprint`
 * and `extra.nativeVariant` from the generated native project at build time,
 * so both describe the binary. The variant falls back to `appVariant` only
 * for a build without that record: the native build evaluates the config
 * again, where APP_VARIANT may be unset and `appVariant` says development.
 */
export function readBuildInfo(config = embeddedAppConfig()): BuildInfo {
  const extra = config?.extra ?? {};
  const variant = forThisPlatform(extra, "nativeVariant") ?? extra.appVariant;
  return {
    variant: typeof variant === "string" ? variant : "unknown",
    version: config?.version ?? "unknown",
    nativeFingerprint: forThisPlatform(extra, "nativeFingerprint"),
  };
}
