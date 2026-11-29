/** @jest-environment node */
import {
  assessApk,
  assessApp,
  crossVariantFailures,
  parseResources,
  resourceFile,
  variantOf,
  type AndroidApkInput,
  type AssetInfo,
  type IosAppInput,
} from "./built-brand";

// Trimmed `aapt2 dump resources` (build-tools 36.0.0) of a CI build's
// noli-preview-release-ephemeral-key.apk: the entries the check reads, between
// unrelated neighbours.
const BRANDED = `Binary APK
Package name=codes.noli.mobile.preview id=7f
  type color id=06 entryCount=1010
    resource 0x7f0603ad color/splashscreen_background
      () #fff5f5f2
      (night) #ff1d2021
    resource 0x7f0603ae color/switch_thumb_disabled_material_dark
      () #ff616161
    resource 0x7f0800f9 drawable/splashscreen_logo
      (mdpi) (file) res/gV.png type=PNG
      (night-mdpi) (file) res/pv.png type=PNG
      (xxxhdpi) (file) res/S7.png type=PNG
      (night-xxxhdpi) (file) res/Rq.png type=PNG
    resource 0x7f0f0000 mipmap/ic_launcher
      (mdpi) (file) res/d2.webp
      (xxxhdpi) (file) res/sK.webp
      (anydpi) (file) res/BW.xml type=XML
    resource 0x7f0f0001 mipmap/ic_launcher_background
      (mdpi) (file) res/At.webp
      (hdpi) (file) res/4k.webp
      (xhdpi) (file) res/By.webp
      (xxhdpi) (file) res/BZ.webp
      (xxxhdpi) (file) res/gS.webp
    resource 0x7f0f0002 mipmap/ic_launcher_foreground
      (mdpi) (file) res/Nt.webp
      (hdpi) (file) res/13.webp
      (xhdpi) (file) res/9Q.webp
      (xxhdpi) (file) res/iE.webp
      (xxxhdpi) (file) res/5c.webp
    resource 0x7f0f0003 mipmap/ic_launcher_monochrome
      (mdpi) (file) res/_l.webp
      (hdpi) (file) res/mJ.webp
      (xhdpi) (file) res/Yu.webp
      (xxhdpi) (file) res/ae.webp
      (xxxhdpi) (file) res/IG.webp
    resource 0x7f0f0004 mipmap/ic_launcher_round
      (mdpi) (file) res/yw.webp
      (anydpi) (file) res/0K.xml type=XML
  type style id=13 entryCount=600
    resource 0x7f13007a style/Base.Theme.SplashScreen
      () (style) size=0 parent=style/Base.v21.Theme.SplashScreen (0x7f130128)
`;

// The same entries in a preview APK built before the brand assets: Expo's
// default legacy icon and white splash.
const UNBRANDED = `Binary APK
    resource 0x7f0603ac color/splashscreen_background
      () #ffffffff
    resource 0x7f0800f8 drawable/splashscreen_logo
      (mdpi) (file) res/gV.png type=PNG
      (xxxhdpi) (file) res/S7.png type=PNG
    resource 0x7f0f0000 mipmap/ic_launcher
      (mdpi) (file) res/d2.webp
      (xxxhdpi) (file) res/sK.webp
    resource 0x7f0f0001 mipmap/ic_launcher_round
      (mdpi) (file) res/yw.webp
`;

const ADAPTIVE_XML = `N: android=http://schemas.android.com/apk/res/android (line=2)
  E: adaptive-icon (line=2)
      E: background (line=3)
        A: http://schemas.android.com/apk/res/android:drawable(0x01010199)=@0x7f0f0001
      E: foreground (line=4)
        A: http://schemas.android.com/apk/res/android:drawable(0x01010199)=@0x7f0f0002
      E: monochrome (line=5)
        A: http://schemas.android.com/apk/res/android:drawable(0x01010199)=@0x7f0f0003
`;

function apkInput(dump: string, overrides: Partial<AndroidApkInput> = {}): AndroidApkInput {
  const resources = parseResources(dump);
  const files = [...resources.byName.values()].flat().flatMap((value) => resourceFile(value) ?? []);
  return {
    apk: "dist/noli-preview-release.apk",
    variant: "preview",
    packageName: "codes.noli.mobile.preview",
    resources,
    xmlTrees: new Map(files.filter((file) => file.endsWith(".xml")).map((f) => [f, ADAPTIVE_XML])),
    crcs: new Map(files.map((file, index) => [file, index + 1])),
    ...overrides,
  };
}

describe("parseResources", () => {
  it("collects every configuration of a resource and stops at the next one", () => {
    const table = parseResources(BRANDED);
    expect(table.byName.get("color/splashscreen_background")).toEqual([
      { config: "", value: "#fff5f5f2" },
      { config: "night", value: "#ff1d2021" },
    ]);
    expect(table.byName.get("mipmap/ic_launcher")?.map((value) => value.config)).toEqual([
      "mdpi",
      "xxxhdpi",
      "anydpi",
    ]);
    expect(table.byName.get("style/Base.Theme.SplashScreen")).toHaveLength(1);
    expect(table.nameById.get(0x7f0f0002)).toBe("mipmap/ic_launcher_foreground");
  });
});

describe("assessApk", () => {
  it("accepts the branded build", () => {
    expect(assessApk(apkInput(BRANDED)).failures).toEqual([]);
  });

  it("rejects master's unbranded build for each missing piece", () => {
    const { failures } = assessApk(apkInput(UNBRANDED));
    expect(failures).toEqual(
      expect.arrayContaining([
        "mipmap/ic_launcher has no adaptive (anydpi) icon",
        "mipmap/ic_launcher_round has no adaptive (anydpi) icon",
        "mipmap/ic_launcher_foreground has no xxxhdpi image",
        "mipmap/ic_launcher_monochrome has no mdpi image",
        "drawable/splashscreen_logo has no dark (night) image",
        "color/splashscreen_background (default) is #ffffffff, expected #fff5f5f2",
        "color/splashscreen_background (night) is missing, expected #ff1d2021",
      ]),
    );
  });

  it("rejects an adaptive icon without a monochrome (themed) layer", () => {
    const xml = ADAPTIVE_XML.replace(/\s+E: monochrome[^\n]*\n[^\n]*\n/, "\n");
    const input = apkInput(BRANDED);
    const xmlTrees = new Map([...input.xmlTrees.keys()].map((file) => [file, xml]));
    expect(assessApk({ ...input, xmlTrees }).failures).toEqual([
      "mipmap/ic_launcher has no <monochrome> layer",
      "mipmap/ic_launcher_round has no <monochrome> layer",
    ]);
  });

  /** The adaptive icon XML with each layer's android:drawable replaced. */
  function withReferences(references: Record<string, string>) {
    let xml = ADAPTIVE_XML;
    for (const [layer, id] of Object.entries(references)) {
      xml = xml.replace(
        new RegExp(`(E: ${layer} [^\\n]*\\n[^@]*@)0x[0-9a-f]+`),
        (_match, head: string) => `${head}${id}`,
      );
    }
    const input = apkInput(BRANDED);
    return { ...input, xmlTrees: new Map([...input.xmlTrees.keys()].map((file) => [file, xml])) };
  }

  it("rejects swapped foreground and background references", () => {
    expect(
      assessApk(withReferences({ background: "0x7f0f0002", foreground: "0x7f0f0001" })).failures,
    ).toEqual([
      "mipmap/ic_launcher <foreground> references mipmap/ic_launcher_background, expected mipmap/ic_launcher_foreground",
      "mipmap/ic_launcher <background> references mipmap/ic_launcher_foreground, expected mipmap/ic_launcher_background",
      "mipmap/ic_launcher_round <foreground> references mipmap/ic_launcher_background, expected mipmap/ic_launcher_foreground",
      "mipmap/ic_launcher_round <background> references mipmap/ic_launcher_foreground, expected mipmap/ic_launcher_background",
    ]);
  });

  it("rejects a monochrome layer pointing at the wrong or an unknown resource", () => {
    const wrong = assessApk(withReferences({ monochrome: "0x7f0f0002" })).failures;
    expect(wrong).toContain(
      "mipmap/ic_launcher <monochrome> references mipmap/ic_launcher_foreground, expected mipmap/ic_launcher_monochrome",
    );
    const unknown = assessApk(withReferences({ monochrome: "0x7f0fdead" })).failures;
    expect(unknown).toContain(
      "mipmap/ic_launcher <monochrome> references unknown resource 0x7f0fdead, expected mipmap/ic_launcher_monochrome",
    );
  });

  it("rejects a layer without an android:drawable reference", () => {
    const xml = ADAPTIVE_XML.replace(/(E: monochrome [^\n]*\n)[^\n]*\n/, "$1");
    const input = apkInput(BRANDED);
    const xmlTrees = new Map([...input.xmlTrees.keys()].map((file) => [file, xml]));
    expect(assessApk({ ...input, xmlTrees }).failures).toEqual([
      "mipmap/ic_launcher <monochrome> references no android:drawable, expected mipmap/ic_launcher_monochrome",
      "mipmap/ic_launcher_round <monochrome> references no android:drawable, expected mipmap/ic_launcher_monochrome",
    ]);
  });

  it("rejects two layers that are the same image", () => {
    const input = apkInput(BRANDED);
    const crcs = new Map(input.crcs);
    // The xxxhdpi monochrome image made from the foreground's source.
    crcs.set("res/IG.webp", crcs.get("res/5c.webp")!);
    expect(assessApk({ ...input, crcs }).failures).toEqual([
      "the foreground and monochrome layers are the same image",
    ]);
  });

  it("rejects a resource whose file is not in the APK", () => {
    const input = apkInput(BRANDED);
    const crcs = new Map(input.crcs);
    crcs.delete("res/gS.webp");
    expect(assessApk({ ...input, crcs }).failures).toEqual([
      "mipmap/ic_launcher_background (xxxhdpi) points at res/gS.webp, not in the APK",
    ]);
  });

  it("rejects another variant's package", () => {
    const failures = assessApk(apkInput(BRANDED, { packageName: "codes.noli.mobile" })).failures;
    expect(failures).toEqual(["package is codes.noli.mobile, expected codes.noli.mobile.preview"]);
  });
});

describe("crossVariantFailures", () => {
  const result = (
    variant: "development" | "preview" | "production",
    background: number,
    monochrome: number,
  ) => ({
    ...assessApk(apkInput(BRANDED, { variant, packageName: "x" })),
    layerCrcs: { background, monochrome },
  });

  it("accepts distinct background and monochrome layers per variant", () => {
    expect(
      crossVariantFailures([
        result("development", 1, 11),
        result("preview", 2, 12),
        result("production", 3, 13),
      ]),
    ).toEqual([]);
  });

  it("rejects two variants with the same background (a missing ribbon)", () => {
    expect(crossVariantFailures([result("preview", 7, 12), result("production", 7, 13)])).toEqual([
      "preview and production ship the same adaptive background layer (no variant ribbon)",
    ]);
  });

  it("rejects two variants with the same themed (monochrome) layer", () => {
    // d09ac2b shipped one adaptive-monochrome.png for every variant.
    expect(
      crossVariantFailures([
        result("development", 1, 9),
        result("preview", 2, 9),
        result("production", 3, 9),
      ]),
    ).toEqual([
      "development and preview ship the same adaptive monochrome layer (no variant ribbon)",
      "development and production ship the same adaptive monochrome layer (no variant ribbon)",
      "preview and production ship the same adaptive monochrome layer (no variant ribbon)",
    ]);
  });
});

describe("variantOf", () => {
  it("reads the CI artifact name", () => {
    expect(variantOf("dist/noli-development-debug.apk")).toBe("development");
    expect(variantOf("dist/noli-production-release-ephemeral-key.apk")).toBe("production");
    expect(() => variantOf("dist/app-release.apk")).toThrow("cannot tell the variant");
  });
});

// `assetutil --info` entries of the preview Assets.car (actool, Xcode 27.0)
// and its Info.plist fields.
const BRANDED_ASSETS: AssetInfo[] = [
  {
    AssetType: "Color",
    Name: "SplashScreenBackground",
    "Color components": [0.9607843, 0.9607843, 0.9490196, 1],
  },
  {
    AssetType: "Color",
    Name: "SplashScreenBackground",
    Appearance: "UIAppearanceDark",
    "Color components": [0.1137255, 0.1254902, 0.1294118, 1],
  },
  { AssetType: "Icon Image", Name: "AppIcon", PixelWidth: 1024 },
  { AssetType: "Icon Image", Name: "AppIcon", Appearance: "UIAppearanceDark", PixelWidth: 1024 },
  {
    AssetType: "Icon Image",
    Name: "AppIcon",
    Appearance: "ISAppearanceTintable",
    PixelWidth: 1024,
  },
  { AssetType: "Image", Name: "SplashScreenLogo", PixelWidth: 480 },
  { AssetType: "Image", Name: "SplashScreenLogo", Appearance: "UIAppearanceDark", PixelWidth: 480 },
  { AssetType: "MultiSized Image", Name: "AppIcon" },
];

function appInput(overrides: Partial<IosAppInput> = {}): IosAppInput {
  return {
    app: "NoliPreview.app",
    variant: "preview",
    infoPlist: {
      CFBundleIdentifier: "codes.noli.mobile.preview",
      CFBundleIcons: { CFBundlePrimaryIcon: { CFBundleIconName: "AppIcon" } },
      UILaunchStoryboardName: "SplashScreen",
    },
    assets: BRANDED_ASSETS,
    files: new Set(["Assets.car", "Info.plist", "SplashScreen.storyboardc"]),
    ...overrides,
  };
}

describe("assessApp", () => {
  it("accepts the branded app", () => {
    expect(assessApp(appInput())).toEqual([]);
  });

  it("rejects master's unbranded catalog (a light AppIcon only)", () => {
    const assets: AssetInfo[] = [
      { AssetType: "Icon Image", Name: "AppIcon", PixelWidth: 1024 },
      { AssetType: "MultiSized Image", Name: "AppIcon" },
    ];
    expect(assessApp(appInput({ assets }))).toEqual([
      "Assets.car has no 1024 px dark AppIcon",
      "Assets.car has no 1024 px tinted AppIcon",
      "Assets.car has no light SplashScreenLogo",
      "Assets.car has no dark SplashScreenLogo",
      "light SplashScreenBackground is missing, expected #F5F5F2",
      "dark SplashScreenBackground is missing, expected #1D2021",
    ]);
  });

  it("rejects a splash background in the wrong colour", () => {
    const assets = BRANDED_ASSETS.map((asset) =>
      asset.Appearance === "UIAppearanceDark" && asset.AssetType === "Color"
        ? { ...asset, "Color components": [1, 1, 1, 1] }
        : asset,
    );
    expect(assessApp(appInput({ assets }))).toEqual([
      "dark SplashScreenBackground is #ffffff, expected #1D2021",
    ]);
  });

  it("rejects another variant's bundle and a missing launch storyboard", () => {
    expect(
      assessApp(
        appInput({
          variant: "development",
          files: new Set(["Assets.car"]),
        }),
      ),
    ).toEqual([
      "bundle id is codes.noli.mobile.preview, expected codes.noli.mobile.dev",
      "launch storyboard SplashScreen is not in the app",
    ]);
  });
});
