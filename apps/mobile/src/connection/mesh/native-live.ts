import {
  DESCRIPTOR_PATH,
  NoliMesh,
  NoliMeshMachines,
  SESSION_PATH,
} from "../../../modules/noli-mesh";
import type { MeshNative } from "./follower";

/** The follower's view of the native Mesh module. */
export const liveMeshNative: MeshNative = {
  start: () => NoliMesh.start(),
  forget: (instanceId) => NoliMesh.forget(instanceId),
  onPairedMachines: (listener) =>
    NoliMesh.subscribe((snapshot) =>
      listener(
        snapshot.status.servers.map((server) => ({
          instanceId: server.instance_id,
          name: server.name,
        })),
      ),
    ),
  bind: (instanceId) => NoliMeshMachines.bind(instanceId),
  setForwarding: (instanceId, forwarding) => NoliMeshMachines.setForwarding(instanceId, forwarding),
  lifecycle: () => NoliMeshMachines.lifecycle(),
  onLifecycle: (listener) => NoliMeshMachines.onLifecycle(listener),
  onMachineChanged: (listener) => NoliMeshMachines.onMachineChanged(listener),
  waitReady: (instanceId, timeoutMs) => NoliMeshMachines.waitReady(instanceId, timeoutMs),
  session: (instanceId, body) =>
    NoliMeshMachines.exchange(instanceId, { method: "POST", path: SESSION_PATH, body }),
  descriptor: (instanceId) =>
    NoliMeshMachines.exchange(instanceId, { method: "GET", path: DESCRIPTOR_PATH }),
};
