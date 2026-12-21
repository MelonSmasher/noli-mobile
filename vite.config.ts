import * as NodeURL from "node:url";

import { defineConfig } from "vite-plus";

import noli from "./noli/vite.config.ts";

// Formatter and lint config, as Noli's and upstream's root configs set them for apps/mobile. The
// rename formats what it rewrites with this config, so renamed upstream code and this
// repository's own edits are formatted alike. Lint runs through `effect-tsgo vp lint`, the only
// way the Effect rules load.

const NOLI_LINT = noli.lint ?? {};

/** Noli's plugin, by path: it is not a workspace member here (section 4.1 of the plan). */
const NOLI_PLUGIN = NodeURL.fileURLToPath(
  new URL("./noli/oxlint-plugin-noli/index.ts", import.meta.url),
);

/** Noli lints its web app's Tailwind classes with @shadcn/lint; the phone has no web app. */
const withoutWebRules = <Rules extends object>(rules: Rules): Rules =>
  Object.fromEntries(
    Object.entries(rules).filter(([name]) => !name.startsWith("shadcn/")),
  ) as Rules;

/** Noli's own import bans; an override that sets the rule again keeps them. */
const INHERITED_RESTRICTED_PATHS: unknown[] = (() => {
  const rule = (NOLI_LINT.rules as Record<string, unknown> | undefined)?.[
    "eslint/no-restricted-imports"
  ];
  const options: unknown = Array.isArray(rule) ? rule[1] : undefined;
  return options !== null &&
    typeof options === "object" &&
    "paths" in options &&
    Array.isArray(options.paths)
    ? options.paths
    : [];
})();

/** Upstream's rules for its phone app, which Noli's plugin dropped; ./oxlint-plugin-noli-mobile. */
const MOBILE_OVERRIDES: NonNullable<NonNullable<typeof NOLI_LINT>["overrides"]> = [
  {
    // Loading preferences reads installed themes through these; they must not pull the installer in.
    files: [
      "apps/mobile/src/features/settings/appearance/openvsx/store.ts",
      "apps/mobile/src/features/settings/appearance/openvsx/selection.ts",
      "apps/mobile/src/features/settings/appearance/openvsx/palette.ts",
      "apps/mobile/src/features/settings/appearance/openvsx/theme-colors.ts",
      "apps/mobile/src/features/settings/appearance/openvsx/limits.ts",
    ],
    rules: {
      "eslint/no-restricted-imports": [
        "error",
        {
          paths: INHERITED_RESTRICTED_PATHS,
          // However a relative specifier spells them (./core, ./core.ts, ../openvsx/core), and the
          // packages' subpaths; a package's own subpath of the same name (@noli/shared/errors) isn't.
          patterns: [
            {
              group: [
                ...[
                  "core",
                  "errors",
                  "jsonc",
                  "io",
                  "native-io",
                  "useOpenVsx",
                  "OpenVsxSection",
                ].flatMap((name) => [
                  `./${name}`,
                  `./${name}.*`,
                  `./**/${name}`,
                  `./**/${name}.*`,
                  `../**/${name}`,
                  `../**/${name}.*`,
                ]),
                ...["fflate", "jsonc-parser"].flatMap((name) => [name, `${name}/**`]),
              ],
              message:
                "The installer stays out of what loading preferences reads: import types only.",
              allowTypeImports: true,
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/mobile/src/**"],
    rules: {
      "noli-mobile/no-mobile-uniwind-theme-escape-hatches": "error",
      "noli/require-registered-list-scroll": "error",
    },
  },
  {
    files: ["apps/mobile/src/**"],
    excludeFiles: [
      "apps/mobile/src/components/ui/AppSymbol.tsx",
      "apps/mobile/src/components/ui/AppSymbol.android.tsx",
      "apps/mobile/src/features/pull-requests/pullRequestGlyphs.ts",
    ],
    rules: { "noli-mobile/no-mobile-pull-request-glyph-literals": "error" },
  },
  {
    files: ["apps/mobile/src/**"],
    excludeFiles: ["**/*.test.{ts,tsx}"],
    rules: { "noli-mobile/no-ambiguous-detail-navigation": "error" },
  },
  {
    files: ["apps/mobile/**"],
    excludeFiles: ["**/*.test.{ts,tsx}"],
    rules: { "noli-mobile/secure-store-device-only": "error" },
  },
  {
    files: ["apps/mobile/**"],
    excludeFiles: ["**/*.test.{ts,tsx}"],
    rules: { "noli-mobile/expo-image-memory-cache": "error" },
  },
  {
    files: [
      "apps/mobile/src/features/archive/ArchivedThreadsScreen.tsx",
      "apps/mobile/src/features/files/FileMarkdownPreview.tsx",
      "apps/mobile/src/features/files/SourceFileSurface.tsx",
      "apps/mobile/src/features/files/AttachmentFileScreen.tsx",
      "apps/mobile/src/features/files/ThreadFilesRouteScreen.tsx",
      "apps/mobile/src/features/files/thread-file-navigator-pane.tsx",
      "apps/mobile/src/features/layout/nested-stacks.tsx",
      "apps/mobile/src/features/review/ReviewSheet.tsx",
      "apps/mobile/src/features/review/useNativeReviewDiffBridge.ts",
      "apps/mobile/src/features/settings/SettingsEnvironmentsRouteScreen.tsx",
      "apps/mobile/src/features/threads/ThreadComposer.tsx",
      "apps/mobile/src/components/ComposerSurface.tsx",
      "apps/mobile/src/features/threads/ThreadFeed.tsx",
      "apps/mobile/src/features/threads/ThreadQueueControl.tsx",
      "apps/mobile/src/features/review/ReviewCommentCard.tsx",
      "apps/mobile/src/features/threads/thread-list-v2-items.tsx",
      "apps/mobile/src/components/ui/SecretTextInput.android.tsx",
      "apps/mobile/src/lib/useMobileNavigationTheme.ts",
      "apps/mobile/src/native/NoliComposerEditor.ios.tsx",
      "apps/mobile/src/native/NoliComposerEditor.native.tsx",
      "apps/mobile/src/native/SelectableMarkdownText.tsx",
      "apps/mobile/src/native/useEnrichedLinkVariants.ts",
    ],
    rules: {
      "noli-mobile/no-mobile-uniwind-theme-escape-hatches": ["error", { allowUniwindTheme: true }],
    },
  },
];

export default defineConfig({
  fmt: {
    ignorePatterns: [
      "noli/**",
      // The plan, kept as written.
      ".noli-port/**",
      "node_modules",
      "dist",
      "*.tsbuildinfo",
      "pnpm-lock.yaml",
      // Generated by scripts/sync-workspace.ts.
      "pnpm-workspace.yaml",
      "third-party-licenses/**",
      "apps/mobile/android/**",
      "apps/mobile/ios/**",
      "apps/mobile/uniwind-types.d.ts",
      // Vendored and generated C.
      "apps/mobile/modules/noli-highlights/Vendor/**",
      "apps/mobile/modules/noli-highlights/cpp/generated/**",
      "apps/mobile/modules/noli-highlights/nitrogen/generated/**",
      "*.icon/**",
      // Generated by apps/mobile/e2e/maestro/strings.mts, for Maestro's JavaScript.
      "apps/mobile/e2e/maestro/strings.js",
    ],
    sortPackageJson: {},
  },
  lint: {
    ...NOLI_LINT,
    // The root symlinks lead into noli/, which lints itself.
    ignorePatterns: [
      ...(NOLI_LINT.ignorePatterns ?? []),
      "noli/**",
      "packages/**",
      "native/**",
      "assets/**",
      ".noli-port/**",
      "apps/mobile/e2e/maestro/strings.js",
    ],
    jsPlugins: [NOLI_PLUGIN, "./oxlint-plugin-noli-mobile/index.ts"],
    settings: {},
    overrides: [
      ...(NOLI_LINT.overrides ?? []).flatMap((override) => {
        const rules = withoutWebRules(override.rules ?? {});
        return Object.keys(rules).length === 0 ? [] : [{ ...override, rules }];
      }),
      ...MOBILE_OVERRIDES,
    ],
  },
});
