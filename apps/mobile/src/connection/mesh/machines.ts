import { environmentCatalog } from "../catalog";

/**
 * The user's Forget and enable switch for a paired machine. The registry neither removes a platform
 * registration nor saves its switch, so the follower keeps both and reflects them in its next
 * snapshot, and Forget first counts the unsent work it deletes (section 5.2 of PORT-PLAN.md).
 */
export const forgetMachine = environmentCatalog.remove;
export const setMachineEnabled = environmentCatalog.setEnabled;
