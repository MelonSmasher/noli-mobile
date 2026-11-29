import { fireEvent, render, screen } from "@testing-library/react-native";
import { contextReferenceSource } from "@melonsmasher/noli-presentation/composer";
import { Alert, Linking } from "react-native";

import { FORGE_LINK } from "../__fixtures__/timeline";
import { Providers } from "../__fixtures__/render";
import { LinkActionsContext, Markdown } from "./Markdown";

/** The source of every host image in the rendered tree. */
function imageSources(): unknown[] {
  const sources: unknown[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    const { type, props, children } = node as {
      type: string;
      props: { source?: unknown };
      children?: unknown[];
    };
    if (/image/i.test(type)) sources.push(props.source);
    (children ?? []).forEach(walk);
  };
  walk(screen.toJSON());
  return sources;
}

/** Linking.openURL, spied with its earlier calls cleared (jest-expo may already mock it). */
function spyOpenURL() {
  const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  open.mockClear();
  return open;
}

describe("Markdown negative controls", () => {
  afterEach(() => jest.restoreAllMocks());

  it("never fetches a Markdown image, inline or raw HTML", async () => {
    await render(
      <Providers>
        <Markdown
          source={[
            "Before ![tracker](https://evil.example/pixel.png?token=secret) after.",
            "",
            '<img src="https://evil.example/raw.png">',
            "",
            'Inline <img src="https://evil.example/inline.png"> image.',
          ].join("\n")}
        />
      </Providers>,
    );
    expect(imageSources()).toEqual([]);
    expect(screen.getByText(/\[image: tracker\]/)).toBeTruthy();
    expect(screen.queryByText(/evil\.example/)).toBeNull();
  });

  it("shows raw HTML as inert text, never as markup or a script", async () => {
    await render(
      <Providers>
        <Markdown
          source={[
            "<script>globalThis.pwned = true</script>",
            "",
            '<a href="javascript:alert(1)" onclick="alert(2)">click</a> me',
            "",
            '<iframe src="https://evil.example"></iframe>',
          ].join("\n")}
        />
      </Providers>,
    );
    expect((globalThis as { pwned?: boolean }).pwned).toBeUndefined();
    // Block HTML keeps only its text; inline tags are dropped, never made into links.
    expect(screen.getByText("globalThis.pwned = true")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/javascript:|onclick|iframe/)).toBeNull();
  });

  it("opens no javascript:, data: or unknown-scheme link, even when tapped", async () => {
    const open = spyOpenURL();
    await render(
      <Providers>
        <Markdown
          source={[
            "[js](javascript:alert(1))",
            "[data](data:text/html,<script>alert(1)</script>)",
            "[app](intent://evil#Intent;end)",
            "[ok](https://example.com/docs)",
          ].join(" · ")}
        />
      </Providers>,
    );
    for (const label of ["js", "data", "app"]) {
      await fireEvent.press(screen.getByText(label));
    }
    expect(open).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("ok"));
    expect(open).toHaveBeenCalledWith("https://example.com/docs");
  });

  it("rejects noli- links in provider content but keeps web links", async () => {
    const forge = jest.fn();
    const open = spyOpenURL();
    const source = `[issue](${FORGE_LINK}) · [docs](https://example.com)`;
    const view = await render(
      <Providers>
        <LinkActionsContext.Provider value={{ forge }}>
          <Markdown policy="provider" source={source} />
        </LinkActionsContext.Provider>
      </Providers>,
    );
    await fireEvent.press(screen.getByText("issue"));
    expect(forge).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("docs"));
    expect(open).toHaveBeenCalledWith("https://example.com");
    // The same handle in conversation content is a forge link.
    await view.rerender(
      <Providers>
        <LinkActionsContext.Provider value={{ forge }}>
          <Markdown source={source} />
        </LinkActionsContext.Provider>
      </Providers>,
    );
    await fireEvent.press(screen.getByText(/issue/));
    expect(forge).toHaveBeenCalledTimes(1);
  });

  it("says so when a context reference is tapped where no conversation handles it", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const context = jest.fn();
    const source = contextReferenceSource({
      version: 1,
      kind: "quote",
      label: "A quote",
      mode: "captured",
      text: "quoted",
      source: {},
    });
    const view = await render(
      <Providers>
        <Markdown source={source} />
      </Providers>,
    );
    await fireEvent.press(screen.getByText("◇ A quote"));
    expect(alert).toHaveBeenCalledWith("A quote", expect.stringMatching(/conversation/));
    await view.rerender(
      <Providers>
        <LinkActionsContext.Provider value={{ context }}>
          <Markdown source={source} />
        </LinkActionsContext.Provider>
      </Providers>,
    );
    await fireEvent.press(screen.getByText("◇ A quote"));
    expect(context).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "context",
        reference: expect.objectContaining({ label: "A quote" }),
      }),
    );
    expect(alert).toHaveBeenCalledTimes(1);
  });
});
