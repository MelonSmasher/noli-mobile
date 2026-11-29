import { act, renderHook } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { fakePort, SERVER_A, SERVER_B } from "./__fixtures__/fake-port";
import { MeshPortProvider } from "./port";
import { usePairedMachineStatuses } from "./statuses";

describe("usePairedMachineStatuses", () => {
  it("maps each paired machine's instance id to its status, Key changed included", async () => {
    const fake = fakePort({
      enabled: true,
      state: "online",
      servers: [
        { instance_id: SERVER_A, peer_id: "n1", name: "studio" },
        { instance_id: SERVER_B, peer_id: "n2", name: "laptop" },
      ],
      // studio's tailnet node now answers with another key.
      peers: [
        { peer_id: "n1", instance_id: "c".repeat(64), name: "studio", online: true, paired: false },
      ],
    });
    fake.setMachines({
      revision: "1",
      machines: [
        {
          id: SERVER_B,
          label: "laptop",
          connection: {
            state: "connected",
            method: "paired_key",
            serverId: "s1",
            sessionId: "session-1",
            features: [],
          },
        },
      ],
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MeshPortProvider value={fake.port}>{children}</MeshPortProvider>
    );
    const { result } = await renderHook(() => usePairedMachineStatuses(), { wrapper });
    expect(result.current.get(SERVER_A)?.kind).toBe("keyChanged");
    expect(result.current.get(SERVER_B)?.kind).toBe("connected");

    await act(async () => fake.setStatus({ enabled: true, state: "disabled", servers: [] }));
    expect(result.current.size).toBe(0);
  });
});
