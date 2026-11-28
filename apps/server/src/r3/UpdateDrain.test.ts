import { describe, expect, it } from "vite-plus/test";
import { makeUpdateDrain, startsR3Work } from "./UpdateDrain.ts";

describe("R3 update drain", () => {
  it("cannot acquire the lease while a work-starting command is admitted", () => {
    const gate = makeUpdateDrain();
    expect(gate.admit(0)).toBe(true);
    expect(gate.close("installer", 0)).toBe(false);
    gate.release();
    expect(gate.close("installer", 0)).toBe(true);
    expect(gate.admit(1)).toBe(false);
    expect(gate.close("other-worker", 1)).toBe(false);
    gate.reopen("other-worker");
    expect(gate.admit(1)).toBe(false);
    gate.reopen("installer");
    expect(gate.admit(1)).toBe(true);
  });

  it("lets work resume when the installer dies and cannot release its lease", () => {
    const gate = makeUpdateDrain();
    expect(gate.close("installer", 0)).toBe(true);
    expect(gate.admit(299_999)).toBe(false);
    expect(gate.admit(300_000)).toBe(true);
  });

  it("separates work-starting commands from run completion and cancellation", () => {
    expect(startsR3Work("message.dispatch")).toBe(true);
    expect(startsR3Work("prepared-run.release")).toBe(true);
    expect(startsR3Work("run.interrupt")).toBe(false);
    expect(startsR3Work("run.output.submit")).toBe(false);
  });
});
