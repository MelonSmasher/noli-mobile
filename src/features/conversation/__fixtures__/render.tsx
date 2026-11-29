import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import type { ReactNode } from "react";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SAFE_AREA_METRICS } from "../../../__render__/render-checks";
import { BrandClockProvider } from "../../../brand";
import { ThemeProvider, useTheme } from "../../../ui/theme";
import {
  ConversationEnvironmentProvider,
  type ConversationEnvironment,
} from "../conversation-context";
import {
  ConversationStateProvider,
  createConversationState,
  type ConversationState,
} from "../state/timeline-state";
import { AGENTS } from "./timeline";

export const ENVIRONMENT: ConversationEnvironment = {
  machineId: "machine",
  threadId: "thread-1",
  live: null,
  agents: AGENTS,
  readOnly: false,
};

function Surface({ children }: { readonly children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View testID="surface" style={{ backgroundColor: colors.screen, padding: 16, gap: 12 }}>
      {children}
    </View>
  );
}

/** App providers for rendering rows: theme, brand clock (reduced motion, so frames are static), safe area. */
export function Providers({
  children,
  appearance = "dark",
  environment = ENVIRONMENT,
  state,
  surface = true,
}: {
  readonly children: ReactNode;
  readonly appearance?: Appearance;
  readonly environment?: ConversationEnvironment;
  readonly state?: ConversationState;
  readonly surface?: boolean;
}) {
  return (
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <ThemeProvider appearance={appearance}>
        <BrandClockProvider reducedMotion>
          <ConversationEnvironmentProvider value={environment}>
            <ConversationStateProvider state={state ?? createConversationState()}>
              {surface ? <Surface>{children}</Surface> : children}
            </ConversationStateProvider>
          </ConversationEnvironmentProvider>
        </BrandClockProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
