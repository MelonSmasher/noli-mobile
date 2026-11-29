import { EVERGRUV_ID } from "@melonsmasher/noli-presentation/themes";

import { memoryFile, savedAppearance } from "../__render__/memory-file";
import { BUNDLED_THEME, toRecord, validRecord, type ThemeRecord } from "../ui/theme";
import { DRACULA_THEME } from "./__fixtures__/themes";
import {
  capacityError,
  DEFAULT_CHOICE,
  loadAppearance,
  MAX_INSTALLED_THEMES,
  maxSavedBytes,
  MODES,
  MAX_SAVED_BYTES,
  SavedAppearanceTooLarge,
  savedText,
  serializeAppearance,
  type Choice,
  type StoredAppearance,
} from "./store";

const DRACULA: ThemeRecord = toRecord(DRACULA_THEME);

/** Any shape a corrupted or hand-edited file can hold. */
type Json = Record<string, any>;

/** A deep copy of the Dracula record with one change. */
function corrupt(edit: (record: Json) => void): unknown {
  const copy = JSON.parse(JSON.stringify(DRACULA));
  edit(copy);
  return copy;
}

const CORRUPTIONS: [string, (record: Json) => void][] = [
  ["no id", (r) => delete r.id],
  ["no variants", (r) => void (r.variants = [])],
  ["a numeric version", (r) => void (r.version = 2)],
  ["an unknown appearance", (r) => void (r.variants[0].appearance = "dim")],
  ["a duplicate label", (r) => void (r.variants[1].label = r.variants[0].label)],
  ["a non-colour value", (r) => void (r.variants[0].colors.focusBorder = "red")],
  [
    "a key the palette does not read",
    (r) => void (r.variants[0].colors["editor.lineHighlightBackground"] = "#000000"),
  ],
  ["no editor background", (r) => delete r.variants[0].colors["editor.background"]],
  ["no terminal record", (r) => delete r.variants[0].terminal],
  ["a terminal colour that is not one", (r) => void (r.variants[0].terminal.red = "url(x)")],
  ["an unknown terminal name", (r) => void (r.variants[0].terminal.border = "#000000")],
  [
    "41 variants",
    (r) =>
      void (r.variants = Array.from({ length: 41 }, (_, i) => ({
        ...r.variants[0],
        label: `v${i}`,
      }))),
  ],
];

describe("theme records", () => {
  it("accepts a record built from an install and Evergruv's own", () => {
    expect(validRecord(DRACULA)).toBe(true);
    expect(validRecord(BUNDLED_THEME)).toBe(true);
  });

  it.each(CORRUPTIONS)("rejects a record with %s", (_why, edit) => {
    expect(validRecord(corrupt(edit))).toBe(false);
  });
});

describe("saved appearance", () => {
  it("starts on Evergruv in System mode with nothing saved", () => {
    expect(loadAppearance(memoryFile())).toEqual({
      choice: DEFAULT_CHOICE,
      installed: [],
      notice: null,
    });
    expect(DEFAULT_CHOICE).toEqual({ theme: EVERGRUV_ID, mode: "system", light: null, dark: null });
  });

  it("round-trips the choice and installed records", () => {
    const file = memoryFile();
    const choice = {
      theme: DRACULA.id,
      mode: "day-night" as const,
      light: null,
      dark: "Dracula Theme Soft",
    };
    file.text = savedText({ choice, installed: [DRACULA] });
    expect(loadAppearance(file)).toEqual({ choice, installed: [DRACULA], notice: null });
  });

  it("drops an invalid record and keeps the valid ones", () => {
    const broken = corrupt((r) => delete r.variants[0].terminal) as ThemeRecord;
    const other = { ...DRACULA, id: "acme.other", name: "Other" };
    const file = savedAppearance({ theme: DRACULA.id }, [broken, other]);
    const loaded = loadAppearance(file);
    expect(loaded.installed.map((t) => t.id)).toEqual(["acme.other"]);
    // The choice still names the dropped theme; resolving it falls back to Evergruv
    // (AppearanceProvider test).
    expect(loaded.choice.theme).toBe(DRACULA.id);
  });

  it("ignores a saved copy of Evergruv and duplicate ids", () => {
    const file = savedAppearance({}, [{ ...DRACULA, id: EVERGRUV_ID }, DRACULA, DRACULA]);
    expect(loadAppearance(file).installed.map((t) => t.id)).toEqual([DRACULA.id]);
  });

  it.each([
    ["unparseable JSON", "{not json"],
    ["another format", JSON.stringify({ format: 2, choice: { theme: "x", mode: "dark" } })],
    ["a bare array", "[]"],
  ])("falls back to the defaults for %s", (_why, text) => {
    expect(loadAppearance(memoryFile(text))).toEqual({
      choice: DEFAULT_CHOICE,
      installed: [],
      notice: null,
    });
  });

  it("falls back to the default choice for an unknown mode", () => {
    const file = savedAppearance({ mode: "sepia" as never });
    expect(loadAppearance(file).choice).toEqual(DEFAULT_CHOICE);
  });

  it("falls back to the defaults when the file cannot be read", () => {
    const file = {
      read: () => {
        throw new Error("EACCES");
      },
      write: () => undefined,
    };
    expect(loadAppearance(file)).toEqual({ choice: DEFAULT_CHOICE, installed: [], notice: null });
  });
});

/** `count` distinct copies of the Dracula record. */
const copies = (count: number): ThemeRecord[] =>
  Array.from({ length: count }, (_, i) => ({ ...DRACULA, id: `acme.copy-${i}` }));

const bytesOf = (appearance: StoredAppearance) =>
  new TextEncoder().encode(serializeAppearance(appearance)).byteLength;

const FILLER: ThemeRecord = { ...DRACULA, id: "acme.filler", name: "" };

/** One theme whose name pads `appearance` to save exactly `bytes`. */
function savedOf(bytes: number, choice: Choice = DEFAULT_CHOICE): StoredAppearance {
  const name = "x".repeat(bytes - bytesOf({ choice, installed: [FILLER] }));
  return { choice, installed: [{ ...FILLER, name }] };
}

/** `installed` plus a filler theme sized so that the largest choice saves exactly `bytes`. */
function filledTo(bytes: number, installed: readonly ThemeRecord[] = []): ThemeRecord[] {
  const name = "x".repeat(bytes - maxSavedBytes([...installed, FILLER]));
  return [...installed, { ...FILLER, name }];
}

/** Every choice the screen can make among `installed` and Evergruv. */
function everyChoice(installed: readonly ThemeRecord[]): Choice[] {
  const choices: Choice[] = [];
  for (const theme of [BUNDLED_THEME, ...installed]) {
    const labels = (appearance: "light" | "dark") => [
      null,
      ...theme.variants.filter((v) => v.appearance === appearance).map((v) => v.label),
    ];
    for (const mode of MODES)
      for (const light of labels("light"))
        for (const dark of labels("dark")) choices.push({ theme: theme.id, mode, light, dark });
  }
  return choices;
}

describe("theme storage limits", () => {
  it(`keeps ${MAX_INSTALLED_THEMES} themes and refuses one more`, () => {
    expect(capacityError(copies(MAX_INSTALLED_THEMES), "Dracula")).toBeNull();
    expect(capacityError(copies(MAX_INSTALLED_THEMES + 1), "Dracula")).toBe(
      `Theme storage is full (${MAX_INSTALLED_THEMES} themes). Remove a theme to install Dracula.`,
    );
  });

  it(`accepts themes whose largest choice saves exactly ${MAX_SAVED_BYTES} bytes and refuses one more`, () => {
    const exact = filledTo(MAX_SAVED_BYTES, [DRACULA]);
    expect(maxSavedBytes(exact)).toBe(MAX_SAVED_BYTES);
    expect(capacityError(exact, "Filler")).toBeNull();
    expect(capacityError(filledTo(MAX_SAVED_BYTES + 1, [DRACULA]), "Filler")).toBe(
      `Theme storage is full (${MAX_SAVED_BYTES / 1024} KB). Remove a theme to install Filler.`,
    );
  });

  it("reserves room for every later theme, mode and style choice", () => {
    const installed = filledTo(MAX_SAVED_BYTES, [DRACULA]);
    const sizes = everyChoice(installed).map((choice) => bytesOf({ choice, installed }));
    // Evergruv and Dracula, each mode, and each slot label or none.
    expect(sizes.length).toBeGreaterThan(20);
    expect(Math.max(...sizes)).toBe(MAX_SAVED_BYTES);
    // Without the reservation, the install's own choice leaves no room for these.
    const atInstall = bytesOf({
      choice: { theme: DRACULA.id, mode: "dark", light: null, dark: null },
      installed,
    });
    expect(atInstall).toBeLessThan(MAX_SAVED_BYTES);
  });

  it("counts UTF-8 bytes, not string length", () => {
    const exact = filledTo(MAX_SAVED_BYTES);
    const filler = exact[0]!;
    // Same string length, one byte more: "é" is two bytes in UTF-8.
    const wide = [{ ...filler, name: `é${filler.name.slice(1)}` }];
    expect(wide[0]!.name.length).toBe(filler.name.length);
    expect(capacityError(exact, "Filler")).toBeNull();
    expect(capacityError(wide, "Filler")).not.toBeNull();
  });

  it("saves a file of exactly the cap and refuses one byte more", () => {
    const exact = savedText(savedOf(MAX_SAVED_BYTES));
    expect(new TextEncoder().encode(exact!).byteLength).toBe(MAX_SAVED_BYTES);
    expect(savedText(savedOf(MAX_SAVED_BYTES + 1))).toBeNull();
  });

  it(`loads ${MAX_INSTALLED_THEMES} saved themes and says so when more were saved`, () => {
    const full = loadAppearance(savedAppearance({}, copies(MAX_INSTALLED_THEMES)));
    expect(full.installed).toHaveLength(MAX_INSTALLED_THEMES);
    expect(full.notice).toBeNull();
    const over = loadAppearance(savedAppearance({}, copies(MAX_INSTALLED_THEMES + 2)));
    expect(over.installed.map((t) => t.id)).toEqual(copies(MAX_INSTALLED_THEMES).map((t) => t.id));
    expect(over.notice).toBe(
      `2 saved themes were over the limit of ${MAX_INSTALLED_THEMES} and not loaded.`,
    );
  });

  it("loads a file of exactly the cap and does not parse one byte more", () => {
    const exact = memoryFile(serializeAppearance(savedOf(MAX_SAVED_BYTES)));
    expect(loadAppearance(exact).installed.map((t) => t.id)).toEqual(["acme.filler"]);
    const over = memoryFile(serializeAppearance(savedOf(MAX_SAVED_BYTES + 1)));
    const parse = jest.spyOn(JSON, "parse");
    const loaded = loadAppearance(over);
    expect(parse).not.toHaveBeenCalled();
    expect(loaded).toMatchObject({ choice: DEFAULT_CHOICE, installed: [] });
    expect(loaded.notice).toMatch(/^Saved themes were over the 512 KB storage limit/);
    parse.mockRestore();
  });

  it("reports a file the platform refused to read for its size", () => {
    const file = {
      read: () => {
        throw new SavedAppearanceTooLarge(MAX_SAVED_BYTES + 1);
      },
      write: () => undefined,
    };
    expect(loadAppearance(file).notice).toMatch(/^Saved themes were over the 512 KB storage limit/);
  });
});
