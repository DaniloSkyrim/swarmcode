import { describe, expect, it } from "vite-plus/test";

import { desktopBackendStartPort } from "./backendPort.ts";

describe("desktopBackendStartPort", () => {
  it("keeps R3 off the official app's default port", () => {
    expect(desktopBackendStartPort("standard", 4000)).toBe(4000);
    expect(desktopBackendStartPort("r3", 4000)).toBe(4001);
  });
});
