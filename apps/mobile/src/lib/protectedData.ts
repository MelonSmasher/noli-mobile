import { AppState } from "react-native";

import { noliStorage } from "../../modules/noli-storage";

/**
 * Settles the next time protected data is readable: at once when it is now, otherwise on the
 * native unlock event. A return to the foreground asks the native check again, in case an event
 * was missed; the app's state alone proves nothing.
 */
export function waitForProtectedData(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const storage = noliStorage();
    let done = false;
    const subscriptions: Array<{ remove(): void }> = [];
    const settle = (outcome: () => void) => {
      if (done) return;
      done = true;
      for (const subscription of subscriptions) subscription.remove();
      outcome();
    };
    const finish = () => settle(resolve);
    // An abort stops waiting and removes the listeners.
    if (signal) {
      const abort = () => settle(() => reject(signal.reason));
      if (signal.aborted) return abort();
      signal.addEventListener("abort", abort, { once: true });
      subscriptions.push({ remove: () => signal.removeEventListener("abort", abort) });
    }
    const check = () => {
      // A failed check, even a synchronous throw, does not establish readiness; the event still can.
      Promise.resolve()
        .then(() => storage.isProtectedDataAvailable())
        .then(
          (available) => {
            if (available) finish();
          },
          () => {},
        );
    };
    subscriptions.push(
      storage.addListener("protectedDataAvailable", finish),
      AppState.addEventListener("change", (state) => {
        if (state === "active") check();
      }),
    );
    check();
  });
}

let protectedDataAvailable: Promise<void> | undefined;

/**
 * Settles once protected data has been readable this launch. Later device locks do not reset it:
 * the app's storage uses file protection and Keychain classes that stay readable after the first
 * unlock.
 */
export function whenProtectedDataAvailable(): Promise<void> {
  protectedDataAvailable ??= waitForProtectedData();
  return protectedDataAvailable;
}
