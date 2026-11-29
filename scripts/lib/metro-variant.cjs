// @ts-check
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");

/**
 * Modules a production bundle replaces with a stand-in: the timeline and
 * Changes stress screens, the inbox stress
 * list and the frame meter's JavaScript exist in development and preview
 * builds only.
 * scripts/check-bundle-exclusions.ts checks the built APKs.
 */
const PRODUCTION_REPLACEMENTS = new Map([
  [
    path.join(ROOT, "src/features/conversation/stress/routes.ts"),
    path.join(ROOT, "src/features/conversation/stress/routes.production.ts"),
  ],
  [
    path.join(ROOT, "src/features/inbox/stress/routes.ts"),
    path.join(ROOT, "src/features/inbox/stress/routes.production.ts"),
  ],
  [
    path.join(ROOT, "src/features/changes/stress/routes.ts"),
    path.join(ROOT, "src/features/changes/stress/routes.production.ts"),
  ],
]);

/**
 * The app's Metro resolver for a build variant (APP_VARIANT, read as
 * app.config.ts reads it: unset is development).
 *
 * jsonc-parser, which @melonsmasher/noli-presentation's theme reader uses,
 * ships a UMD `main` whose factory requires its own files by relative name.
 * Metro cannot follow those requires and the app fails at launch with
 * "Requiring unknown module ./impl/format". The package's ES module build is
 * the same code without the wrapper.
 *
 * @param {string | undefined} variant
 * @returns {(context: any, moduleName: string, platform: string | null) => any}
 */
function resolverFor(variant) {
  const production = variant === "production";
  return (context, moduleName, platform) => {
    const resolution = context.resolveRequest(
      context,
      moduleName === "jsonc-parser" ? "jsonc-parser/lib/esm/main.js" : moduleName,
      platform,
    );
    const replacement =
      production && resolution.type === "sourceFile"
        ? PRODUCTION_REPLACEMENTS.get(resolution.filePath)
        : undefined;
    return replacement ? { type: "sourceFile", filePath: replacement } : resolution;
  };
}

module.exports = { resolverFor, PRODUCTION_REPLACEMENTS };
