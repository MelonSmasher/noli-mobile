/** @jest-environment node */
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { aapt2Path, apkMetaData, apkPackageId } from "./android-device";
import { defaultHost, withTempDir } from "./devices";
import { androidHome } from "./process";

const HASH = "9b8eecc078cc6a85387848f94bd52f15b13bdc07";

// Links a manifest shaped like the prebuild output with the real aapt2, then
// reads it back through the same functions native-client and android-device use.
it("reads the package id and application meta-data from an aapt2-linked APK", () => {
  const sdk = androidHome();
  const androidJar = readdirSync(path.join(sdk, "platforms"))
    .map((platform) => path.join(sdk, "platforms", platform, "android.jar"))
    .filter((jar) => existsSync(jar))
    .sort()
    .at(-1);
  if (!androidJar) throw new Error(`No platforms/*/android.jar under ${sdk}.`);
  const host = defaultHost();
  withTempDir("noli-aapt2-", (dir) => {
    const manifest = path.join(dir, "AndroidManifest.xml");
    writeFileSync(
      manifest,
      `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="codes.noli.mobile.dev">
  <application android:label="Noli Dev">
    <meta-data android:name="NOLI_NATIVE_FINGERPRINT" android:value="${HASH}"/>
    <activity android:name=".MainActivity" android:exported="true">
      <meta-data android:name="NOLI_NATIVE_FINGERPRINT" android:value="not-application-level"/>
    </activity>
  </application>
</manifest>
`,
    );
    const apk = path.join(dir, "app.apk");
    const linked = host.run(aapt2Path(host.env), [
      "link",
      "--manifest",
      manifest,
      "-I",
      androidJar,
      "-o",
      apk,
    ]);
    expect(linked.stderr).toBe("");
    expect(apkPackageId(host, apk)).toBe("codes.noli.mobile.dev");
    expect(apkMetaData(host, apk).get("NOLI_NATIVE_FINGERPRINT")).toBe(HASH);
  });
});
