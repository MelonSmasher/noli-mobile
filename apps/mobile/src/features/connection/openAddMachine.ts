import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";

/**
 * Every "add an environment" entry point leads here: Home's empty state, Settings › Noli Mesh, the
 * Environments sheet, a new task and a new project. Machines are added by pairing over Noli Mesh
 * (section 7 of .noli-port/PORT-PLAN.md); the flow closes back to where it was opened.
 */
export function openAddMachine(): void {
  whenRootNavigationReady(() => rootNavigationRef.navigate("MeshPairing"));
}

/**
 * Pairs a machine that refused this phone again, from its row: the pairing sheet starts with that
 * machine once it is online. Its pin is replaced; what this phone keeps of it stays.
 */
export function openPairAgain(instanceId: string): void {
  whenRootNavigationReady(() => rootNavigationRef.navigate("MeshPairing", { again: instanceId }));
}
