import { assert, describe, it } from "vite-plus/test";

import { stepModifierPairState } from "./GlobalShiftShortcutWorker.ts";

describe("GlobalShiftShortcutWorker.stepModifierPairState", () => {
  it("triggers once when both modifiers are pressed without intervening non-modifier typing", () => {
    const state = { active: false, typed: false };
    assert.isFalse(
      stepModifierPairState(state, { typedNonModifier: false, leftDown: true, rightDown: false }),
    );
    assert.isTrue(
      stepModifierPairState(state, { typedNonModifier: false, leftDown: true, rightDown: true }),
    );
    // Repeated events while still held must not re-trigger.
    assert.isFalse(
      stepModifierPairState(state, { typedNonModifier: false, leftDown: true, rightDown: true }),
    );
    // Releasing both keys resets state so the next deliberate press triggers again.
    assert.isFalse(
      stepModifierPairState(state, { typedNonModifier: false, leftDown: false, rightDown: false }),
    );
    assert.isTrue(
      stepModifierPairState(state, { typedNonModifier: false, leftDown: true, rightDown: true }),
    );
  });

  it("suppresses trigger when a non-modifier key was typed before the overlap", () => {
    const state = { active: false, typed: false };
    assert.isFalse(
      stepModifierPairState(state, { typedNonModifier: false, leftDown: true, rightDown: false }),
    );
    assert.isFalse(
      stepModifierPairState(state, { typedNonModifier: true, leftDown: true, rightDown: false }),
    );
    assert.isFalse(
      stepModifierPairState(state, { typedNonModifier: false, leftDown: true, rightDown: true }),
    );
    // Full release clears the typed guard.
    assert.isFalse(
      stepModifierPairState(state, { typedNonModifier: false, leftDown: false, rightDown: false }),
    );
    assert.isTrue(
      stepModifierPairState(state, { typedNonModifier: false, leftDown: true, rightDown: true }),
    );
  });
});
