import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";

/**
 * Every "add an environment" entry point leads here: Home's empty state, Settings › Noli Mesh, the
 * Environments sheet, a new task and a new project. Machines are added by pairing over Noli Mesh
 * (section 7 of .noli-port/PORT-PLAN.md); the flow closes back to where it was opened.
 */
export function openAddMachine(): void {
  whenRootNavigationReady(() => rootNavigationRef.navigate("MeshPairing"));
}
