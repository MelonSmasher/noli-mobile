import { act, render, screen } from "@testing-library/react-native";
import { View } from "react-native";

import {
  cameraAccess,
  createQrScannerView,
  type NativeQrScannerProps,
  QrScannerView,
  requestCameraAccess,
} from "..";

function fakeNative() {
  const rendered: { props: NativeQrScannerProps | null } = { props: null };
  function Native(props: NativeQrScannerProps) {
    rendered.props = props;
    return <View testID="native-scanner" accessibilityLabel={props.accessibilityLabel} />;
  }
  const read = (data: string) =>
    act(() => {
      rendered.props?.onCode({ nativeEvent: { data } } as Parameters<
        NativeQrScannerProps["onCode"]
      >[0]);
    });
  const fail = (message: string) =>
    act(() => {
      rendered.props?.onCameraError({ nativeEvent: { message } } as Parameters<
        NativeQrScannerProps["onCameraError"]
      >[0]);
    });
  return { Native, rendered, read, fail };
}

describe("QrScannerView", () => {
  it("reports only the first code of an activation, and again after it restarts", async () => {
    const { Native, rendered, read } = fakeNative();
    const Scanner = createQrScannerView(Native);
    const onCode = jest.fn();
    const view = (active: boolean) => (
      <Scanner
        active={active}
        onCode={onCode}
        onCameraError={jest.fn()}
        accessibilityLabel="Viewfinder"
      />
    );
    await render(view(true));
    // The native viewfinder is one accessible element, not just a labelled view.
    expect(rendered.props).toMatchObject({
      active: true,
      accessible: true,
      accessibilityLabel: "Viewfinder",
    });
    await read("first");
    await read("second");
    expect(onCode.mock.calls).toEqual([["first"]]);

    await screen.rerender(view(false));
    expect(rendered.props?.active).toBe(false);
    await read("while stopped");
    await screen.rerender(view(true));
    await read("after restart");
    expect(onCode.mock.calls).toEqual([["first"], ["after restart"]]);
  });

  it("passes camera errors on only while active", async () => {
    const { Native, fail } = fakeNative();
    const Scanner = createQrScannerView(Native);
    const onCameraError = jest.fn();
    const view = (active: boolean) => (
      <Scanner
        active={active}
        onCode={jest.fn()}
        onCameraError={onCameraError}
        accessibilityLabel="Viewfinder"
      />
    );
    await render(view(true));
    await fail("No camera");
    await screen.rerender(view(false));
    await fail("Stopped");
    expect(onCameraError.mock.calls).toEqual([["No camera"]]);
  });

  it("is a labelled placeholder that reads nothing where the native module is absent (Jest)", async () => {
    await render(
      <QrScannerView
        active
        onCode={jest.fn()}
        onCameraError={jest.fn()}
        accessibilityLabel="Viewfinder"
        testID="scanner"
      />,
    );
    expect(screen.getByLabelText("Viewfinder")).toBeOnTheScreen();
    expect(screen.queryByTestId("native-scanner")).toBeNull();
  });
});

describe("camera access", () => {
  it("separates a refusal the next Scan can ask again from one only Settings can lift", () => {
    expect(cameraAccess({ granted: true, canAskAgain: true })).toBe("granted");
    expect(cameraAccess({ granted: true, canAskAgain: false })).toBe("granted");
    expect(cameraAccess({ granted: false, canAskAgain: true })).toBe("denied");
    expect(cameraAccess({ granted: false, canAskAgain: false })).toBe("blocked");
  });

  it("reports no scanner where the native module is absent", async () => {
    await expect(requestCameraAccess()).resolves.toBe("unavailable");
  });
});
