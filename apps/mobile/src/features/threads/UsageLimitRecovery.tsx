import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@noli/client-runtime/state/shell";
import type { EnvironmentId, ServerProvider } from "@noli/contracts";

import { serverEnvironment } from "../../state/server";
import { UsageLimitRecoveryCard } from "./UsageLimitRecoveryCard";

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];

/**
 * The usage-limit card with the providers that name where a rollover continues. One element
 * throughout, so a rollover appearing mid-update keeps the card's pending state and error.
 */
export function UsageLimitRecovery(props: {
  readonly thread: EnvironmentThreadShell;
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
}) {
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ?? NO_PROVIDERS;
  return <UsageLimitRecoveryCard {...props} providers={providers} />;
}
