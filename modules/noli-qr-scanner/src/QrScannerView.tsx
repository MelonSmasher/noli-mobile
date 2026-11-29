import { requireNativeView, requireOptionalNativeModule } from "expo";
import { type ComponentType, useEffect, useRef } from "react";
import { type NativeSyntheticEvent, type StyleProp, View, type ViewStyle } from "react-native";

/** The native view's props (`QrScannerView.swift`, `QrScannerView.kt`). */
export interface NativeQrScannerProps {
  /** True runs the camera; false stops it (the view stays mounted). */
  readonly active: boolean;
  readonly onCode: (event: NativeSyntheticEvent<{ readonly data: string }>) => void;
  readonly onCameraError: (event: NativeSyntheticEvent<{ readonly message: string }>) => void;
  /** Always true: the viewfinder is one element a screen reader can reach. */
  readonly accessible: true;
  readonly accessibilityLabel: string;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}

export interface QrScannerViewProps {
  readonly active: boolean;
  /** The first QR code read while active, as text. Called once per activation. */
  readonly onCode: (text: string) => void;
  /** The camera couldn't start (no camera, in use, failed). */
  readonly onCameraError: (message: string) => void;
  /** What a screen reader says for the viewfinder. */
  readonly accessibilityLabel: string;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}

/**
 * The scanner over a native view, or over a plain `View` where the native
 * module is absent (Jest, which has no camera): that one never reads a code.
 * Only QR codes are read, on the device: AVCaptureMetadataOutput on iOS,
 * CameraX with ZXing on Android. Nothing leaves the phone.
 */
export function createQrScannerView(
  Native: ComponentType<NativeQrScannerProps> | null,
): ComponentType<QrScannerViewProps> {
  function QrScannerView({
    active,
    onCode,
    onCameraError,
    accessibilityLabel,
    style,
    testID,
  }: QrScannerViewProps) {
    // The camera keeps reading frames after the first code; only that one counts.
    const reported = useRef(false);
    useEffect(() => {
      if (!active) reported.current = false;
    }, [active]);
    if (Native === null) {
      return (
        <View style={style} accessible accessibilityLabel={accessibilityLabel} testID={testID} />
      );
    }
    return (
      <Native
        style={style}
        active={active}
        accessible
        accessibilityLabel={accessibilityLabel}
        testID={testID}
        onCode={({ nativeEvent: { data } }) => {
          if (!active || reported.current) return;
          reported.current = true;
          onCode(data);
        }}
        onCameraError={({ nativeEvent: { message } }) => {
          if (active) onCameraError(message);
        }}
      />
    );
  }
  return QrScannerView;
}

const Native =
  requireOptionalNativeModule("NoliQrScanner") === null
    ? null
    : requireNativeView<NativeQrScannerProps>("NoliQrScanner");

export const QrScannerView = createQrScannerView(Native);
