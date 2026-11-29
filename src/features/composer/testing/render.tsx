import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { render } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SAFE_AREA_METRICS } from "../../../__render__/render-checks";
import { BrandClockProvider } from "../../../brand/clock/BrandClock";
import { ThemeProvider } from "../../../ui/theme";

/** The app's providers around one composer element (tests only). */
export function Providers({
  children,
  appearance = "light",
}: {
  readonly children: ReactElement;
  readonly appearance?: Appearance;
}) {
  return (
    <GestureHandlerRootView>
      <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
        <ThemeProvider appearance={appearance}>
          <BrandClockProvider reducedMotion>{children}</BrandClockProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/** Renders inside the providers; `rerender` keeps them. */
export async function renderComposer(element: ReactElement, appearance: Appearance = "light") {
  const view = await render(<Providers appearance={appearance}>{element}</Providers>);
  return {
    ...view,
    rerender: (next: ReactElement) =>
      view.rerender(<Providers appearance={appearance}>{next}</Providers>),
  };
}
