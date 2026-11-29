import { DEFAULT_CHOICE, type Choice, type TextFile } from "../appearance/store";
import type { ThemeRecord } from "../ui/theme";

/** An in-memory appearance file; `text` is what a relaunch would read. */
export interface MemoryFile extends TextFile {
  text: string | null;
}

export function memoryFile(text: string | null = null): MemoryFile {
  const file: MemoryFile = {
    text,
    read: () => file.text,
    write: (next) => {
      file.text = next;
    },
  };
  return file;
}

/** A saved appearance as the app writes it. */
export function savedAppearance(
  choice: Partial<Choice> = {},
  installed: readonly ThemeRecord[] = [],
): MemoryFile {
  return memoryFile(
    JSON.stringify({ format: 1, choice: { ...DEFAULT_CHOICE, ...choice }, installed }),
  );
}
