import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Platform } from "react-native";

import { ContextMenu } from "./ContextMenu";
import { IconButton } from "./IconButton";
import { ThemeProvider } from "./theme";
import { requireColor } from "./theme/color";

const mockShow = jest.fn();
let mockPress: (event: { nativeEvent: { event: string } }) => void = () => undefined;
let mockActions: {
  id: string;
  title: string;
  subtitle?: string;
  image?: string;
  imageColor?: string;
  displayInline?: boolean;
  subactions?: { id: string }[];
}[] = [];

jest.mock("@react-native-menu/menu", () => {
  const { View: MockView } = jest.requireActual("react-native");
  const { forwardRef, useImperativeHandle } = jest.requireActual("react");
  return {
    MenuView: forwardRef(function MockMenuView(
      props: {
        children: ReactNode;
        testID?: string;
        actions: typeof mockActions;
        onPressAction: typeof mockPress;
      },
      ref: unknown,
    ) {
      useImperativeHandle(ref, () => ({ show: mockShow }), []);
      mockActions = props.actions;
      mockPress = props.onPressAction;
      return <MockView testID={props.testID}>{props.children}</MockView>;
    }),
  };
});

const ITEMS = [
  { id: "agents", title: "Agents", subtitle: "3 running" },
  { id: "tasks", title: "Tasks on GitLab", image: "noli_menu_gitlab" },
] as const;

async function renderMenu() {
  await render(
    <ThemeProvider appearance="dark">
      <ContextMenu trigger="press" items={ITEMS} onSelect={() => undefined} testID="menu">
        {(open) => (
          <IconButton icon="more" accessibilityLabel="More" onPress={open} testID="more" />
        )}
      </ContextMenu>
    </ThemeProvider>,
  );
}

const originalOS = Platform.OS;
afterEach(() => {
  Platform.OS = originalOS;
  mockShow.mockClear();
});

describe("ContextMenu", () => {
  it("opens the Android menu when TalkBack activates the button inside it", async () => {
    Platform.OS = "android";
    await renderMenu();
    fireEvent.press(screen.getByTestId("more"));
    expect(mockShow).toHaveBeenCalledTimes(1);
  });

  it("leaves iOS to the native button, which VoiceOver's activation tap reaches", async () => {
    Platform.OS = "ios";
    await renderMenu();
    fireEvent.press(screen.getByTestId("more"));
    expect(mockShow).not.toHaveBeenCalled();
  });

  it("puts Android's subtitles in the title, which is all PopupMenu shows", async () => {
    Platform.OS = "android";
    await renderMenu();
    expect(mockActions.map((action) => action.title)).toEqual([
      "Agents · 3 running",
      "Tasks on GitLab",
    ]);
    Platform.OS = "ios";
    await renderMenu();
    expect(mockActions.map(({ title, subtitle }) => [title, subtitle])).toEqual([
      ["Agents", "3 running"],
      ["Tasks on GitLab", undefined],
    ]);
  });

  it("forwards each item's native image in an opaque theme colour", async () => {
    await renderMenu();
    expect(mockActions.find((action) => action.id === "tasks")?.image).toBe("noli_menu_gitlab");
    const images = mockActions.filter((action) => action.image);
    expect(images.length).toBeGreaterThan(0);
    for (const action of images) {
      // iOS draws an image in imageColor as is; an omitted one arrives as 0, transparent.
      const color = requireColor(action.imageColor!, `${action.id} imageColor`);
      expect(color.a).toBe(1);
    }
    expect(mockActions.find((action) => action.id === "agents")?.imageColor).toBeUndefined();
  });

  it("shows an inline group's items in a section of the menu (T3 Text size)", async () => {
    await render(
      <ThemeProvider appearance="light">
        <ContextMenu
          trigger="press"
          items={[
            {
              id: "size",
              title: "Text size",
              inline: true,
              items: [
                { id: "smaller", title: "A- 12 pt" },
                { id: "larger", title: "A+ 14 pt" },
              ],
            },
            { id: "filters", title: "Filters", items: [{ id: "all", title: "All" }] },
          ]}
          onSelect={() => undefined}
        >
          <></>
        </ContextMenu>
      </ThemeProvider>,
    );
    expect(
      mockActions.map((action) => [
        action.id,
        action.displayInline,
        action.subactions?.map((sub) => sub.id),
      ]),
    ).toEqual([
      ["size", true, ["smaller", "larger"]],
      ["filters", undefined, ["all"]],
    ]);
  });

  it("returns ids the native bridge cuts at a NUL intact (iOS stringWithUTF8String)", async () => {
    const onSelect = jest.fn();
    let press: ((event: { nativeEvent: { event: string } }) => void) | null = null;
    const bridged = (id: string) => id.split("\u0000")[0]!; // a C string ends at NUL
    const items = [
      { id: "origin\u0000account", title: "Clone from GitLab" },
      { id: "\u0000all", title: "All machines" },
      { id: "session:4", title: "Shell 1" },
    ];
    await render(
      <ThemeProvider appearance="light">
        <ContextMenu trigger="press" items={items} onSelect={onSelect} testID="bridge">
          <></>
        </ContextMenu>
      </ThemeProvider>,
    );
    press = mockPress;
    for (const action of mockActions) {
      // What reaches native, and what native sends back.
      expect(action.id).toMatch(/^[\x21-\x7e]+$/);
      press!({ nativeEvent: { event: bridged(action.id) } });
    }
    expect(onSelect.mock.calls.map(([id]) => id)).toEqual(items.map((item) => item.id));
  });
});
