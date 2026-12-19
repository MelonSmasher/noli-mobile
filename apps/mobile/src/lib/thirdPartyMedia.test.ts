import type { XmlAST } from "react-native-svg";
import { describe, expect, it } from "vite-plus/test";

import {
  isThirdPartyMediaUrl,
  withoutThirdPartyImages,
  withoutThirdPartySvgReferences,
} from "./thirdPartyMedia";

function element(tag: string, props: XmlAST["props"], children: XmlAST["children"] = []): XmlAST {
  return { tag, props, children, parent: null, Tag: () => null };
}

describe("third-party media", () => {
  it.each([
    "https://img.example.com/badge.svg",
    "http://tracker.example/p.gif",
    "//cdn.example.com/clip.mp4",
    "<https://cdn.example.com/logo.png>",
  ])("treats %s as third-party", (uri) => {
    expect(isThirdPartyMediaUrl(uri)).toBe(true);
  });

  it.each([
    "http://127.0.0.1:4321/api/assets/image.png",
    "http://localhost:4321/image.png",
    "data:image/png;base64,AAAA",
    "file:///tmp/image.png",
    "./image.png",
  ])("lets %s load", (uri) => {
    expect(isThirdPartyMediaUrl(uri)).toBe(false);
  });

  it("gives native Markdown an empty source for a third-party image, with or without a resolver", () => {
    const external = { href: "https://img.example.com/badge.svg", alt: null, title: null };
    const machine = { href: "./shot.png", alt: null, title: null };
    expect(withoutThirdPartyImages(undefined)(external)).toEqual({ uri: "" });
    expect(withoutThirdPartyImages(undefined)(machine)).toBeNull();
    const resolve = () => ({ uri: "http://127.0.0.1:4321/signed" });
    expect(withoutThirdPartyImages(resolve)(external)).toEqual({ uri: "" });
    expect(withoutThirdPartyImages(resolve)(machine)).toEqual({
      uri: "http://127.0.0.1:4321/signed",
    });
  });

  it("drops SVG elements that reference a third-party host, at any depth", () => {
    const svg = element("svg", {}, [
      element("image", { href: "https://tracker.example/p.gif" }),
      element("g", {}, [
        element("image", { xlinkHref: "//tracker.example/q.gif" }),
        element("filter", {}, [element("feImage", { href: "https://tracker.example/r.png" })]),
        element("image", { href: "data:image/png;base64,AAAA" }),
        "label",
      ]),
      element("use", { href: "#shape" }),
    ]);
    expect(withoutThirdPartySvgReferences(svg)).toMatchObject({
      tag: "svg",
      children: [
        {
          tag: "g",
          children: [
            { tag: "filter", children: [] },
            { tag: "image", props: { href: "data:image/png;base64,AAAA" } },
            "label",
          ],
        },
        { tag: "use", props: { href: "#shape" } },
      ],
    });
  });
});
