// @ts-check
const { withGradleProperties } = require("expo/config-plugins");

/**
 * The Gradle daemon's heap and worker count for the generated project.
 *
 * Expo's template sets `-Xmx2048m -XX:MaxMetaspaceSize=512m` and
 * `org.gradle.parallel=true`, and leaves `org.gradle.workers.max` at its
 * default, the number of CPUs the JVM sees. The job's `--no-daemon` build
 * still forks a single-use daemon with these arguments, and AGP runs D8's dex
 * merging (DexMergingWorkAction) as in-process work items: every merge running
 * at once allocates its output buffers in that one heap. build:android's
 * containers have no CPU limit, so the JVM sees all 24 of the build host's
 * cores: 24 workers, and AGP splits each merge into 24 / 2 = 12 buckets. The
 * development build (app plus the noli-runtime and noli-radio androidTest APKs)
 * then fills 2 GiB and fails with `D8: java.lang.OutOfMemoryError: Java heap
 * space` in mergeExtDex*DebugAndroidTest.
 *
 * Sizing for the build host (125 GiB, 24 cores; the three build:android variants run
 * at once next to a fourth runner job and the host's own services):
 * - workers.max 8: the three builds share the 24 cores instead of running 72
 *   workers on them, and at most 8 dex merges share one heap.
 * - -Xmx4g: three concurrent development builds on the build host peaked at 2.0 GiB
 *   heap in use with 2 GiB (heap full) and 1.9-2.6 GiB with 4 GiB. Each whole
 *   build (Gradle daemon, the Kotlin daemon, which inherits -Xmx and
 *   MaxMetaspaceSize, the CMake compilers, aapt2) peaked at 17-19 GiB with
 *   either heap, so three take about 58 GiB; heaps grown to their limits would
 *   add at most 2 x 2.5 GiB per build, about 73 GiB, leaving room on 125 GiB
 *   for the fourth job and the host.
 * No -XX:+HeapDumpOnOutOfMemoryError: the dump would be a 4 GiB file in
 * android/ that the job does not keep as an artifact.
 */
const GRADLE_PROPERTIES = {
  "org.gradle.jvmargs": "-Xmx4g -XX:MaxMetaspaceSize=1g",
  "org.gradle.workers.max": "8",
};

/** @type {import("expo/config-plugins").ConfigPlugin} */
function withGradleMemory(config) {
  return withGradleProperties(config, (modConfig) => {
    for (const [key, value] of Object.entries(GRADLE_PROPERTIES)) {
      const existing = modConfig.modResults.find(
        (item) => item.type === "property" && item.key === key,
      );
      if (existing && existing.type === "property") {
        existing.value = value;
      } else {
        modConfig.modResults.push({ type: "property", key, value });
      }
    }
    return modConfig;
  });
}

module.exports = withGradleMemory;
module.exports.GRADLE_PROPERTIES = GRADLE_PROPERTIES;
