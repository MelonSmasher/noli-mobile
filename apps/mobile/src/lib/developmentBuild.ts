import Constants from "expo-constants";

/**
 * Development builds: a debug build, or the development variant's release build, which the
 * Maestro flows drive (apps/mobile/e2e/maestro). The store variants never include these routes.
 */
export const DEVELOPMENT_BUILD =
  __DEV__ || Constants.expoConfig?.extra?.appVariant === "development";
