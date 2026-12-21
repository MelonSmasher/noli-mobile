import { useGT } from "gt-react-native";

import { tryOpenWebLink } from "../lib/openExternalUrl";
import { thirdPartyMediaUrl } from "../lib/thirdPartyMedia";
import { AppText as Text } from "./ui/AppText";

/** An image from a host other than a paired machine: its link, opened in the browser on tap. */
export function ThirdPartyImageLink(props: { readonly uri: string; readonly alt: string | null }) {
  const gt = useGT();
  const url = thirdPartyMediaUrl(props.uri);
  if (url === null) return null;
  const host = url.hostname;
  return (
    <Text
      accessibilityRole="link"
      accessibilityHint={gt`Opens in your browser`}
      className="text-md-link"
      onPress={() => void tryOpenWebLink(url.toString(), "markdown-link")}
    >
      {props.alt?.trim()
        ? gt`Image: ${{ alt: props.alt.trim() }} (${{ host }})`
        : gt`Image on ${{ host }}`}
    </Text>
  );
}
