// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A build-time report over tracked files.
/**
 * How much of each catalog is still English, leaving out names, units and pure templates. A report,
 * not a gate: `check:i18n` keeps the keys in step, and new messages start in English. It fails only
 * when its classifier fails its planted cases. `--list <locale>` prints that locale's messages.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const CATALOGS = NodePath.resolve(import.meta.dirname, "../apps/mobile/src/i18n/translations");

/** Words every language keeps as they are: products, formats, protocols and units. */
const KEPT_WORDS = new Set([
  "noli",
  "mesh",
  "tailscale",
  "tailnet",
  "docker",
  "github",
  "gitlab",
  "codex",
  "claude",
  "openai",
  "vsx",
  "mcp",
  "url",
  "urls",
  "html",
  "pdf",
  "json",
  "ok",
  "linux",
  "wsl",
  "ios",
  "ipad",
  "iphone",
  "android",
  "bluetooth",
  "meslolgs",
  "nf",
  "prewalk",
  "linear",
  "jira",
  "git",
  "pr",
  "prs",
  "api",
  "cpu",
  "gpu",
  "ram",
  "kb",
  "mb",
  "gb",
  "gib",
  "ms",
  "pt",
  "http",
  "https",
  "ssh",
  "macos",
  "windows",
  "radio",
  "evergruv",
  "grove",
  "ocean",
  "ember",
  "iris",
  "zen",
  "nightride",
]);

type Message = string | ReadonlyArray<unknown> | { readonly [key: string]: unknown };

/** The message's own words: its text, without variables, code, numbers and punctuation. */
function words(message: unknown): string[] {
  if (typeof message === "string") {
    // Names of more than one word, whose parts can be ordinary words elsewhere ("Open").
    const text = message.toLowerCase().replaceAll("open vsx", " ");
    return text.match(/\p{L}{2,}/gu) ?? [];
  }
  if (Array.isArray(message)) {
    // A variable is `["name"]` or `["name", "plural" | "select" | "selectordinal", branches]`.
    if (message.length === 1 && typeof message[0] === "string" && isVariable(message)) return [];
    if (typeof message[0] === "string" && BRANCHING.has(message[1])) return words(message[2]);
    return message.flatMap(words);
  }
  if (message !== null && typeof message === "object") {
    const node = message as { readonly t?: unknown };
    // An inline code element keeps its text as written.
    if (node.t === "Code") return [];
    return Object.entries(message).flatMap(([key, value]) =>
      key === "v" || key === "i" || key === "t" ? [] : words(value),
    );
  }
  return [];
}

const BRANCHING = new Set<unknown>(["plural", "select", "selectordinal"]);

/** `["name"]` inside a message: one identifier, never text with spaces. */
function isVariable(message: ReadonlyArray<unknown>): boolean {
  return typeof message[0] === "string" && /^[A-Za-z_][\w.]*$/.test(message[0]);
}

/** True when a locale shows this message in English though it has words to translate. */
function untranslated(english: Message, translated: unknown): boolean {
  if (JSON.stringify(english) !== JSON.stringify(translated)) return false;
  return words(english).some((word) => !KEPT_WORDS.has(word));
}

const PLANTED: ReadonlyArray<readonly [Message, unknown, boolean]> = [
  ["Pair a machine", "Pair a machine", true],
  ["Pair a machine", "Sparuj komputer", false],
  ["Noli Mesh", "Noli Mesh", false],
  [[["size"], " MB"], [["size"], " MB"], false],
  [[["label"], ": ", ["value"]], [["label"], ": ", ["value"]], false],
  [["Waiting for ", ["machine"]], ["Waiting for ", ["machine"]], true],
  [
    [["count", "plural", { one: [["count"], " draft"], other: [["count"], " drafts"] }]],
    [["count", "plural", { one: [["count"], " draft"], other: [["count"], " drafts"] }]],
    true,
  ],
  [
    [["state", "select", { open: "open", other: "closed" }]],
    [["state", "select", { open: "open", other: "closed" }]],
    true,
  ],
  [["Version ", { i: 1, v: "v" }], ["Version ", { i: 1, v: "v" }], true],
  [[{ i: 1, v: "v" }, " MB"], [{ i: 1, v: "v" }, " MB"], false],
  ["Open", "Open", true],
  ["Open VSX", "Open VSX", false],
  ["MesloLGS NF", "MesloLGS NF", false],
  [
    ["Closed", " ", { i: 1, v: "v" }, " ", "ago"],
    ["Closed", " ", { i: 1, v: "v" }, " ", "ago"],
    true,
  ],
  [
    ["Run ", { t: "Code", i: 1, c: ["noli mesh status"] }],
    ["Run ", { t: "Code", i: 1, c: ["noli mesh status"] }],
    true,
  ],
  [
    [{ t: "Code", i: 1, c: ["noli mesh status"] }],
    [{ t: "Code", i: 1, c: ["noli mesh status"] }],
    false,
  ],
];

let selfCheckFailed = false;
for (const [english, translated, expected] of PLANTED) {
  if (untranslated(english, translated) !== expected) {
    console.log(`  FAILED: ${JSON.stringify(english)} should be ${expected ? "" : "not "}reported`);
    selfCheckFailed = true;
  }
}

const read = (name: string): Record<string, unknown> =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(CATALOGS, name), "utf8"));
const source = read("en.json") as Record<string, Message>;
const listed = process.argv.includes("--list")
  ? process.argv[process.argv.indexOf("--list") + 1]
  : undefined;

console.log("Messages still in English, by locale (names, units and templates left out):");
for (const file of NodeFS.readdirSync(CATALOGS)
  .filter((name) => name.endsWith(".json"))
  .sort()) {
  const locale = file.slice(0, -".json".length);
  if (locale === "en") continue;
  const catalog = read(file);
  const left = Object.entries(source).filter(([key, english]) =>
    untranslated(english, catalog[key]),
  );
  console.log(`  ${locale}: ${left.length}`);
  if (locale === listed) {
    for (const [key, english] of left) console.log(`    ${key} ${JSON.stringify(english)}`);
  }
}

if (selfCheckFailed) {
  console.error("report-i18n: its classifier failed a planted case above; the counts are wrong.");
  process.exit(1);
}
