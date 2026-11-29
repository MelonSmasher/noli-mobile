/** @jest-environment node */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { findNativeSources, main, planLint, swiftAsyncBodies } from "./native-static-check";
import { PROJECT_ROOT, type RunResult } from "./process";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "native-lint-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function touch(relative: string, contents = "// source\n") {
  mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
  writeFileSync(path.join(root, relative), contents);
}

const ok: RunResult = { status: 0, stdout: "", stderr: "" };

describe("native static check", () => {
  it("finds sources only in modules/ and plugins/, skipping build output", () => {
    touch("plugins/ios-ui-tests/Smoke.swift");
    touch("modules/noli-runtime/android/src/main/java/Runtime.kt");
    touch("modules/noli-runtime/android/build.gradle.kts");
    touch("modules/noli-runtime/android/build/generated/Generated.kt");
    touch("modules/noli-runtime/ios/Pods/Vendor.swift");
    touch("ios/Generated.swift");
    touch("src/not-native.ts");
    expect(findNativeSources(root)).toEqual({
      swift: ["plugins/ios-ui-tests/Smoke.swift"],
      kotlin: [
        "modules/noli-runtime/android/build.gradle.kts",
        "modules/noli-runtime/android/src/main/java/Runtime.kt",
      ],
    });
  });

  it("plans no Kotlin linters while no Kotlin source exists", () => {
    touch("plugins/ios-ui-tests/Smoke.swift");
    expect(planLint(findNativeSources(root)).map((command) => command.tool)).toEqual(["swiftlint"]);
  });

  it("activates ktlint and detekt as soon as a module adds Kotlin", () => {
    touch("plugins/ios-ui-tests/Smoke.swift");
    touch("modules/noli-runtime/android/src/main/java/Runtime.kt");
    const ran: string[] = [];
    expect(main(root, (program) => (ran.push(program), ok))).toBe(0);
    expect(ran).toEqual(["swiftlint", "ktlint", "detekt"]);
  });

  it("fails when a needed linter is missing instead of skipping it", () => {
    touch("modules/noli-runtime/android/src/main/java/Runtime.kt");
    const missing: RunResult = { status: 127, stdout: "", stderr: "ENOENT" };
    expect(main(root, (program) => (program === "detekt" ? missing : ok))).toBe(1);
  });

  it("fails when a linter reports problems", () => {
    touch("plugins/ios-ui-tests/Smoke.swift");
    expect(main(root, () => ({ status: 2, stdout: "", stderr: "" }))).toBe(1);
  });

  it("lints only the languages it is asked for", () => {
    touch("plugins/ios-ui-tests/Smoke.swift");
    touch("modules/noli-runtime/android/src/main/java/Runtime.kt");
    const ran: string[] = [];
    const record = (program: string) => (ran.push(program), ok);
    expect(main(root, record, ["kotlin"])).toBe(0);
    expect(ran).toEqual(["ktlint", "detekt"]);
    ran.length = 0;
    expect(main(root, record, ["swift"])).toBe(0);
    expect(ran).toEqual(["swiftlint"]);
  });

  // An Expo async body held the app context until it returned,
  // so a reload during NoliRuntime's `start` left the old module alive.
  describe("Expo functions with a Swift async body", () => {
    const asyncBodies = `
        AsyncFunction("start") { () async throws -> [String: Any] in
            let info = try await self.runtime.start()
            return ["opens": info.opens]
        }

        AsyncFunction("enable") {
            () async throws in
            try await self.runtime.enable()
        }
`;
    // No `async` in the signature: Swift infers it from the `await`, and
    // Expo still builds the function that holds the context.
    const inferredAsyncBodies = `
        AsyncFunction("start") { try await self.runtime.start() }

        AsyncFunction("login") { () -> Void in
            if self.ready {
                try await self.runtime.login()
            }
        }

        AsyncFunction("status") { (promise: Promise) in
            Task { await self.prepare() }
            promise.resolve(await self.runtime.status())
        }
`;
    // Async work outside a Task or a promise settler, where a parser could
    // mistake it for a nested closure or a string: reported (fail closed).
    const hiddenAwaits = `
        AsyncFunction("reconnect") { (promise: Promise) in
            if self.ready,
               self.enabled {
                try await self.runtime.reconnect()
            }
            promise.resolve(nil)
        }

        AsyncFunction("describe") { (promise: Promise) in
            promise.resolve("status: \\(await self.runtime.status())")
        }

        AsyncFunction("raw") { (promise: Promise) in
            promise.resolve(#"\\#(await self.runtime.status()) // "#)
        }

        AsyncFunction("queued") { (promise: Promise) in
            self.queue.run { try await self.runtime.flush() }
            promise.resolve(nil)
        }
`;
    // A helper name in a condition, an operand, an assignment or a return
    // does not begin a statement: its block's awaits count.
    const helpersNotStartingStatements = `
        AsyncFunction("bareName") { (promise: Promise) in
            if settle { try await self.work() }
        }
        AsyncFunction("conditionList") { (promise: Promise) in
            if c, settle(p) { try await self.work() }
        }
        AsyncFunction("optionalBinding") { (promise: Promise) in
            if let x = settle(p) { try await self.work(x) }
        }
        AsyncFunction("whileCondition") { (promise: Promise) in
            while settle(p) { try await self.work() }
        }
        AsyncFunction("operand") { (promise: Promise) in
            if a && settle(p) { try await self.work() }
        }
        AsyncFunction("forIn") { (promise: Promise) in
            for x in settle(p) { try await self.work(x) }
        }
        AsyncFunction("multilineCondition") { (promise: Promise) in
            if ready,
               Self.settle(promise) { try await self.work() }
        }
        AsyncFunction("returned") { (promise: Promise) in
            return
                Task { try await self.work() }
        }
        AsyncFunction("assigned") { (promise: Promise) in
            let task =
                Task { try await self.work() }
        }
`;
    const allowed = `
        AsyncFunction("start") { (promise: Promise) in
            Self.settle(promise) { try await runtime.start() }
        }
        AsyncFunction("sameLine") { (promise: Promise) in Self.settle(promise) { try await runtime.start() } }
        AsyncFunction("afterStatements") { (promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) { try await runtime.enable() }
            if ready { Self.settle(promise) { try await runtime.login() } }
            self.prepare(); Task { await self.flush() }
        }
        AsyncFunction("diagnostics") { () -> [String: Any?] in
            Self.encode(self.runtime.diagnostics())
        }
        AsyncFunction("machines") { Self.encode(self.runtime.machines()) }
        AsyncFunction("nextStatus") { (afterSeq: String, promise: Promise) in
            Task { await self.wait(afterSeq, promise) }
        }
        AsyncFunction("discover") { promise in
            // Never await here: Expo would keep the app context.
            /* async work runs in the Task below */
            Task {
                try await runtime.discover()
                promise.resolve("await and async in a string")
            }
        }
        AsyncFunction("pairCancel") { (id: String, promise: Promise) in
            if id.isEmpty {
                promise.resolve(nil)
            } else {
                Task { await self.cancel(id, promise) }
            }
            if self.ready { Task { await self.flush() } }
            Task.detached(priority: .utility) { await self.flush() }
            promise.resolve("https://example.org/{await}")
        }
`;

    it("finds each one, on one line or several", () => {
      expect(swiftAsyncBodies(asyncBodies)).toEqual(["start", "enable"]);
    });

    it("finds closures that are async only because they await", () => {
      expect(swiftAsyncBodies(inferredAsyncBodies)).toEqual(["start", "login", "status"]);
    });

    it("reports awaits outside a Task or a promise settler, however they are written", () => {
      expect(swiftAsyncBodies(hiddenAwaits)).toEqual(["reconnect", "describe", "raw", "queued"]);
    });

    it("reports a helper that does not begin a statement", () => {
      expect(swiftAsyncBodies(helpersNotStartingStatements)).toEqual([
        "bareName",
        "conditionList",
        "optionalBinding",
        "whileCondition",
        "operand",
        "forIn",
        "multilineCondition",
        "returned",
        "assigned",
      ]);
    });

    it("accepts promises, synchronous bodies and async work inside a nested closure", () => {
      expect(swiftAsyncBodies(allowed)).toEqual([]);
    });

    it("fails the check while the linters pass", () => {
      touch("modules/noli-runtime/ios/NoliRuntimeModule.swift", asyncBodies);
      expect(main(root, () => ok, ["swift"])).toBe(1);
      touch("modules/noli-runtime/ios/NoliRuntimeModule.swift", allowed);
      expect(main(root, () => ok, ["swift"])).toBe(0);
    });

    it("are absent from the app's own native modules", () => {
      const swift = findNativeSources(PROJECT_ROOT).swift;
      expect(swift).toContain("modules/noli-runtime/ios/NoliRuntimeModule.swift");
      const found = swift.flatMap((file) =>
        swiftAsyncBodies(readFileSync(path.join(PROJECT_ROOT, file), "utf8")).map(
          (name) => `${file}: ${name}`,
        ),
      );
      expect(found).toEqual([]);
    });
  });
});
