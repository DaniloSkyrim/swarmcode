// @effect-diagnostics globalTimers:off -- A plain Node child running an event-driven Win32 Raw Input loop outside Effect.
// @effect-diagnostics nodeBuiltinImport:off -- Uses node:worker_threads so the blocking GetMessageW loop stays off the IPC thread.
import * as NodeWorkerThreads from "node:worker_threads";

import { SNAP_SHOT_MODIFIERS, type SnapShotModifier } from "@t3tools/contracts";

import { loadWindowsForegroundApi } from "../electron/WindowsForeground.ts";
import { WINDOWS_MODIFIER_PAIR_VIRTUAL_KEYS } from "./snapShot.ts";

const MODIFIER_VIRTUAL_KEYS = new Set([
  0x10,
  0x11,
  0x12,
  0xff,
  ...Object.values(WINDOWS_MODIFIER_PAIR_VIRTUAL_KEYS).flat(),
]);

const HWND_MESSAGE = -3n;
const RIDEV_INPUTSINK = 0x100;
const WM_CLOSE = 0x0010;
const WM_INPUT = 0x00ff;
const PM_REMOVE = 1;
const RID_INPUT = 0x10000003;
const RIM_TYPEKEYBOARD = 1;
const RI_KEY_BREAK = 1;
// x64/arm64 layouts: MSG is 48 bytes (message at 8, lParam at 24), RAWINPUTHEADER is 24, RAWKEYBOARD follows it.
const MSG_SIZE = 48;
const MSG_MESSAGE_OFFSET = 8;
const MSG_LPARAM_OFFSET = 24;
const RAW_INPUT_HEADER_SIZE = 24;

interface ModifierPairState {
  active: boolean;
  // A key typed since the pair was last fully up means the overlap came from typing (rolled
  // Shifts for consecutive capitals), not a deliberate press, so it does not trigger.
  typed: boolean;
}

export function stepModifierPairState(
  state: ModifierPairState,
  input: {
    readonly typedNonModifier: boolean;
    readonly leftDown: boolean;
    readonly rightDown: boolean;
  },
): boolean {
  if (input.typedNonModifier) state.typed = true;
  const pressed = input.leftDown && input.rightDown;
  const shouldTrigger = pressed && !state.active && !state.typed;
  state.active = pressed;
  if (!input.leftDown && !input.rightDown) state.typed = false;
  return shouldTrigger;
}

type WorkerMessage =
  | { readonly type: "ready"; readonly window: bigint }
  | { readonly type: "trigger" };

async function runMessageLoop(modifier: SnapShotModifier): Promise<void> {
  const [left, right] = WINDOWS_MODIFIER_PAIR_VIRTUAL_KEYS[modifier];
  const api = await loadWindowsForegroundApi();
  const { DataType, load, open } = await import("ffi-rs");
  const library = "t3-user32-raw-input";
  open({ library, path: "user32.dll" });

  const className = Buffer.from("STATIC\0", "utf16le");
  const window = load({
    library,
    funcName: "CreateWindowExW",
    retType: DataType.BigInt,
    paramsType: [
      DataType.U32,
      DataType.U8Array,
      DataType.BigInt,
      DataType.U32,
      DataType.I32,
      DataType.I32,
      DataType.I32,
      DataType.I32,
      DataType.BigInt,
      DataType.BigInt,
      DataType.BigInt,
      DataType.BigInt,
    ],
    paramsValue: [0, className, 0n, 0, 0, 0, 0, 0, HWND_MESSAGE, 0n, 0n, 0n],
  }) as bigint;
  if (window === 0n) throw new Error("CreateWindowExW failed");

  const device = Buffer.alloc(16);
  device.writeUInt16LE(0x01, 0);
  device.writeUInt16LE(0x06, 2);
  device.writeUInt32LE(RIDEV_INPUTSINK, 4);
  device.writeBigUInt64LE(window, 8);
  const registered = load({
    library,
    funcName: "RegisterRawInputDevices",
    retType: DataType.Boolean,
    paramsType: [DataType.U8Array, DataType.U32, DataType.U32],
    paramsValue: [device, 1, device.byteLength],
  });
  if (!registered) {
    load({
      library,
      funcName: "DestroyWindow",
      retType: DataType.Boolean,
      paramsType: [DataType.BigInt],
      paramsValue: [window],
    });
    throw new Error("RegisterRawInputDevices failed");
  }

  const message = Buffer.alloc(MSG_SIZE);
  const input = Buffer.alloc(64);
  const inputSize = Buffer.alloc(4);

  const isTypedRawInput = (): boolean => {
    inputSize.writeUInt32LE(input.byteLength, 0);
    const read = load({
      library,
      funcName: "GetRawInputData",
      retType: DataType.U32,
      paramsType: [DataType.BigInt, DataType.U32, DataType.U8Array, DataType.U8Array, DataType.U32],
      paramsValue: [
        message.readBigUInt64LE(MSG_LPARAM_OFFSET),
        RID_INPUT,
        input,
        inputSize,
        RAW_INPUT_HEADER_SIZE,
      ],
    });
    if (read === 0xffffffff || input.readUInt32LE(0) !== RIM_TYPEKEYBOARD) return false;
    const flags = input.readUInt16LE(RAW_INPUT_HEADER_SIZE + 2);
    const virtualKey = input.readUInt16LE(RAW_INPUT_HEADER_SIZE + 6);
    return (flags & RI_KEY_BREAK) === 0 && !MODIFIER_VIRTUAL_KEYS.has(virtualKey);
  };

  const drainQueuedRawInput = (): boolean => {
    let typed = false;
    while (
      load({
        library,
        funcName: "PeekMessageW",
        retType: DataType.Boolean,
        paramsType: [DataType.U8Array, DataType.BigInt, DataType.U32, DataType.U32, DataType.U32],
        paramsValue: [message, window, WM_INPUT, WM_INPUT, PM_REMOVE],
      })
    ) {
      if (isTypedRawInput()) typed = true;
    }
    return typed;
  };

  const state: ModifierPairState = { active: false, typed: false };
  NodeWorkerThreads.parentPort?.postMessage({ type: "ready", window } satisfies WorkerMessage);

  try {
    // Event-driven GetMessageW sleeps with 0 Hz idle wakeups until a WM_INPUT or WM_CLOSE arrives.
    while (true) {
      const result = load({
        library,
        funcName: "GetMessageW",
        retType: DataType.I32,
        paramsType: [DataType.U8Array, DataType.BigInt, DataType.U32, DataType.U32],
        paramsValue: [message, window, 0, 0],
      });
      if (result <= 0) break;
      const messageId = message.readUInt32LE(MSG_MESSAGE_OFFSET);
      if (messageId === WM_CLOSE) break;
      if (messageId !== WM_INPUT) continue;

      const typedNow = isTypedRawInput();
      // Drain any already-queued WM_INPUT messages before sampling live key state.
      const typedQueued = drainQueuedRawInput();
      if (
        stepModifierPairState(state, {
          typedNonModifier: typedNow || typedQueued,
          leftDown: api.isKeyDown(left),
          rightDown: api.isKeyDown(right),
        })
      ) {
        NodeWorkerThreads.parentPort?.postMessage({ type: "trigger" } satisfies WorkerMessage);
      }
    }
  } finally {
    load({
      library,
      funcName: "DestroyWindow",
      retType: DataType.Boolean,
      paramsType: [DataType.BigInt],
      paramsValue: [window],
    });
  }
}

async function postWindowClose(window: bigint): Promise<void> {
  try {
    const { DataType, load, open } = await import("ffi-rs");
    const library = "t3-user32-raw-input-shutdown";
    open({ library, path: "user32.dll" });
    load({
      library,
      funcName: "PostMessageW",
      retType: DataType.Boolean,
      paramsType: [DataType.BigInt, DataType.U32, DataType.BigInt, DataType.BigInt],
      paramsValue: [window, WM_CLOSE, 0n, 0n],
    });
  } catch {}
}

function startCoordinator(modifier: SnapShotModifier): void {
  const worker = new NodeWorkerThreads.Worker(__filename, { workerData: { modifier } });
  let windowHandle: bigint | undefined;
  let shuttingDown = false;

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceExit = setTimeout(() => process.exit(0), 250);
    forceExit.unref?.();
    const wake = windowHandle !== undefined ? postWindowClose(windowHandle) : Promise.resolve();
    void wake.finally(() => {
      void worker.terminate().finally(() => {
        clearTimeout(forceExit);
        process.exit(0);
      });
    });
  };

  worker.on("message", (msg: WorkerMessage) => {
    if (msg.type === "ready") {
      windowHandle = msg.window;
      process.send?.("ready");
      return;
    }
    if (msg.type === "trigger" && !shuttingDown) {
      try {
        process.send?.("trigger");
      } catch {}
    }
  });
  worker.once("error", () => {
    if (!shuttingDown) process.exit(1);
  });
  worker.once("exit", (code) => {
    if (!shuttingDown) process.exit(code || 1);
  });

  process.once("disconnect", shutdown);
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

if (!NodeWorkerThreads.isMainThread) {
  const modifier = (NodeWorkerThreads.workerData as { readonly modifier?: string } | undefined)
    ?.modifier;
  if (!(SNAP_SHOT_MODIFIERS as readonly string[]).includes(modifier ?? "")) {
    process.exit(1);
  }
  void runMessageLoop(modifier as SnapShotModifier).catch(() => process.exit(1));
} else if (!process.env.VITEST) {
  const requested = process.argv[2];
  if (!(SNAP_SHOT_MODIFIERS as readonly string[]).includes(requested ?? "")) {
    process.exit(1);
  }
  startCoordinator(requested as SnapShotModifier);
}
