import type { NavigationContainerRefWithCurrent, ParamListBase } from "@react-navigation/native";
import { act, render } from "@testing-library/react-native";

import { fakePort, type FakePort } from "./__fixtures__/fake-port";
import { FirstRunGate } from "./FirstRunGate";
import { MeshPortProvider } from "./port";

function navigationOn(route: string) {
  const listeners: (() => void)[] = [];
  const ref = {
    current: null,
    route,
    isReady: () => true,
    getCurrentRoute: () => ({ key: route, name: ref.route }),
    navigate: jest.fn(),
    addListener: jest.fn((_event: string, listener: () => void) => {
      listeners.push(listener);
      return () => undefined;
    }),
    settle(next: string) {
      ref.route = next;
      for (const listener of listeners) listener();
    },
  };
  return ref;
}

async function mount(fake: FakePort, ref: ReturnType<typeof navigationOn>) {
  await render(
    <MeshPortProvider value={fake.port}>
      <FirstRunGate
        navigationRef={ref as unknown as NavigationContainerRefWithCurrent<ParamListBase>}
      />
    </MeshPortProvider>,
  );
  await act(async () => {
    jest.advanceTimersByTime(1000);
  });
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe("FirstRunGate", () => {
  it("starts the node on launch, and leaves a plain first launch on Home", async () => {
    const fake = fakePort();
    const ref = navigationOn("Home");
    await mount(fake, ref);
    expect(fake.calls).toEqual(["start"]);
    expect(ref.navigate).not.toHaveBeenCalled();
  });

  it("opens onboarding over Home once when the node couldn't start", async () => {
    const fake = fakePort(null);
    fake.failNext("start", "key_unavailable", "keystore unavailable");
    const ref = navigationOn("Home");
    await mount(fake, ref);
    expect(ref.navigate).toHaveBeenCalledTimes(1);
    expect(ref.navigate).toHaveBeenCalledWith("Onboarding");
    ref.settle("Home");
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(ref.navigate).toHaveBeenCalledTimes(1);
  });

  it("waits for a deep-linked route to settle back on Home before covering it", async () => {
    const fake = fakePort({ state_reset: "unprotected_state_discarded" });
    const ref = navigationOn("Thread");
    await mount(fake, ref);
    expect(ref.navigate).not.toHaveBeenCalled();
    ref.settle("Home");
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(ref.navigate).toHaveBeenCalledWith("Onboarding");
  });
});
