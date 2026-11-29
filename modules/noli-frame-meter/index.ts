import { requireOptionalNativeModule } from "expo";

/** One sampling window of presented frames, measured on the platform's display clock. */
export interface FrameSample {
  /** Frames the main thread presented. */
  readonly frames: number;
  /** Refresh intervals that passed without a frame. */
  readonly missed: number;
  /** Longest time between two presented frames. */
  readonly longestGapMs: number;
  readonly seconds: number;
}

interface NoliFrameMeterModule {
  start(): void;
  /** The window since `start` or the last sample; starts the next one. */
  sample(): Promise<FrameSample>;
  stop(): void;
}

/**
 * The native frame counter (CADisplayLink on iOS, Choreographer on Android),
 * or null in production builds, which exclude the module from autolinking
 * (plugins/withFrameMeterGate.cjs). Development and preview only.
 */
export function frameMeter(): NoliFrameMeterModule | null {
  return requireOptionalNativeModule<NoliFrameMeterModule>("NoliFrameMeter");
}
