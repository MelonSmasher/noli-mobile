import * as WebBrowser from "expo-web-browser";
import { createContext, useContext } from "react";

import {
  type MachinesSnapshot,
  type NetworkAvailability,
  type NodeStatus,
  NoliClient,
  NoliRuntime,
  type StatusSnapshot,
} from "../../../modules/noli-runtime";
import { type CameraAccess, requestCameraAccess } from "../../../modules/noli-qr-scanner";

/**
 * Everything onboarding, pairing and recovery ask of the phone: the mesh
 * node (modules/noli-runtime), the Rust client facade's machine list, the
 * system browser for Tailscale sign-in, the camera for a pairing code
 * (modules/noli-qr-scanner), and the local data the phone keeps
 * per server. Screens take it from context, so tests drive every state
 * through a fake and the production port stays one object.
 */
export interface MeshPort {
  /** Opens the node once per process; rejects with the reason it can't (keys, state, ABI). */
  start(): Promise<void>;
  enable(): Promise<void>;
  /** A fresh interactive sign-in; only valid while the node needs one. */
  login(): Promise<void>;
  disconnect(): Promise<void>;
  /** One bounded probe of tailnet peers (paired first); results arrive in status `peers`. */
  discover(): Promise<void>;
  pairStart(peerId: string): Promise<void>;
  pairConfirm(requestId: string): Promise<void>;
  /** `pair_reject` for this phone's own outgoing pairing: nothing is granted. */
  pairCancel(requestId: string): Promise<void>;
  /** Removes this phone's pin for the server; its grant on the server stays. */
  forget(instanceId: string): Promise<void>;
  /** Log out and reset: new identity, no pairings or enrolment. */
  reset(): Promise<void>;
  acknowledgeStateReset(): Promise<void>;
  discardProtectedState(): Promise<void>;
  /** The node's status read now, not the newest streamed snapshot. */
  status(): Promise<NodeStatus>;
  /** The device network as the platform last reported it. */
  network(): Promise<NetworkAvailability>;
  /**
   * Opens a Tailscale sign-in link in the system browser (SFSafariViewController
   * on iOS, a Custom Tab on Android); resolves when the user comes back. There
   * is no callback: the status stream reports what sign-in changed.
   */
  openSignIn(url: string): Promise<void>;
  /**
   * Camera access for scanning a pairing code; prompts only if the user
   * hasn't answered yet. Called when the user taps Scan, never before.
   */
  requestCameraAccess(): Promise<CameraAccess>;
  subscribeStatus(onChange: () => void, onError?: () => void): () => void;
  latestStatus(): StatusSnapshot | null;
  subscribeMachines(onChange: () => void): () => void;
  latestMachines(): MachinesSnapshot | null;
}

/** The production port: the native runtime, the facade and the system browser. */
export const NATIVE_PORT: MeshPort = {
  start: async () => {
    await NoliRuntime.start();
  },
  enable: () => NoliRuntime.enable(),
  login: () => NoliRuntime.login(),
  disconnect: () => NoliRuntime.disconnect(),
  discover: () => NoliClient.discover(),
  pairStart: async (peerId) => {
    await NoliClient.pairStart(peerId);
  },
  pairConfirm: (requestId) => NoliClient.pairConfirm(requestId),
  pairCancel: (requestId) => NoliClient.pairCancel(requestId),
  forget: (instanceId) => NoliRuntime.forget(instanceId),
  reset: () => NoliRuntime.reset(),
  acknowledgeStateReset: () => NoliRuntime.acknowledgeStateReset(),
  discardProtectedState: () => NoliRuntime.discardProtectedState(),
  status: () => NoliRuntime.status(),
  network: async () => (await NoliRuntime.diagnostics()).network,
  openSignIn: async (url) => {
    await WebBrowser.openBrowserAsync(url, {
      // Shared cookies keep sign-in one tap when the browser is already signed in.
      createTask: false,
      showInRecents: true,
    });
  },
  requestCameraAccess,
  subscribeStatus: (onChange, onError) => NoliRuntime.subscribe(onChange, onError),
  latestStatus: () => NoliRuntime.latest(),
  subscribeMachines: (onChange) => NoliClient.subscribeMachines(onChange),
  latestMachines: () => NoliClient.latestMachines(),
};

const PortContext = createContext<MeshPort>(NATIVE_PORT);

/** Replaces the port below it (tests, render baselines). */
export const MeshPortProvider = PortContext.Provider;

export function useMeshPort(): MeshPort {
  return useContext(PortContext);
}
