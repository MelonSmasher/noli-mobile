import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import { NOLI_WEB_VIEW, WebViewSession } from "../lib/webViewSession";

import { FilePreviewLoading, FilePreviewNotice } from "../features/files/FilePreviewFeedback";
import { webViewDecelerationRate } from "../lib/webViewDecelerationRate";

export interface PdfPreviewProps {
  readonly uri: string;
  /** Mints a fresh URL for Retry, since a reconnect can move the environment to a new address. */
  readonly refreshUri?: () => Promise<string | null>;
}

export function PdfPreview(props: PdfPreviewProps) {
  const gt = useGT();
  const [error, setError] = useState<string | null>(null);
  return (
    <View className="flex-1 bg-card">
      {error ? <FilePreviewNotice title={gt`Could not load PDF`}>{error}</FilePreviewNotice> : null}
      <WebViewSession>
        <WebView
          {...NOLI_WEB_VIEW}
          domStorageEnabled={false}
          // No picture in picture: Noli Mesh suspends in the background (section 3.3).
          allowsPictureInPictureMediaPlayback={false}
          // No link previews: a long press would load the page before any tap.
          allowsLinkPreview={false}
          source={{ uri: props.uri }}
          originWhitelist={["*"]}
          automaticallyAdjustContentInsets={false}
          decelerationRate={webViewDecelerationRate}
          contentInsetAdjustmentBehavior="never"
          startInLoadingState
          onError={(event) =>
            setError(event.nativeEvent.description || gt`The PDF could not be loaded.`)
          }
          onHttpError={(event) =>
            setError(gt`The server returned HTTP ${{ statusCode: event.nativeEvent.statusCode }}.`)
          }
          renderLoading={() => (
            <FilePreviewLoading message={gt`Loading PDF...`} background="card" />
          )}
          style={{ flex: 1, backgroundColor: "transparent" }}
        />
      </WebViewSession>
    </View>
  );
}
