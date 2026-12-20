import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";

/**
 * Opens an environment's localhost page on this device. The preview tunnel is off in this version
 * (decision 11 of .noli-port/PORT-PLAN.md), so the page is not opened and the user is told why.
 */
export function useOpenLocalPreview() {
  const gt = useGT();
  return (
    _source: { readonly environmentId: string; readonly threadId: string },
    _url: string,
  ): "unavailable" => {
    Dialog.alert(
      gt`Local previews are unavailable`,
      gt`This version of Noli cannot open a machine's local pages on this device yet.`,
    );
    return "unavailable";
  };
}
