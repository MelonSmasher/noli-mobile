import { createDockerEnvironmentAtoms } from "@noli/client-runtime/state/docker";

import { connectionAtomRuntime } from "../connection/runtime";

/**
 * One machine's Docker, as the desktop's: here the answers to Docker approvals, and a thread's
 * lane in its Background work sheet.
 */
export const dockerEnvironment = createDockerEnvironmentAtoms(connectionAtomRuntime);
