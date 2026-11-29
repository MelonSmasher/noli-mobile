import { ZipFile } from "./check-16k";
import { variantOf } from "./built-brand";

/**
 * Checks the JavaScript bundle inside built APKs: the
 * timeline and Changes stress screens, the inbox stress list and the frame meter's JavaScript ship in
 * development and preview builds and are absent from production, whose
 * Metro resolver swaps them out (scripts/lib/metro-variant.cjs). The markers are string
 * literals of those modules, which a Hermes bytecode bundle keeps in its
 * string table.
 */
export const DEVELOPMENT_ONLY_MARKERS: readonly {
  readonly marker: string;
  readonly module: string;
}[] = [
  {
    marker: "[timeline-stress] ",
    module: "src/features/conversation/stress/TimelineStressScreen.tsx",
  },
  {
    marker: "[inbox-stress] ",
    module: "src/features/inbox/stress/InboxStressScreen.tsx",
  },
  {
    marker: "[changes-stress] ",
    module: "src/features/changes/stress/ChangesStressScreen.tsx",
  },
  { marker: "NoliFrameMeter", module: "modules/noli-frame-meter/index.ts" },
];

const BUNDLE = "assets/index.android.bundle";

/** Problems with one bundle for its variant; empty when it passes. */
export function assessBundle(variant: string, bundle: Buffer): string[] {
  const present = DEVELOPMENT_ONLY_MARKERS.filter(({ marker }) => bundle.includes(marker));
  if (variant === "production")
    return present.map(
      ({ marker, module }) =>
        `holds ${JSON.stringify(marker)} from ${module}, a development-only module`,
    );
  // The positive control: the markers are what these modules compile to, so a
  // check that never finds them could not tell an exclusion from a renamed string.
  return DEVELOPMENT_ONLY_MARKERS.filter((entry) => !present.includes(entry)).map(
    ({ marker, module }) => `lacks ${JSON.stringify(marker)} from ${module}; is the marker stale?`,
  );
}

export function main(argv: readonly string[]): number {
  if (argv.length === 0) {
    console.error("Usage: bun scripts/check-bundle-exclusions.ts <apk>...");
    return 2;
  }
  let failed = false;
  let production = 0;
  let controls = 0;
  for (const apk of argv) {
    const variant = variantOf(apk);
    const zip = new ZipFile(apk);
    try {
      const entry = zip.entries.find((candidate) => candidate.name === BUNDLE);
      if (!entry) {
        // A debug build loads its JavaScript from Metro; it embeds no bundle.
        if (variant === "production") {
          console.error(`FAIL ${apk}: no ${BUNDLE}`);
          failed = true;
        } else console.log(`SKIP ${apk}: no embedded bundle (${variant})`);
        continue;
      }
      const problems = assessBundle(variant, zip.read(entry));
      if (problems.length > 0) {
        failed = true;
        for (const problem of problems) console.error(`FAIL ${apk}: ${problem}`);
        continue;
      }
      if (variant === "production") production += 1;
      else controls += 1;
      console.log(
        `PASS ${apk}: ${variant === "production" ? "no" : "has the"} stress screens and frame meter JavaScript`,
      );
    } finally {
      zip.close();
    }
  }
  if (production > 0 && controls === 0) {
    console.error("FAIL: no development or preview bundle checked as a positive control");
    failed = true;
  }
  return failed ? 1 : 0;
}
