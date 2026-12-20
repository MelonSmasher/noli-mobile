import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { useBoundaryRadio, useHomeRadioButton, type RadioInstances } from "./instance";
import { DEFAULT_SETTINGS, serializeSettings } from "./settings";

/** A radio that is on or off, and live or not, as the test says. */
class FakeRadio {
  private readonly listeners = new Set<() => void>();
  private snapshot: { status: string; settings: { enabled: boolean } };

  constructor(enabled: boolean) {
    this.snapshot = { status: "idle", settings: { enabled } };
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = () => this.snapshot;

  set(enabled: boolean, status = this.snapshot.status) {
    this.snapshot = { status, settings: { enabled } };
    for (const listener of Array.from(this.listeners)) listener();
  }
}

/** The process's one radio, made on first `get` from the saved setting, and when it was made. */
function fakeInstances() {
  const listeners = new Set<() => void>();
  let radio: FakeRadio | null = null;
  const made: (string | null)[] = [];
  const instances: RadioInstances<FakeRadio> = {
    get: (saved) => {
      if (radio) return radio;
      made.push(saved);
      radio = new FakeRadio(saved !== null && saved.includes('"enabled":true'));
      for (const listener of Array.from(listeners)) listener();
      return radio;
    },
    peek: () => radio,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { instances, made, radio: () => radio };
}

const savedOn = serializeSettings({ ...DEFAULT_SETTINGS, enabled: true });
const savedOff = serializeSettings({ ...DEFAULT_SETTINGS, enabled: false });

let root: ReturnType<typeof createRoot> | null = null;
function render(node: ReactNode) {
  root ??= createRoot(document.createElement("div"));
  act(() => root!.render(node));
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
});

describe("Home's Radio button", () => {
  function Probe(props: {
    readonly saved: string | null;
    readonly instances: RadioInstances<FakeRadio>;
    readonly seen: { button: ReturnType<typeof useHomeRadioButton>; madeWhileRendering: number[] };
    readonly made: (string | null)[];
  }) {
    // Recorded while rendering: the radio is never made during a render.
    props.seen.madeWhileRendering.push(props.made.length);
    props.seen.button = useHomeRadioButton(props.saved, props.instances, () => {});
    return null;
  }

  it("makes no radio and shows nothing with the saved setting off", () => {
    const { instances, made } = fakeInstances();
    const seen = { button: null, madeWhileRendering: [] as number[] };
    render(<Probe saved={savedOff} instances={instances} seen={seen} made={made} />);
    render(<Probe saved={null} instances={instances} seen={seen} made={made} />);
    expect(made).toEqual([]);
    expect(seen.button).toBeNull();
  });

  it("makes the radio after commit with the saved setting on, then shows the button", () => {
    const { instances, made } = fakeInstances();
    const seen = {
      button: null as ReturnType<typeof useHomeRadioButton>,
      madeWhileRendering: [] as number[],
    };
    render(<Probe saved={savedOn} instances={instances} seen={seen} made={made} />);
    expect(made).toEqual([savedOn]);
    expect(seen.madeWhileRendering[0]).toBe(0);
    expect(seen.button).toMatchObject({ live: false });
  });

  it("follows a radio made off as it is turned on and off, and shows whether it is live", () => {
    const { instances, made, radio } = fakeInstances();
    instances.get(savedOff);
    const seen = {
      button: null as ReturnType<typeof useHomeRadioButton>,
      madeWhileRendering: [] as number[],
    };
    render(<Probe saved={savedOff} instances={instances} seen={seen} made={made} />);
    expect(seen.button).toBeNull();
    act(() => radio()!.set(true));
    expect(seen.button).toMatchObject({ live: false });
    act(() => radio()!.set(true, "live"));
    expect(seen.button).toMatchObject({ live: true });
    act(() => radio()!.set(false));
    expect(seen.button).toBeNull();
    expect(made).toEqual([savedOff]);
  });
});

describe("RadioBoundary's radio", () => {
  function Probe(props: {
    readonly saved: string | null | undefined;
    readonly instances: RadioInstances<FakeRadio>;
    readonly seen: { radio: FakeRadio | null };
  }) {
    props.seen.radio = useBoundaryRadio(props.saved, props.instances);
    return null;
  }

  it("waits for the saved preferences, then makes the radio after commit", () => {
    const { instances, made } = fakeInstances();
    const seen = { radio: null as FakeRadio | null };
    render(<Probe saved={undefined} instances={instances} seen={seen} />);
    expect(made).toEqual([]);
    expect(seen.radio).toBeNull();
    render(<Probe saved={savedOff} instances={instances} seen={seen} />);
    // Made whatever the setting says, since only Labs and the player mount a boundary.
    expect(made).toEqual([savedOff]);
    expect(seen.radio).not.toBeNull();
  });
});
