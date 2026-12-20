// oxlint-disable effecttsgo/node-builtin-import -- A build script for the Maestro flows, run by hand.
/**
 * The text the Maestro flows look for, in each language they run in, taken from the app's own
 * catalogs so a changed translation changes the flows with it. Writes `strings.js`, which each
 * flow loads with `runScript`; `strings.test.ts` fails when that file is out of date.
 *
 *   node apps/mobile/e2e/maestro/strings.mts [--check]
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// The product's name as the app spells it (features/mesh/product.ts), read from its source: the
// app's package isn't an ES module to Node.
const MESH_PRODUCT = /MESH_PRODUCT = "([^"]+)"/.exec(
  NodeFS.readFileSync(
    NodeURL.fileURLToPath(new URL("../../src/features/mesh/product.ts", import.meta.url)),
    "utf8",
  ),
)![1]!;

/** The languages the flows run in, by catalog, with the name the language picker shows. */
export const E2E_LANGUAGES = { en: "English", de: "Deutsch" } as const;

/** Each string the flows match, by key, in English (the catalogs' source). */
export const E2E_STRINGS = {
  welcome: "Welcome to Noli",
  getStarted: "Get started",
  notNow: "Not now",
  thisDevice: "This device",
  backToWelcome: "Back to Welcome",
  joinMeshStep: {
    text: "{label}, step {step} of {total}",
    label: { translate: "Join Noli Mesh" },
    step: "2",
    total: "6",
  },
  settings: "Settings",
  chats: "Chats",
  pulls: "Pulls",
  // iOS's tab for pull requests (navigation-tabs.ts).
  prs: "PRs",
  usage: "Usage",
  connections: "Connections",
  general: "General",
  language: "Language",
  appearance: "Appearance",
  colorScheme: "Color scheme",
  system: "System",
  light: "Light",
  dark: "Dark",
  themes: "Themes",
  systemAppearance: { text: "{mode} appearance", mode: { translate: "System" } },
  darkAppearance: { text: "{mode} appearance", mode: { translate: "Dark" } },
  relevance: "Relevance",
  labs: "Labs",
  radio: "Radio",
  openPlayer: "Open the player",
  volume: "Volume",
  // The product's name, which no catalog translates.
  nolimesh: { literal: MESH_PRODUCT },
  pairMachine: "Pair a machine",
  pairedMachines: "Paired machines",
  noMachines: "No machines are paired with this device yet.",
  agents: "Agents",
  providers: "Providers",
  startTask: "Start a task",
  chooseProject: "Choose a project for what you shared",
  noEnvironments: "No environments connected",
  addEnvironment: "Add environment",
  allowOnce: "Allow once",
  // A value in { translate } is itself a string of the catalogs (a theme's name).
  evergruvTheme: { text: "{theme} theme", theme: "Evergruv" },
  groveTheme: { text: "{theme} theme", theme: { translate: "Grove" } },
} as const satisfies Record<string, string | TemplateSpec | { readonly literal: string }>;

type TemplateSpec = {
  readonly text: string;
  readonly [name: string]: string | { readonly translate: string };
};

const TRANSLATIONS = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../src/i18n/translations",
);
export const STRINGS_FILE = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "strings.js",
);

type CatalogEntry = string | ReadonlyArray<string | readonly [string]>;
const readCatalog = (language: string): Record<string, CatalogEntry> =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(TRANSLATIONS, `${language}.json`), "utf8"));

// "{theme} theme" as the catalogs store it: text and [name] parts, or the plain string.
const catalogForm = (text: string): string =>
  text.includes("{")
    ? JSON.stringify(
        text
          .split(/\{(\w+)\}/)
          .map((part, index) => (index % 2 === 1 ? [part] : part))
          .filter((part) => part !== ""),
      )
    : JSON.stringify(text);

const render = (entry: CatalogEntry, values: Readonly<Record<string, string>>): string =>
  typeof entry === "string"
    ? entry
    : entry
        .map((part) => {
          if (typeof part === "string") return part;
          const value = values[part[0]];
          if (value === undefined) throw new Error(`No value for {${part[0]}}.`);
          return value;
        })
        .join("");

/** Each key's text in `language`. Throws when a string isn't in the catalogs, or is ambiguous. */
export function translate(language: keyof typeof E2E_LANGUAGES): Record<string, string> {
  const source = readCatalog("en");
  const target = language === "en" ? source : readCatalog(language);
  const lookUp = (english: string, values: Readonly<Record<string, string>>): string => {
    const form = catalogForm(english);
    const ids = Object.keys(source).filter((id) => JSON.stringify(source[id]) === form);
    if (ids.length === 0) throw new Error(`"${english}" is not in the app's catalogs.`);
    if (ids.some((id) => target[id] === undefined)) {
      throw new Error(`"${english}" has no ${language} translation.`);
    }
    const texts = [...new Set(ids.map((id) => render(target[id]!, values)))];
    if (texts.length !== 1) {
      throw new Error(`"${english}" reads ${texts.join(" or ")} in ${language}.`);
    }
    return texts[0]!;
  };
  // Maestro matches text as a regular expression: each string matches only itself.
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Object.fromEntries(
    Object.entries(E2E_STRINGS).map(([key, spec]) => {
      if (typeof spec === "string") return [key, literal(lookUp(spec, {}))];
      if ("literal" in spec) return [key, literal(spec.literal)];
      const { text, ...values } = spec as TemplateSpec;
      const resolved = Object.fromEntries(
        Object.entries(values).map(([name, value]) => [
          name,
          typeof value === "string" ? value : lookUp(value.translate, {}),
        ]),
      );
      return [key, literal(lookUp(text, resolved))];
    }),
  );
}

export function renderStrings(): string {
  const strings = Object.fromEntries(
    Object.keys(E2E_LANGUAGES).map((language) => [
      language,
      translate(language as keyof typeof E2E_LANGUAGES),
    ]),
  );
  return `// Generated by strings.mts from the app's catalogs: run it after changing either. Do not edit.
// Loaded by every flow with runScript; NOLI_LANG (maestro -e) picks the language, English by default.
var STRINGS = ${JSON.stringify(strings, null, 2)};
var LANGUAGE_NAMES = ${JSON.stringify(E2E_LANGUAGES, null, 2)};
var lang = typeof NOLI_LANG === "string" && STRINGS[NOLI_LANG] ? NOLI_LANG : "en";
output.t = STRINGS[lang];
// English, for the steps taken before a language is chosen.
output.en = STRINGS.en;
output.lang = lang;
output.languageName = LANGUAGE_NAMES[lang];
`;
}

if (import.meta.url === NodeURL.pathToFileURL(process.argv[1] ?? "").href) {
  const rendered = renderStrings();
  if (process.argv.includes("--check")) {
    if (NodeFS.readFileSync(STRINGS_FILE, "utf8") !== rendered) {
      console.error("apps/mobile/e2e/maestro/strings.js is out of date: run strings.mts.");
      process.exit(1);
    }
  } else {
    NodeFS.writeFileSync(STRINGS_FILE, rendered);
    console.log(`wrote ${NodePath.relative(process.cwd(), STRINGS_FILE)}`);
  }
}
