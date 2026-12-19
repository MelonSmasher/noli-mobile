import { describe, expect, it } from "vite-plus/test";

import { withLocalResourcePolicy } from "./htmlResourcePolicy";

describe("withLocalResourcePolicy", () => {
  it("puts the policy after the doctype, ahead of everything the document loads", () => {
    const html = withLocalResourcePolicy(
      '<!DOCTYPE html><html><head><script src="https://cdn.example/x.js"></script></head></html>',
    );
    expect(html.startsWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(html.indexOf("Content-Security-Policy")).toBeLessThan(html.indexOf("cdn.example"));
  });

  it("puts the policy first in a fragment without a doctype", () => {
    expect(withLocalResourcePolicy('<img src="https://tracker.example/p.gif">')).toMatch(
      /^<meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:;[^"]*">/,
    );
  });
});
