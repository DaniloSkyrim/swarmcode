import { describe, expect, it } from "vite-plus/test";

import { rovingIndexForKey } from "./rovingIndex";

describe("rovingIndexForKey", () => {
  it("wraps arrows at both ends and jumps with Home and End", () => {
    expect(rovingIndexForKey(0, 3, "ArrowDown")).toBe(1);
    expect(rovingIndexForKey(2, 3, "ArrowRight")).toBe(0);
    expect(rovingIndexForKey(0, 3, "ArrowUp")).toBe(2);
    expect(rovingIndexForKey(1, 3, "ArrowLeft")).toBe(0);
    expect(rovingIndexForKey(1, 3, "Home")).toBe(0);
    expect(rovingIndexForKey(0, 3, "End")).toBe(2);
  });

  it("ignores other keys and empty lists", () => {
    expect(rovingIndexForKey(0, 3, "Enter")).toBeNull();
    expect(rovingIndexForKey(0, 0, "ArrowDown")).toBeNull();
  });

  it("starts from the first item when nothing is focused", () => {
    expect(rovingIndexForKey(-1, 3, "ArrowDown")).toBe(0);
  });
});
