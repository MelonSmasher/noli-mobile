import { HeaderHeightContext } from "@react-navigation/elements";
import type { Theme } from "@react-navigation/native";
import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";
import { useContext } from "react";
import { Platform } from "react-native";

import { LIQUID_GLASS } from "../ui/GlassCapsule";
import { RADII } from "../ui/metrics";
import { HEADER_TITLE } from "../ui/typography";

/** The navigation theme plus the OS reduced-motion setting (App.tsx builds it). */
export type NoliNavigationTheme = Theme & { readonly reducedMotion: boolean };

function isNoliTheme(theme: Theme): theme is NoliNavigationTheme {
  return "reducedMotion" in theme;
}

/**
 * Root and nested stack defaults: T3-style native chrome (no shadow, no large
 * title, minimal back button, 18 pt heavy titles). Under reduced motion pushes
 * cross-fade instead of sliding (opacity only).
 */
export function stackScreenOptions({ theme }: { theme: Theme }): NativeStackNavigationOptions {
  const reduced = isNoliTheme(theme) && theme.reducedMotion;
  return {
    headerBackButtonDisplayMode: "minimal",
    headerLargeTitle: false,
    headerShadowVisible: false,
    headerTitleStyle: { fontSize: HEADER_TITLE.fontSize, fontWeight: HEADER_TITLE.fontWeight },
    contentStyle: { backgroundColor: theme.colors.background },
    animation: reduced ? "fade" : "default",
  };
}

/**
 * Glass header: on iOS 26+ the bar floats over the scrolling content with
 * Liquid Glass buttons; earlier iOS and Android get the opaque screen colour.
 * The transparent bar keeps a background: the system chrome
 * material, the blur iOS bars have by default. Bare, the scrolled rows' text
 * showed at full contrast behind the title and buttons. The material follows
 * the app's light or dark appearance, which AppearanceProvider sets as the
 * native colour scheme.
 */
export const GLASS_HEADER: NativeStackNavigationOptions = {
  headerTransparent: LIQUID_GLASS,
  ...(LIQUID_GLASS ? { headerBlurEffect: "systemChromeMaterial" as const } : {}),
};

/**
 * How far a GLASS_HEADER route's header reaches into the screen. Under the
 * see-through header (iOS 26+) the screen starts at the top of the window, so
 * chrome laid out at its top (a find bar, notices) moves down this far, past
 * the status bar and the navigation bar; scroll views inset themselves. An
 * opaque header lays the screen out below itself: 0. The height comes from
 * native-stack, which measures the real native header. Every GLASS_HEADER
 * consumer reads it here rather than testing headerTransparent itself.
 */
export function useGlassHeaderOverlap(): number {
  // The context rather than useHeaderHeight, which throws outside a
  // navigator: the inbox list also renders in tests and sheets without a header.
  const height = useContext(HeaderHeightContext) ?? 0;
  return LIQUID_GLASS ? height : 0;
}

/** Solid header for surfaces that manage their own viewport (Terminal). */
export const SOLID_HEADER: NativeStackNavigationOptions = {
  headerTransparent: false,
};

/**
 * A single-screen sheet. iOS: formSheet with detents, grabber and 28 pt
 * corners. Android: a card the screen draws its own header on (SheetScreen),
 * as T3 does.
 */
export function formSheet(detents: number[] = [0.6, 1]): NativeStackNavigationOptions {
  return Platform.OS === "ios"
    ? {
        presentation: "formSheet",
        headerShown: false,
        sheetAllowedDetents: detents,
        sheetGrabberVisible: true,
        sheetCornerRadius: RADII.sheet,
      }
    : { presentation: "card", headerShown: false };
}

/** A sheet holding a nested stack (Settings, New thread): full-height on iOS. */
export const SHEET_STACK: NativeStackNavigationOptions = formSheet([1]);

/** Full-screen modals (Onboarding, AttachmentViewer) draw their own close button. */
export const FULL_SCREEN_MODAL: NativeStackNavigationOptions = {
  presentation: "fullScreenModal",
  headerShown: false,
};
