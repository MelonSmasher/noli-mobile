import { ClientError, MeshError } from "../../../modules/noli-runtime";
import { describeProblem } from "./problems";

describe("describeProblem", () => {
  it("keeps the runtime's code and message verbatim", () => {
    const problem = describeProblem("join", new MeshError("storage", "disk full"));
    expect(problem).toMatchObject({ title: "Couldn't join Noli Mesh", code: "storage" });
    expect(problem.raw).toBe("storage: disk full");
  });

  it("explains the same code by what the user was doing", () => {
    const state = new MeshError("state", "wrong state");
    expect(describeProblem("confirm", state).detail).toMatch(/hasn't approved this pairing/);
    expect(describeProblem("newLink", state).detail).toBe("Sign-in isn't needed right now.");
    expect(describeProblem("join", state).detail).toMatch(/waiting for the phone's network/);
    const locked = new MeshError("key_locked", "locked");
    expect(describeProblem("reset", locked).detail).toMatch(/nothing was changed/);
    expect(describeProblem("start", locked).detail).toMatch(/Unlock the phone/);
    const unavailable = new MeshError("unavailable", "timeout");
    expect(describeProblem("pair", unavailable).detail).toMatch(/TCP 7443/);
  });

  it("shows the facade's own UiError for a client failure", () => {
    const error = new ClientError(
      { class: "input", code: "machine.unknown", message: "Unknown machine." },
      "{}",
    );
    expect(describeProblem("discover", error).raw).toBe("machine.unknown: Unknown machine.");
  });

  it("never hides something unexpected", () => {
    const problem = describeProblem("pair", new Error("boom"));
    expect(problem.code).toBe("unknown");
    expect(problem.raw).toBe("Error: boom");
  });
});
