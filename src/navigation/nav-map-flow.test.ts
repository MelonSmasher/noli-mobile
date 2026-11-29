/** @jest-environment node */
import { readFileSync } from "node:fs";
import path from "node:path";

import { ROUTE_MAP } from "./route-map";

const ROOT = path.join(__dirname, "..", "..");
const FLOW = readFileSync(path.join(ROOT, "e2e", "nav-map.yaml"), "utf8");
const XCUITEST = readFileSync(
  path.join(ROOT, "plugins", "ios-ui-tests", "NoliNavMapUITests.swift"),
  "utf8",
);

describe("e2e/nav-map.yaml", () => {
  it.each(ROUTE_MAP.map((entry) => [entry.route, entry] as const))(
    "opens %s by its link and waits for its testID",
    (_route, entry) => {
      const link = `- openLink: "\${SCHEME}://${entry.path}"`;
      const index = FLOW.indexOf(link);
      expect(index).toBeGreaterThanOrEqual(0);
      // The next wait in the flow must be for this route's body.
      const next = /id: "([^"]+)"/.exec(FLOW.slice(index + link.length))?.[1];
      expect(next).toBe(entry.testID.replace(/\./g, "\\\\."));
    },
  );
});

describe("NoliNavMapUITests.swift (the XCUITest equivalent)", () => {
  it("visits exactly the screen map's routes, in route-map order", () => {
    const routes = [
      ...XCUITEST.matchAll(/Route\(name: "([^"]+)", path: "([^"]*)", testID: "([^"]+)"\)/g),
    ].map(([, route, routePath, testID]) => ({ route, path: routePath, testID }));
    expect(routes).toEqual(
      ROUTE_MAP.map(({ route, path: p, testID }) => ({ route, path: p, testID })),
    );
  });
});
