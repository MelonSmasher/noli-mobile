import { FORGE_LINK, ISSUE } from "../__fixtures__/timeline";
import { decodeForgeResource, linkTarget } from "./links";

const handleLink = (handle: unknown) =>
  `noli-forge:resource?handle=${encodeURIComponent(JSON.stringify(handle))}`;

describe("conversation link policy", () => {
  it.each(["https://example.com/a?b#c", "http://localhost:3000/x", "mailto:me@example.com"])(
    "opens %s",
    (href) => {
      expect(linkTarget(href, "conversation")?.href).toBe(href);
    },
  );

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox",
    "file:///etc/passwd",
    "intent://scan#Intent;end",
    "tel:123",
    "sms:123",
    "noli-unknown:thing",
    "https://user:pass@example.com/",
    "https://token@example.com/",
    "https://example.com\\@evil.test/",
    "https://exa mple.com/",
    "https:///no-host",
  ])("keeps %s inert", (href) => {
    expect(linkTarget(href, "conversation")).toBeNull();
  });

  it("accepts a workspace file link only when its text is the file name", () => {
    expect(linkTarget("src/app.ts", "conversation", "app.ts")).toEqual({
      kind: "file",
      href: "noli-file:src/app.ts",
      path: "src/app.ts",
    });
    expect(linkTarget("src/app.ts", "conversation", "click me")).toBeNull();
    expect(linkTarget("../../etc/passwd", "conversation", "passwd")).toBeNull();
  });

  it("decodes forge handles and labels them", () => {
    const target = linkTarget(FORGE_LINK, "conversation");
    expect(target).toMatchObject({ kind: "forge", label: "Issue", identifier: "12" });
    expect(decodeForgeResource(FORGE_LINK)).toEqual(ISSUE);
  });

  it("accepts a destination with a fragment, as comment links have", () => {
    const comment = { ...ISSUE, web_url: `${ISSUE.web_url}#note_123` };
    expect(decodeForgeResource(handleLink(comment))).toEqual(comment);
    expect(linkTarget(handleLink(comment), "conversation")).toMatchObject({ kind: "forge" });
  });

  it.each([
    ["an extra key", { ...ISSUE, extra: 1 }],
    ["a non-uuid account", { ...ISSUE, account: "me" }],
    [
      "a destination on another host",
      { ...ISSUE, web_url: "https://evil.test/group/repo/-/issues/12" },
    ],
    [
      "credentials in the destination",
      { ...ISSUE, web_url: "https://u:p@git.example.test/group/repo/-/issues/12" },
    ],
    ["a query on the destination", { ...ISSUE, web_url: `${ISSUE.web_url}?x=1` }],
    [
      "plain http to a remote host",
      { ...ISSUE, origin: "http://git.example.test", web_url: "http://git.example.test/a" },
    ],
    ["an origin with a trailing slash", { ...ISSUE, origin: "https://git.example.test/" }],
    ["dot segments", { ...ISSUE, web_url: "https://git.example.test/a/../b" }],
    ["percent-encoded dot segments", { ...ISSUE, web_url: `${ISSUE.origin}/%2e%2e/outside` }],
    ["a mixed-case encoded dot segment", { ...ISSUE, web_url: `${ISSUE.origin}/.%2E/outside` }],
    ["an encoded single dot", { ...ISSUE, web_url: `${ISSUE.origin}/%2E/x` }],
    ["a fragment on the origin", { ...ISSUE, origin: `${ISSUE.origin}#x` }],
    ["a space in the destination", { ...ISSUE, web_url: `${ISSUE.web_url} x` }],
    ["a non-ASCII destination path", { ...ISSUE, web_url: `${ISSUE.origin}/é` }],
    [
      "an issue without a number",
      { ...ISSUE, resource: { type: "gitlab", id: "1", number: null } },
    ],
  ])("rejects a forge handle with %s", (_, handle) => {
    expect(decodeForgeResource(handleLink(handle))).toBeNull();
    expect(linkTarget(handleLink(handle), "conversation")).toBeNull();
  });

  it("rejects forge links with other shapes", () => {
    expect(decodeForgeResource(`${FORGE_LINK}#x`)).toBeNull();
    expect(decodeForgeResource(`${FORGE_LINK}&other=1`)).toBeNull();
    expect(decodeForgeResource("noli-forge://resource?handle={}")).toBeNull();
    expect(decodeForgeResource("noli-forge:resource?handle=not-json")).toBeNull();
  });
});

describe("provider link policy", () => {
  it("allows only web and mail links", () => {
    expect(linkTarget("https://example.com", "provider")?.kind).toBe("web");
    expect(linkTarget("mailto:a@b.c", "provider")?.kind).toBe("mail");
    expect(linkTarget(FORGE_LINK, "provider")).toBeNull();
    expect(linkTarget("noli-context:abc", "provider")).toBeNull();
    expect(linkTarget("noli-file:src/app.ts", "provider")).toBeNull();
    expect(linkTarget("src/app.ts", "provider", "app.ts")).toBeNull();
  });
});
