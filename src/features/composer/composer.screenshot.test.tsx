import type { MessageQueue, TimelineItem, UiCommandResult } from "@melonsmasher/noli-contracts";
import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { screen } from "@testing-library/react-native";
import type { ReactElement } from "react";

import { contrastFailures, DEVICE, setDevice, stable } from "../../__render__/render-checks";
import { BUNDLED_THEME, mobileColorsFor, variantFor } from "../../ui/theme";
import { fakePort, liveFixture, queueFixture, threadFixture } from "./testing/fake-port";
import { renderComposer } from "./testing/render";
import { ComposerSurface } from "./ThreadComposer";

jest.mock("react-native-keyboard-controller", () =>
  jest.requireActual("react-native-keyboard-controller/jest"),
);
jest.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));

const draft = (text: string) => ({ text, attachments: [], recoveries: [] });
const running = {
  thread: threadFixture({ activity: "running" }),
  live: liveFixture({ session: { activity: "running" } } as never),
};

/** Composer states side by side: each is a fixture port, never production data. */
const STATES: Record<string, () => ReactElement> = {
  Idle: () => {
    const port = fakePort();
    port.callResults["omp.control"] = {
      command: "omp.control",
      result: {
        kind: "settings",
        data: {
          profile: "default",
          settings: [{ key: "tools.approvalMode", value: "yolo", sensitive: false }],
        },
      },
    } as unknown as UiCommandResult;
    return <ComposerSurface port={port} />;
  },
  Typed: () => (
    <ComposerSurface port={fakePort({ draft: draft("Ask for a review of the queue panel") })} />
  ),
  RunningSteer: () => (
    <ComposerSurface port={fakePort({ ...running, draft: draft("Use the shared helper") })} />
  ),
  RunningEmptyStop: () => <ComposerSurface port={fakePort({ ...running })} />,
  Queue: () => (
    <ComposerSurface
      port={fakePort({
        ...running,
        queued: queueFixture({
          revision: 2,
          items: [
            { id: "q1", text: "Then run the tests", created_ms: 1, updated_ms: 1 },
            { id: "q2", text: "And open the MR", created_ms: 2, updated_ms: 2 },
          ],
        } as Partial<MessageQueue>),
      })}
    />
  ),
  HeldQueue: () => (
    <ComposerSurface
      port={fakePort({
        queued: queueFixture({
          held: "failed",
          items: [{ id: "q1", text: "Retry", created_ms: 1, updated_ms: 1 }],
        } as Partial<MessageQueue>),
      })}
    />
  ),
  Offline: () => (
    <ComposerSurface port={fakePort({ online: false, draft: draft("Drafted offline") })} />
  ),
  Recovery: () => (
    <ComposerSurface
      port={fakePort({
        draft: {
          text: "",
          attachments: [],
          recoveries: [
            {
              id: 1,
              text: "Lost message",
              attachments: [],
              recovery: { kind: "uncertain", message: null, code: null, atMs: 1 },
              createdMs: 1,
              commandId: null,
            },
          ],
        },
      })}
    />
  ),
  Approval: () => (
    <ComposerSurface
      port={fakePort({
        items: [
          {
            id: "i1",
            binding_id: "b1",
            created_ms: 1,
            on_path: true,
            body: {
              kind: "input",
              request_id: "shot",
              title: "Run bun test?",
              state: "live",
              prompt: { kind: "approval", tool: "bash", detail: "bun test" },
            },
          } as unknown as TimelineItem,
        ],
      })}
    />
  ),
};

const APPEARANCES: Appearance[] = ["light", "dark"];

beforeEach(() => setDevice());

describe.each(APPEARANCES)(`composer on ${DEVICE.name}, Evergruv %s`, (appearance) => {
  it.each(Object.keys(STATES))("%s", async (name) => {
    await renderComposer(STATES[name]!(), appearance);
    const tree = screen.toJSON();
    const background = mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;
    expect(contrastFailures(tree, background)).toEqual([]);
    expect(Array.isArray(tree) || !tree ? tree : stable(tree)).toMatchSnapshot();
  });
});
