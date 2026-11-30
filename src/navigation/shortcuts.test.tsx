import {
  createNavigationContainerRef,
  NavigationContainer,
  type NavigationContainerRefWithCurrent,
  type ParamListBase,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react-native";
import { useState } from "react";
import { Text, TextInput, View, type HostInstance } from "react-native";

import { thread } from "../features/inbox/__fixtures__/threads";
import { homeControls, useSearchFocusTarget } from "../features/inbox/home-controls";
import { RenameSheet } from "../features/inbox/LifecycleSheets";
import { SearchField } from "../ui/SearchField";
import { ThemeProvider } from "../ui/theme";
import { runAppCommand, useJumpToLatestShortcut } from "./shortcuts";

function fakeRef(canGoBack = true) {
  const ref = createNavigationContainerRef<ParamListBase>();
  const calls: string[] = [];
  Object.assign(ref, {
    isReady: () => true,
    canGoBack: () => canGoBack,
    goBack: () => calls.push("goBack"),
    navigate: (name: string) => calls.push(`navigate:${name}`),
  });
  return { ref: ref as NavigationContainerRefWithCurrent<ParamListBase>, calls };
}

describe("app shortcuts", () => {
  it("opens a new thread and settings, and goes back only when it can", () => {
    const { ref, calls } = fakeRef();
    runAppCommand("newThread", ref);
    runAppCommand("settings", ref);
    runAppCommand("back", ref);
    expect(calls).toEqual(["navigate:NewThread", "navigate:Settings", "goBack"]);
    const root = fakeRef(false);
    runAppCommand("back", root.ref);
    expect(root.calls).toEqual([]);
  });

  const RENAME_TARGET = {
    machineId: "m-1",
    serverId: "srv-1",
    machineLabel: "workstation",
    thread: thread("t-1", { title: "Old title" }),
    online: true,
  };
  let openRename: () => void = () => undefined;

  /** Home's search, wired as HomeBottomBar wires it, and its Rename dialog. */
  function Home() {
    const input = useSearchFocusTarget();
    const [renaming, setRenaming] = useState(false);
    openRename = () => setRenaming(true);
    return (
      <View onTouchStartCapture={homeControls.userInteracted}>
        <SearchField
          value=""
          onChangeText={() => undefined}
          placeholder="Search"
          accessibilityLabel="Search threads"
          inputRef={input.ref}
          onBlur={input.onBlur}
          onSubmitEditing={homeControls.userInteracted}
          testID="home.search"
        />
        <RenameSheet
          target={renaming ? RENAME_TARGET : null}
          onRename={() => undefined}
          onClose={() => setRenaming(false)}
        />
      </View>
    );
  }

  /** Home, a pushed Thread and Settings (a presented sheet), in a real native stack. */
  async function renderStack() {
    const Stack = createNativeStackNavigator();
    const ref = createNavigationContainerRef<ParamListBase>();
    await render(
      <ThemeProvider appearance="dark">
        <NavigationContainer ref={ref}>
          <Stack.Navigator>
            <Stack.Screen name="Home" component={Home} />
            <Stack.Screen name="Thread">{() => <Text>thread</Text>}</Stack.Screen>
            <Stack.Screen name="Settings" options={{ presentation: "formSheet" }}>
              {() => <Text>settings</Text>}
            </Stack.Screen>
          </Stack.Navigator>
        </NavigationContainer>
      </ThemeProvider>,
    );
    return ref;
  }

  const routeNames = (ref: NavigationContainerRefWithCurrent<ParamListBase>) =>
    ref.getRootState()!.routes.map((route) => route.name);

  let focus: jest.SpyInstance;
  beforeEach(() => {
    focus = jest.spyOn(TextInput.prototype, "focus").mockImplementation(() => undefined);
  });
  afterEach(() => {
    focus.mockRestore();
    jest.useRealTimers();
    homeControls.reset();
  });

  it("⌘F from a pushed thread returns to the one Home and focuses its search", async () => {
    const ref = await renderStack();
    await act(async () => ref.navigate("Thread"));
    focus.mockClear();
    await act(async () => runAppCommand("search", ref));
    expect(routeNames(ref)).toEqual(["Home"]);
    expect(focus).toHaveBeenCalledTimes(1);
    // ⌘F on Home focuses the same field again; it never stacks another Home.
    await act(async () => runAppCommand("search", ref));
    expect(routeNames(ref)).toEqual(["Home"]);
    expect(focus).toHaveBeenCalledTimes(2);
  });

  it("⌘F on Home, then clearing the search, leaves the field alone afterwards", async () => {
    jest.useFakeTimers();
    const ref = await renderStack();
    focus.mockClear();
    await act(async () => runAppCommand("search", ref));
    expect(focus).toHaveBeenCalledTimes(1);
    // The user clears an unmatched search (the keyboard goes down) at once.
    await act(async () => homeControls.clearMatching());
    await act(async () => jest.advanceTimersByTime(2000));
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("⌘F from a sheet refocuses once after its dismissal, unless the search changes first", async () => {
    jest.useFakeTimers();
    const ref = await renderStack();
    await act(async () => ref.navigate("Settings"));
    focus.mockClear();
    await act(async () => runAppCommand("search", ref));
    expect(routeNames(ref)).toEqual(["Home"]);
    expect(focus).toHaveBeenCalledTimes(1);
    await act(async () => jest.advanceTimersByTime(2000));
    expect(focus).toHaveBeenCalledTimes(2);
    await act(async () => jest.advanceTimersByTime(5000));
    expect(focus).toHaveBeenCalledTimes(2);
    // Again, but the user types before the dismissal ends: no second focus.
    await act(async () => ref.navigate("Settings"));
    focus.mockClear();
    await act(async () => runAppCommand("search", ref));
    await act(async () => homeControls.setFilters({ search: "a" }));
    await act(async () => jest.advanceTimersByTime(2000));
    expect(focus).toHaveBeenCalledTimes(1);
  });

  /** ⌘F from Settings, so the refocus after the sheet's dismissal is pending. */
  async function searchFromSheet() {
    jest.useFakeTimers();
    const ref = await renderStack();
    await act(async () => ref.navigate("Settings"));
    focus.mockClear();
    await act(async () => runAppCommand("search", ref));
    expect(routeNames(ref)).toEqual(["Home"]);
    expect(focus).toHaveBeenCalledTimes(1);
    return ref;
  }

  /** Stands in for UIKit reporting Home's search field as the first responder. */
  function searchHoldsCursor() {
    const field = screen.getByTestId("home.search") as unknown as HostInstance;
    return jest.spyOn(TextInput.State, "currentlyFocusedInput").mockReturnValue(field);
  }

  it("⌘F from a sheet that dismisses slowly refocuses when the dismissal takes the cursor", async () => {
    await searchFromSheet();
    const responder = searchHoldsCursor();
    try {
      // A slow device: the field still holds the cursor when a current
      // device's dismissal would be over.
      await act(async () => jest.advanceTimersByTime(1500));
      expect(focus).toHaveBeenCalledTimes(1);
      // The dismissal ends: iOS hands first responder back, and the field
      // blurs (the real state again: no input holds the cursor).
      responder.mockRestore();
      await fireEvent(screen.getByTestId("home.search"), "blur");
      await act(async () => jest.advanceTimersByTime(0));
      expect(focus).toHaveBeenCalledTimes(2);
      // Once only: a later blur is the user's, and the field stays blurred.
      await fireEvent(screen.getByTestId("home.search"), "blur");
      await act(async () => jest.advanceTimersByTime(100));
      expect(focus).toHaveBeenCalledTimes(2);
    } finally {
      responder.mockRestore();
    }
  });

  it("⌘F from a sheet leaves a blur after the dismissal limit alone", async () => {
    await searchFromSheet();
    const responder = searchHoldsCursor();
    try {
      await act(async () => jest.advanceTimersByTime(5000));
      responder.mockRestore();
      await fireEvent(screen.getByTestId("home.search"), "blur");
      await act(async () => jest.advanceTimersByTime(100));
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      responder.mockRestore();
    }
  });

  it("⌘F from a sheet, then Return in the search, leaves the field blurred", async () => {
    await searchFromSheet();
    // Return blurs the field (blurAndSubmit) without changing the search.
    await fireEvent(screen.getByTestId("home.search"), "submitEditing");
    await act(async () => jest.advanceTimersByTime(2000));
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("⌘F from a sheet, then a touch on Home, leaves the field alone", async () => {
    await searchFromSheet();
    await fireEvent(screen.getByTestId("home.search"), "touchStartCapture");
    await act(async () => jest.advanceTimersByTime(2000));
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("⌘F from a sheet, then Rename, keeps the cursor in Rename's field", async () => {
    await searchFromSheet();
    // Opened from a key (no touch on Home): only the focused field stops the refocus.
    await act(async () => openRename());
    focus.mockClear();
    // The jest TextInput is a host mock that keeps no focus state: stand in
    // for UIKit reporting Rename's field as the first responder.
    const rename = screen.getByTestId("inbox.rename.input") as unknown as HostInstance;
    const responder = jest.spyOn(TextInput.State, "currentlyFocusedInput").mockReturnValue(rename);
    try {
      await act(async () => jest.advanceTimersByTime(2000));
      expect(focus).not.toHaveBeenCalled();
    } finally {
      responder.mockRestore();
    }
  });

  it("jumps only the conversation in front to its latest message", async () => {
    const front = jest.fn();
    const covered = jest.fn();
    const a = await renderHook(() => useJumpToLatestShortcut(true, front));
    const b = await renderHook(() => useJumpToLatestShortcut(false, covered));
    runAppCommand("jumpToLatest", fakeRef().ref);
    expect(front).toHaveBeenCalledTimes(1);
    expect(covered).not.toHaveBeenCalled();
    await a.unmount();
    await b.unmount();
    runAppCommand("jumpToLatest", fakeRef().ref);
    expect(front).toHaveBeenCalledTimes(1);
  });
});
