import type { ImageAttachment } from "@melonsmasher/noli-contracts";
import { imageUrl } from "@melonsmasher/noli-presentation/composer";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Image, ScrollView, StyleSheet, View } from "react-native";

import { encodeBase64 } from "./base64";

import { AppText } from "../../../ui/AppText";
import { ContextMenu } from "../../../ui/ContextMenu";
import { RADII, SPACE } from "../../../ui/metrics";
import { makeStyles, useTheme } from "../../../ui/theme";
import { ComposerButton } from "../controls";
import { ComposerIcon } from "../icons";
import type { ComposerAttachment, ComposerPort } from "../port";
import { readImageDimensions } from "./dimensions";
import type { AttachSource } from "./pick";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

interface Thumb {
  readonly uri: string;
  readonly width: number | null;
  readonly height: number | null;
}

/**
 * Thumbnails decoded once per attachment id. The stored files are sealed on
 * disk, so the preview is a data: URI of the decrypted bytes.
 */
const thumbs = new Map<number, Thumb>();

function thumbFor(mimeType: string, bytes: Uint8Array): Thumb {
  const size = readImageDimensions(bytes);
  return {
    uri: imageUrl({ name: "", mime_type: mimeType, data: encodeBase64(bytes) }),
    width: size?.width ?? null,
    height: size?.height ?? null,
  };
}

function useThumb(port: ComposerPort, record: ComposerAttachment): Thumb | null {
  const [loaded, setLoaded] = useState<{ id: number; thumb: Thumb } | null>(null);
  const read = useRef(port.readAttachment);
  useLayoutEffect(() => {
    read.current = port.readAttachment;
  });
  const cached = thumbs.get(record.id) ?? null;
  useEffect(() => {
    if (thumbs.has(record.id)) return;
    let cancelled = false;
    void read.current(record.id).then((bytes) => {
      if (!bytes) return;
      const made = thumbFor(record.mimeType, bytes);
      thumbs.set(record.id, made);
      if (!cancelled) setLoaded({ id: record.id, thumb: made });
    });
    return () => {
      cancelled = true;
    };
  }, [record.id, record.mimeType]);
  return cached ?? (loaded?.id === record.id ? loaded.thumb : null);
}

function Tile({
  name,
  bytes,
  thumb,
  disabled,
  onRemove,
}: {
  readonly name: string;
  readonly bytes: number;
  readonly thumb: Thumb | null;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) {
  const styles = useStyles();
  const size = thumb?.width && thumb.height ? ` · ${thumb.width}×${thumb.height}` : "";
  return (
    <View
      style={styles.tile}
      accessible
      accessibilityLabel={`${name}, ${formatBytes(bytes)}${size}`}
    >
      {thumb ? (
        <Image source={{ uri: thumb.uri }} style={styles.image} />
      ) : (
        <View style={[styles.image, styles.placeholder]} />
      )}
      <AppText variant="micro" tone="muted" numberOfLines={1} style={styles.meta}>
        {formatBytes(bytes)}
        {size}
      </AppText>
      <View style={styles.remove}>
        <ComposerButton
          icon="close"
          compact
          accessibilityLabel={`Remove ${name}`}
          disabled={disabled}
          onPress={onRemove}
        />
      </View>
    </View>
  );
}

function DraftTile({
  port,
  record,
  disabled,
}: {
  readonly port: ComposerPort;
  readonly record: ComposerAttachment;
  readonly disabled: boolean;
}) {
  const thumb = useThumb(port, record);
  return (
    <Tile
      name={record.name}
      bytes={record.bytes}
      thumb={thumb}
      disabled={disabled}
      onRemove={() => port.removeAttachment(record.id)}
    />
  );
}

export interface AttachmentStripProps {
  readonly port: ComposerPort;
  /** Images of the queued message being edited; `null` shows the draft's files. */
  readonly editImages: readonly ImageAttachment[] | null;
  readonly onEditImages: (images: readonly ImageAttachment[]) => void;
  readonly disabled: boolean;
}

/** Attached images with size and dimensions, shown before send (desktop `.attachments`). */
export function AttachmentStrip({
  port,
  editImages,
  onEditImages,
  disabled,
}: AttachmentStripProps) {
  const styles = useStyles();
  const records = editImages
    ? []
    : (port.draft?.attachments ?? []).flatMap((id) => {
        const record = port.attachments.get(id);
        return record ? [record] : [];
      });
  if (!records.length && !editImages?.length) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.strip}
      accessibilityLabel="Attached images"
      testID="composer.attachments"
    >
      {records.map((record) => (
        <DraftTile key={record.id} port={port} record={record} disabled={disabled} />
      ))}
      {editImages?.map((image, index) => {
        const bytes =
          Math.floor((image.data.length * 3) / 4) -
          (image.data.endsWith("==") ? 2 : image.data.endsWith("=") ? 1 : 0);
        return (
          <Tile
            key={`${index}:${image.name}`}
            name={image.name}
            bytes={bytes}
            thumb={{ uri: imageUrl(image), width: null, height: null }}
            disabled={disabled}
            onRemove={() => onEditImages(editImages.filter((_, at) => at !== index))}
          />
        );
      })}
    </ScrollView>
  );
}

const MENU: readonly { id: AttachSource; title: string }[] = [
  { id: "library", title: "Photo library" },
  { id: "camera", title: "Camera" },
  { id: "documents", title: "Files" },
  { id: "paste", title: "Paste image" },
];

/** The paperclip: photo library, camera, files or the clipboard. */
export function AttachMenu({
  busy,
  disabled,
  onPick,
}: {
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onPick: (source: AttachSource) => void;
}) {
  if (disabled || busy)
    return (
      <ComposerButton
        icon="attach"
        accessibilityLabel={busy ? "Reading files…" : "Attach files"}
        disabled
        busy={busy}
        onPress={() => undefined}
        testID="composer.attach"
      />
    );
  return (
    <ContextMenu
      trigger="press"
      title="Attach"
      items={MENU}
      onSelect={onPick}
      testID="composer.attach"
    >
      <AttachIcon />
    </ContextMenu>
  );
}

/** The menu's trigger face; the native menu view handles the press. */
function AttachIcon() {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <View
      style={styles.attach}
      accessible
      accessibilityRole="button"
      accessibilityLabel="Attach files"
    >
      <View style={styles.attachFace}>
        <ComposerIcon name="attach" color={colors.text2} size={18} />
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    strip: { gap: SPACE.xs, paddingHorizontal: SPACE.sm, paddingTop: SPACE.sm },
    tile: { width: 88, gap: 2 },
    image: {
      width: 88,
      height: 72,
      borderRadius: RADII.input,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    placeholder: { backgroundColor: colors.card },
    meta: { textAlign: "center" },
    remove: { position: "absolute", top: -10, right: -10 },
    attach: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
    attachFace: {
      width: 34,
      height: 34,
      borderRadius: RADII.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder,
      backgroundColor: colors.card,
      alignItems: "center",
      justifyContent: "center",
    },
  }),
);
