import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@noli/client-runtime/state/shell";
import type { EnvironmentId, ServerProvider } from "@noli/contracts";

import { serverEnvironment } from "../../state/server";
import { standingRollover } from "./turn-rows";
import { UsageLimitRecoveryCard } from "./UsageLimitRecoveryCard";

type Props = {
  readonly thread: EnvironmentThreadShell;
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
};

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];

/** The usage-limit card; providers are read only to name where a standing rollover continues. */
export function UsageLimitRecovery(props: Props) {
  return standingRollover(props.thread) === null ? (
    <UsageLimitRecoveryCard {...props} />
  ) : (
    <RolloverRecovery {...props} />
  );
}

function RolloverRecovery(props: Props) {
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ?? NO_PROVIDERS;
  return <UsageLimitRecoveryCard {...props} providers={providers} />;
}
