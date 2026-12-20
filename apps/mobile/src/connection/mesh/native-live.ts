import { AppState } from "react-native";

import {
  DESCRIPTOR_PATH,
  NoliMesh,
  NoliMeshMachines,
  SESSION_PATH,
  UPDATE_PATH,
} from "../../../modules/noli-mesh";
import { whenLegacyWipeDone } from "../../lib/storageGate";
import { afterWipe } from "./after-wipe";
import type { MeshNative } from "./follower";
import { untilPairingSettles } from "./pairing-settled";

/**
 * Settles once the app is active or inactive (in front), and only then. Until the module observes
 * the app (at its first start or bind), its lifecycle reads as foreground: a cold start in the
 * background must not take that for one, or it would open the node there.
 */
const inFront = (state: string | null | undefined) => state === "active" || state === "inactive";
const outOfBackground = () =>
  new Promise<void>((resolve) => {
    if (inFront(AppState.currentState)) return resolve();
    const subscription = AppState.addEventListener("change", (state) => {
      if (!inFront(state)) return;
      subscription.remove();
      resolve();
    });
  });

/** The follower's view of the native Mesh module. */
export const liveMeshNative: MeshNative = {
  // Every open of the node, the pairing screens' included, waits for the 0.1.x wipe.
  start: afterWipe(whenLegacyWipeDone, () => NoliMesh.start()),
  forget: (instanceId) => NoliMesh.forget(instanceId),
  pairConfirm: (requestId) => NoliMesh.pairConfirm(requestId),
  pairingSettled: (requestId, signal) => untilPairingSettles(requestId, NoliMesh, signal),
  identity: () => NoliMesh.status().then((status) => status.instance_id),
  enabled: () => NoliMesh.status().then((status) => status.enabled),
  onPairedMachines: (listener, onClosed) =>
    NoliMesh.subscribe(
      (snapshot) =>
        listener(
          snapshot.status.servers.map((server) => ({
            instanceId: server.instance_id,
            name: server.name,
          })),
          snapshot.status.enabled,
        ),
      (error) => {
        if (error.code === "not_started" || error.code === "handle") onClosed();
      },
    ),
  bind: (instanceId) => NoliMeshMachines.bind(instanceId),
  setForwarding: (instanceId, forwarding) => NoliMeshMachines.setForwarding(instanceId, forwarding),
  lifecycle: () => outOfBackground().then(() => NoliMeshMachines.lifecycle()),
  onLifecycle: (listener) => NoliMeshMachines.onLifecycle(listener),
  onMachineChanged: (listener) => NoliMeshMachines.onMachineChanged(listener),
  waitReady: (instanceId, timeoutMs) => NoliMeshMachines.waitReady(instanceId, timeoutMs),
  session: (instanceId, body) =>
    NoliMeshMachines.exchange(instanceId, { method: "POST", path: SESSION_PATH, body }),
  descriptor: (instanceId) =>
    NoliMeshMachines.exchange(instanceId, { method: "GET", path: DESCRIPTOR_PATH }),
  enable: () => NoliMesh.enable(),
  disconnect: () => NoliMesh.disconnect(),
  reset: () => NoliMesh.reset(),
  acknowledgeStateReset: () => NoliMesh.acknowledgeStateReset(),
  presence: () =>
    NoliMesh.status().then((status) => ({
      paired: status.servers.map((server) => server.instance_id),
      online: status.peers.filter((peer) => peer.online).map((peer) => peer.instance_id),
    })),
};

/** A paired server's own update status and request, over the same unforwarded exchange. */
export const liveServerUpdate = {
  status: (instanceId: string) =>
    NoliMeshMachines.exchange(instanceId, { method: "GET", path: UPDATE_PATH }),
  request: (instanceId: string) =>
    NoliMeshMachines.exchange(instanceId, { method: "POST", path: UPDATE_PATH }),
};
