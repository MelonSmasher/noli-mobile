import { useState } from "react";
import { Image, Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { NoliIcon } from "../../../brand";
import { AppText } from "../../../ui/AppText";
import { Button } from "../../../ui/Button";
import { Icon } from "../../../ui/Icon";
import { Touchable } from "../../../ui/Touchable";
import { SPACE, TOUCH_TARGET } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import {
  ATTACHMENT_MAX_BYTES,
  downloadKey,
  downloads,
  useDownload,
  type DownloadedFile,
} from "../attachments";
import { useConversationEnvironment, type AttachmentBody } from "../conversation-context";
import { formatSize } from "./format";

/** Largest image previewed in the app; bigger ones are shared instead. */
export const PREVIEW_MAX_BYTES = 20 * 1024 * 1024;

/** Shown when the private store no longer has a downloaded file. */
export const MISSING_DOWNLOAD =
  "The downloaded copy is no longer on this device. Download it again.";

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/**
 * A file the agent returned (desktop AttachmentCard.svelte): name, size,
 * caption, then Download with progress and Cancel, then Preview (images) and
 * Share (the OS share sheet saves it to Files, AirDrop, …). The download runs
 * outside the row, so scrolling away never ends it.
 */
export function AttachmentCard({ body }: { readonly body: AttachmentBody }) {
  const { colors } = useTheme();
  const { machineId, attachments } = useConversationEnvironment();
  const key = downloadKey(machineId, body.attachment_id);
  const download = useDownload(key);
  const [preview, setPreview] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const tooLarge = body.size > ATTACHMENT_MAX_BYTES;
  const image =
    download.state === "done" &&
    download.file.mimeType.startsWith("image/") &&
    body.size <= PREVIEW_MAX_BYTES;

  // The bounded store can evict a downloaded file; the card then starts over at Download.
  const missing = (file: DownloadedFile) => {
    downloads.forget(key, file);
    setNotice(MISSING_DOWNLOAD);
  };
  const open = async (file: DownloadedFile) => {
    if (!attachments) return;
    setNotice(null);
    try {
      const bytes = await attachments.read(file);
      if (!bytes) missing(file);
      else setPreview(`data:${file.mimeType};base64,${base64(bytes)}`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  };
  const share = async (file: DownloadedFile) => {
    if (!attachments) return;
    setNotice(null);
    try {
      if (!(await attachments.share(file, body.name))) missing(file);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <View
      style={[styles.card, { borderColor: colors.border, backgroundColor: colors.card }]}
      accessibilityLabel={`Attachment: ${body.name}, ${formatSize(body.size)}`}
      testID={`attachment.${body.attachment_id}`}
    >
      <View style={styles.head}>
        <NoliIcon name="hard-drive" size={20} color={colors.muted} />
        <View style={styles.info}>
          <AppText variant="footnote" weight="semibold" numberOfLines={2}>
            {body.name}
          </AppText>
          <AppText
            variant="caption"
            tone="muted"
            accessibilityLabel={`${body.size.toLocaleString()} bytes`}
          >
            {formatSize(body.size)}
          </AppText>
          {body.caption ? (
            <AppText variant="footnote" tone="text2" selectable>
              {body.caption}
            </AppText>
          ) : null}
        </View>
      </View>
      {tooLarge ? (
        <AppText variant="caption" tone="muted">
          Larger than 100 MiB; open it on the machine.
        </AppText>
      ) : !attachments ? (
        <AppText variant="caption" tone="muted">
          Connect to this machine to download the file.
        </AppText>
      ) : download.state === "downloading" ? (
        <View
          style={styles.progress}
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: body.size, now: download.received }}
        >
          <View style={[styles.track, { backgroundColor: colors.groupedSection }]}>
            <View
              style={[
                styles.fill,
                {
                  backgroundColor: colors.accent,
                  width: `${Math.min(100, (download.received / Math.max(1, body.size)) * 100)}%`,
                },
              ]}
            />
          </View>
          <AppText variant="caption" tone="muted">
            {`${formatSize(download.received)} of ${formatSize(body.size)}`}
          </AppText>
          <Button
            label="Cancel"
            tone="neutral"
            onPress={() => downloads.cancel(key)}
            testID={`attachment.${body.attachment_id}.cancel`}
          />
        </View>
      ) : download.state === "done" ? (
        <View style={styles.actions}>
          {image ? (
            <Button label="Preview" tone="neutral" onPress={() => void open(download.file)} />
          ) : null}
          <Button
            label="Share"
            tone="neutral"
            onPress={() => void share(download.file)}
            testID={`attachment.${body.attachment_id}.share`}
          />
        </View>
      ) : (
        <View style={styles.actions}>
          {download.state === "failed" ? (
            <AppText variant="caption" tone="bad" accessibilityRole="alert" style={styles.flex}>
              {download.error}
            </AppText>
          ) : null}
          <Button
            label={download.state === "failed" ? "Try again" : "Download"}
            tone="neutral"
            onPress={() => downloads.start(key, body, attachments.fetch)}
            testID={`attachment.${body.attachment_id}.download`}
          />
        </View>
      )}
      {notice ? (
        <AppText variant="caption" tone="bad" accessibilityRole="alert">
          {notice}
        </AppText>
      ) : null}
      {preview ? (
        <ImagePreview uri={preview} name={body.name} onClose={() => setPreview(null)} />
      ) : null}
    </View>
  );
}

/** A full-screen image viewer over the thread; the image never leaves the device. */
export function ImagePreview({
  uri,
  name,
  onClose,
}: {
  readonly uri: string;
  readonly name: string;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  return (
    <Modal
      visible
      animationType="fade"
      onRequestClose={onClose}
      supportedOrientations={["portrait"]}
    >
      <View
        style={[
          styles.viewer,
          { backgroundColor: colors.screen, paddingTop: insets.top, paddingBottom: insets.bottom },
        ]}
        accessibilityViewIsModal
      >
        <View style={styles.viewerBar}>
          <AppText variant="footnote" numberOfLines={1} style={styles.flex}>
            {name}
          </AppText>
          <Touchable
            accessibilityRole="button"
            accessibilityLabel="Close image preview"
            onPress={onClose}
            style={styles.close}
          >
            <Icon name="close" color={colors.text} />
          </Touchable>
        </View>
        <Pressable
          style={styles.flex}
          onPress={onClose}
          accessibilityLabel={name}
          accessibilityRole="image"
        >
          <Image
            source={{ uri }}
            style={styles.flex}
            resizeMode="contain"
            accessibilityIgnoresInvertColors
          />
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: SPACE.sm,
    gap: SPACE.sm,
  },
  head: { flexDirection: "row", gap: SPACE.sm },
  info: { flex: 1, gap: 2 },
  flex: { flex: 1 },
  progress: { gap: SPACE.xs },
  track: { height: 4, borderRadius: 2, overflow: "hidden" },
  fill: { height: 4 },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    justifyContent: "flex-end",
  },
  viewer: { flex: 1 },
  viewerBar: { flexDirection: "row", alignItems: "center", paddingLeft: SPACE.md },
  close: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    alignItems: "center",
    justifyContent: "center",
  },
});
