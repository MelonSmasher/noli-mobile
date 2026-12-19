import { createDockerEnvironmentAtoms } from "@noli/client-runtime/state/docker";

import { connectionAtomRuntime } from "../connection/runtime";

/** One machine's Docker, as the desktop's: here only the answers to Docker approvals. */
export const dockerEnvironment = createDockerEnvironmentAtoms(connectionAtomRuntime);
