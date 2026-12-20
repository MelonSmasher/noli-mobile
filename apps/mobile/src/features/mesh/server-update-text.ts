import { meshUpdateRunning } from "@noli/contracts";
import { msg } from "gt-react-native";

import type { ServerUpdateView } from "../../connection/mesh/server-update";
import { m, type MessageResolver } from "../../i18n/messages";

/**
 * What a paired server's own update looks like from here, under its version skew, or null when
 * there is nothing to add. Worded as the desktop's `MeshServerUpdateText`.
 */
export function serverUpdateText(
  view: ServerUpdateView,
  resolve: MessageResolver = m,
): string | null {
  if (view._tag === "notAllowed") return null;
  if (view._tag === "unanswered") {
    // Offline and the rest show on the row already.
    return view.code === "denied"
      ? resolve(msg("That machine no longer accepts this device."))
      : null;
  }
  const status = view.status;
  const { attempt, offer } = status;
  if (attempt !== undefined) {
    if (meshUpdateRunning(status)) {
      return resolve(msg`Updating to Noli ${{ version: attempt.to }}…`);
    }
    // `failed` ended before anything was switched, so updating again is fine.
    return attempt.phase === "failed" && status.canUpdate && offer !== undefined
      ? resolve(
          msg`The update to Noli ${{ version: attempt.to }} did not finish. Update again, or run ${{ command: "noli update" }} on that machine to see why.`,
        )
      : resolve(
          msg`The update to Noli ${{ version: attempt.to }} did not finish. Run ${{ command: "noli update" }} on that machine to see why.`,
        );
  }
  // Without a newer version there is nothing to update, so why it can't is beside the point.
  if (offer === undefined) return null;
  if (!status.canUpdate) {
    switch (status.reason) {
      case "desktop":
        return resolve(msg("Update the desktop app on that machine."));
      case "not_installed":
        return resolve(msg("It was not installed with install.sh. Update it on that machine."));
      case "package_manager":
        return resolve(
          msg(
            "It was installed from the .deb package. Install the newer .deb on that machine, then restart its service.",
          ),
        );
      case "no_service":
        return resolve(
          msg(
            "It does not run as a service, so it cannot restart itself. Update it on that machine.",
          ),
        );
      default:
        return resolve(msg("It cannot update itself from here."));
    }
  }
  return resolve(msg`Noli ${{ version: offer.version }} is available.`);
}
