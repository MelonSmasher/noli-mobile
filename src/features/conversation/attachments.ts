import { useCallback, useSyncExternalStore } from "react";

import type { AttachmentBody } from "./conversation-context";

/** Largest agent-returned file the server serves (noli-server attachments.rs: 100 MiB). */
export const ATTACHMENT_MAX_BYTES = 100 * 1024 * 1024;

/** A downloaded file in the app's private attachment store (sealed at rest). */
export interface DownloadedFile {
  readonly recordId: number;
  readonly mimeType: string;
}

/**
 * What the data layer does for attachment cards. Files never leave the
 * paired transport or the private store except through `share`, which hands
 * the OS share sheet a temporary plaintext copy and removes it afterwards.
 */
export interface AttachmentActions {
  /** Downloads one attachment (`attachments.read`, 256 KiB chunks, ≤ 100 MiB). */
  fetch(
    body: AttachmentBody,
    options: { onProgress: (received: number) => void; signal: AbortSignal },
  ): Promise<DownloadedFile>;
  /** The file's bytes, for an in-app image preview; null once the store no longer has them. */
  read(file: DownloadedFile): Promise<Uint8Array | null>;
  /**
   * Opens the OS share sheet (save to Files, AirDrop, …) for the file. False
   * when the store no longer has it (evicted, or the cache was cleared).
   */
  share(file: DownloadedFile, name: string): Promise<boolean>;
}

export type AttachmentFetcher = AttachmentActions["fetch"];

export type DownloadState =
  | { readonly state: "idle" }
  | { readonly state: "downloading"; readonly received: number }
  | { readonly state: "done"; readonly file: DownloadedFile }
  | { readonly state: "failed"; readonly error: string };

const IDLE: DownloadState = { state: "idle" };

/**
 * Attachment downloads, outside any row: scrolling a card out of the window
 * unmounts it but never ends its download, and the card scrolled back in
 * shows the same progress (the reason desktop holds such rows mounted).
 */
export class AttachmentDownloads {
  readonly #states = new Map<string, DownloadState>();
  readonly #aborts = new Map<string, AbortController>();
  readonly #listeners = new Set<() => void>();

  state(key: string): DownloadState {
    return this.#states.get(key) ?? IDLE;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #set(key: string, state: DownloadState) {
    this.#states.set(key, state);
    for (const listener of this.#listeners) listener();
  }

  /** Starts a download unless one is running or done. */
  start(key: string, body: AttachmentBody, fetch: AttachmentFetcher): void {
    const current = this.state(key).state;
    if (current === "downloading" || current === "done") return;
    if (body.size > ATTACHMENT_MAX_BYTES) {
      this.#set(key, { state: "failed", error: "This file is larger than 100 MiB." });
      return;
    }
    const abort = new AbortController();
    this.#aborts.set(key, abort);
    this.#set(key, { state: "downloading", received: 0 });
    fetch(body, {
      signal: abort.signal,
      onProgress: (received) => {
        if (!abort.signal.aborted) this.#set(key, { state: "downloading", received });
      },
    }).then(
      (file) => {
        this.#aborts.delete(key);
        if (!abort.signal.aborted) this.#set(key, { state: "done", file });
      },
      (error: unknown) => {
        this.#aborts.delete(key);
        if (!abort.signal.aborted)
          this.#set(key, {
            state: "failed",
            error: error instanceof Error ? error.message : String(error),
          });
      },
    );
  }

  /** Stops a running download; the card returns to its idle state. */
  cancel(key: string): void {
    this.#aborts.get(key)?.abort();
    this.#aborts.delete(key);
    this.#set(key, IDLE);
  }

  /**
   * The stored copy of a finished download is gone (the bounded store
   * evicted it, or the cache was cleared): the card offers Download again.
   * A newer download of the same attachment is left alone.
   */
  forget(key: string, file: DownloadedFile): void {
    const current = this.state(key);
    if (current.state === "done" && current.file.recordId === file.recordId) this.#set(key, IDLE);
  }

  /** Cancels everything (the conversation closed or its pairing was forgotten). */
  cancelAll(): void {
    for (const abort of this.#aborts.values()) abort.abort();
    this.#aborts.clear();
    this.#states.clear();
    for (const listener of this.#listeners) listener();
  }
}

/** The app's downloads, keyed by machine and attachment id. */
export const downloads = new AttachmentDownloads();

export function downloadKey(machineId: string, attachmentId: string): string {
  return `${machineId}/${attachmentId}`;
}

export function useDownload(key: string): DownloadState {
  return useSyncExternalStore(
    useCallback((listener: () => void) => downloads.subscribe(listener), []),
    () => downloads.state(key),
  );
}
