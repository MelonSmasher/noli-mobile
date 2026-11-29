import { act, render, screen } from "@testing-library/react-native";
import { Text, View } from "react-native";

import { ComposerKeyCommands, createComposerKeyCommands, type NativeKeyCommandsProps } from "..";
import { keyCommandAction } from "./commands";

function fakeNative() {
  const rendered: { props: NativeKeyCommandsProps | null } = { props: null };
  function Native(props: NativeKeyCommandsProps) {
    rendered.props = props;
    return (
      <View testID="native-keys" style={props.style}>
        {props.children}
      </View>
    );
  }
  const send = (command: string) =>
    act(() => {
      rendered.props?.onKeyCommand({ nativeEvent: { command } } as Parameters<
        NativeKeyCommandsProps["onKeyCommand"]
      >[0]);
    });
  return { Native, rendered, send };
}

describe("ComposerKeyCommands", () => {
  it("renders its children in a plain view where the native module is absent (Jest)", async () => {
    const onKeyCommand = jest.fn();
    await render(
      <ComposerKeyCommands enabled onKeyCommand={onKeyCommand}>
        <Text>draft</Text>
      </ComposerKeyCommands>,
    );
    expect(screen.getByText("draft")).toBeOnTheScreen();
    expect(onKeyCommand).not.toHaveBeenCalled();
  });

  it("passes the native view its props and reports each known command", async () => {
    const { Native, rendered, send } = fakeNative();
    const Keys = createComposerKeyCommands(Native);
    const onKeyCommand = jest.fn();
    await render(
      <Keys enabled onKeyCommand={onKeyCommand} style={{ flex: 1 }}>
        <Text>draft</Text>
      </Keys>,
    );
    expect(screen.getByTestId("native-keys")).toHaveStyle({ flex: 1 });
    expect(screen.getByText("draft")).toBeOnTheScreen();
    expect(rendered.props).toMatchObject({ keyCommandsEnabled: true, returnSubmits: true });

    await send("submit");
    await send("submitAlternate");
    await send("steerQueued");
    expect(onKeyCommand.mock.calls).toEqual([["submit"], ["submitAlternate"], ["steerQueued"]]);
  });

  it("drops unknown commands and commands that arrive while disabled", async () => {
    const { Native, rendered, send } = fakeNative();
    const Keys = createComposerKeyCommands(Native);
    const onKeyCommand = jest.fn();
    const view = await render(<Keys enabled onKeyCommand={onKeyCommand} />);
    await send("newline");
    expect(onKeyCommand).not.toHaveBeenCalled();

    await view.rerender(<Keys enabled={false} returnSubmits={false} onKeyCommand={onKeyCommand} />);
    expect(rendered.props).toMatchObject({ keyCommandsEnabled: false, returnSubmits: false });
    await send("submit");
    expect(onKeyCommand).not.toHaveBeenCalled();
  });
});

describe("keyCommandAction", () => {
  const idle = { running: false, canSteer: true, firstQueuedId: "q1" };
  const running = { running: true, canSteer: true, firstQueuedId: "q1" };

  it("sends without and with the platform modifier", () => {
    expect(keyCommandAction("submit", idle)).toEqual({ kind: "send", modifier: false });
    expect(keyCommandAction("submitAlternate", running)).toEqual({ kind: "send", modifier: true });
  });

  it("steers the first queued message only into a running turn that accepts a steer", () => {
    expect(keyCommandAction("steerQueued", running)).toEqual({ kind: "steerQueued", id: "q1" });
    expect(keyCommandAction("steerQueued", idle)).toEqual({ kind: "none" });
    expect(keyCommandAction("steerQueued", { ...running, canSteer: false })).toEqual({
      kind: "none",
    });
    expect(keyCommandAction("steerQueued", { ...running, firstQueuedId: null })).toEqual({
      kind: "none",
    });
  });
});
