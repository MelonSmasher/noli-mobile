// @ts-check
const { defineConfig, globalIgnores } = require("eslint/config");
const expoConfig = require("eslint-config-expo/flat");

// Colours come only from the theme (src/ui/theme): palette roles keep contrast
// and repaint with the theme.
const COLOUR_MESSAGE = "Colour literals belong in src/ui/theme; use a role from useTheme().colors.";
const NAMED_COLOURS =
  "white|black|transparent|red|green|blue|gray|grey|yellow|orange|purple|pink|cyan|magenta";
const COLOUR_LITERALS = [
  {
    selector: "Literal[value=/^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/]",
    message: COLOUR_MESSAGE,
  },
  { selector: "Literal[value=/^(?:rgb|rgba|hsl|hsla|hwb)\\(/i]", message: COLOUR_MESSAGE },
  {
    selector: "TemplateElement[value.raw=/^(?:rgb|rgba|hsl|hsla|hwb)\\(/i]",
    message: COLOUR_MESSAGE,
  },
  { selector: `Literal[value=/^(?:${NAMED_COLOURS})$/i]`, message: COLOUR_MESSAGE },
  { selector: "CallExpression[callee.name='PlatformColor']", message: COLOUR_MESSAGE },
];

module.exports = defineConfig([
  expoConfig,
  globalIgnores(["ios/*", "android/*", "dist/*", "coverage/*", "third-party-licenses.json"]),
  {
    rules: {
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    // Tests and the render-test helpers check colours, so they may name them.
    ignores: ["src/ui/theme/**", "src/**/*.test.{ts,tsx}", "src/__render__/**"],
    rules: { "no-restricted-syntax": ["error", ...COLOUR_LITERALS] },
  },
  {
    // One module reads the window size, so tablet and landscape layouts
    // (#8) change it alone.
    files: ["src/**/*.{ts,tsx}"],
    // Tests set the window to the device they lay out at.
    ignores: ["src/ui/layout.ts", "src/**/*.test.{ts,tsx}", "src/__render__/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "react-native",
              importNames: ["useWindowDimensions", "Dimensions"],
              message: "Read the window through useWindowLayout() in src/ui/layout.ts.",
            },
          ],
        },
      ],
    },
  },
  {
    // Command-line scripts, config plugins and the Node helpers tests spawn run
    // in Node and report through stdout.
    files: ["scripts/**", "plugins/**", "tests/fixtures/**/*.cjs", "*.config.{js,ts}"],
    languageOptions: {
      globals: { __dirname: "readonly", require: "readonly", module: "writable" },
    },
    rules: { "no-console": "off" },
  },
]);
