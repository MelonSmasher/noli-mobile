import { VoiceTranscriptionDestination } from "@noli/contracts";
import * as Schema from "effect/Schema";
import * as SecureStore from "expo-secure-store";

import { protectedDocuments } from "../../persistence/protected-documents";
import { whenStorageReady } from "../../lib/storageGate";

const key = "noli.voice.audio-grant.v1";
const deviceOnly = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
// Both stores must name the same grant; clearing either one revokes it on the next launch. The
// marker is a document in the client database, so it goes with the app's data, unlike the Keychain.
const MARKER_DOCUMENT = "voice-audio-grant-id";
const marker = {
  textSync: () => protectedDocuments().readSync(MARKER_DOCUMENT) ?? "",
  writeSync: (id: string) => protectedDocuments().writeSync(MARKER_DOCUMENT, id),
};
const Grant = Schema.Struct({
  id: Schema.NonEmptyString,
  destination: VoiceTranscriptionDestination,
});
export type VoiceGrant = typeof Grant.Type;
const decodeGrant = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.NullOr(Grant)));

export async function readVoiceGrant() {
  await whenStorageReady();
  try {
    const raw = await SecureStore.getItemAsync(key, deviceOnly);
    const grant = raw ? decodeGrant(raw) : null;
    return grant && marker.textSync() === grant.id ? grant : null;
  } catch {
    return null;
  }
}

export function writeVoiceGrant(grant: VoiceGrant | null) {
  try {
    marker.writeSync(grant?.id ?? "");
  } catch (cause) {
    SecureStore.setItem(key, "null", deviceOnly);
    if (grant) throw cause;
    return;
  }
  try {
    SecureStore.setItem(key, JSON.stringify(grant), deviceOnly);
  } catch (cause) {
    if (grant) throw cause;
  }
}
