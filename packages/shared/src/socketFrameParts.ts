import { WS_METHODS } from "@t3tools/contracts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Socket from "effect/socket/Socket";

// Old clients omit these; old servers ignore them.
export const SOCKET_FRAME_PARTS_QUERY_PARAM = "frameParts";
export const SOCKET_ACK_WINDOW_QUERY_PARAM = "ackWindow";
export const DEFAULT_SOCKET_ACK_WINDOW = 4;
export const MAX_SOCKET_ACK_WINDOW = 4;
// Byte-windowed streams enforce a 64 KiB cap and stay 1-for-1 on Ack across client and server.
export const SOCKET_BYTE_WINDOWED_STREAMS: ReadonlySet<string> = new Set([
  WS_METHODS.terminalAttach,
  WS_METHODS.terminalObserve,
]);

// WebSocket messages arrive whole. At 4,000 bytes/s each part takes about
// 12 seconds, leaving margin before the client's 15-second liveness timeout.
export const SOCKET_FRAME_PART_BYTES = 48 * 1024;

export function parseSocketAckWindow(value: string | null | undefined): number {
  if (value === null || value === undefined || !/^\d+$/.test(value)) return 1;
  const parsed = Number.parseInt(value, 10);
  return Math.max(1, Math.min(parsed, MAX_SOCKET_ACK_WINDOW));
}

function isSurrogatePairAt(text: string, index: number, code: number): boolean {
  if (code < 0xd800 || code > 0xdbff || index + 1 >= text.length) return false;
  const next = text.charCodeAt(index + 1);
  return next >= 0xdc00 && next <= 0xdfff;
}

// Cap reassembled multi-part frames so a truncated or runaway stream cannot exhaust renderer memory.
const MAX_JOINED_SOCKET_FRAME_BYTES = 32 * 1024 * 1024;

// No JSON message starts with a record separator. It marks every part but the last.
const PART_PREFIX = "\u001e";

// The RPC client only counts frames that decode to messages as liveness, and
// ignores pongs, so each held-back part reads to it as one.
const PART_RECEIVED_FRAME = '{"_tag":"Pong"}';

/** Splits on the UTF-8 size the frame has on the wire, never inside a surrogate pair. */
export function splitSocketFrame(
  frame: string,
  partBytes = SOCKET_FRAME_PART_BYTES,
): Arr.NonEmptyReadonlyArray<string> {
  // UTF-8 spends at most 3 bytes on a UTF-16 code unit.
  if (frame.length * 3 <= partBytes) return [frame];
  const parts: Array<string> = [];
  let start = 0;
  let bytes = PART_PREFIX.length;
  for (let index = 0; index < frame.length;) {
    const code = frame.charCodeAt(index);
    const pair = isSurrogatePairAt(frame, index, code);
    const size = pair ? 4 : code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    if (bytes + size > partBytes) {
      parts.push(PART_PREFIX + frame.slice(start, index));
      start = index;
      bytes = PART_PREFIX.length;
    }
    bytes += size;
    index += pair ? 2 : 1;
  }
  return Arr.append(parts, frame.slice(start));
}

/** Server side: sends string frames longer than one part as consecutive parts. */
export function splitLargeSocketFrames(socket: Socket.Socket): Socket.Socket {
  const split = (chunk: string | Uint8Array): Arr.NonEmptyReadonlyArray<string | Uint8Array> =>
    typeof chunk === "string" ? splitSocketFrame(chunk) : [chunk];
  return Socket.make({
    reader: socket.reader,
    writer: Effect.map(socket.writer, (writer) => ({
      write: (chunk) =>
        typeof chunk === "string" ? writer.writeAll(splitSocketFrame(chunk)) : writer.write(chunk),
      writeAll: (chunks) => writer.writeAll(Arr.flatMap(chunks, split)),
    })),
  });
}

/** Client side: joins parts back into whole frames with a bounded reassembly buffer. */
export function joinSocketFrameParts(
  socket: Socket.Socket,
  options?: { readonly maxFrameBytes?: number },
): Socket.Socket {
  const maxFrameBytes = options?.maxFrameBytes ?? MAX_JOINED_SOCKET_FRAME_BYTES;
  return Socket.make({
    reader: Effect.map(socket.reader, (reader) => {
      let pendingParts: Array<string> = [];
      let pendingLength = 0;
      const resetPending = () => {
        pendingParts = [];
        pendingLength = 0;
      };
      const overflowError = () =>
        new Socket.SocketError({
          reason: new Socket.SocketReadError({
            cause: new Error(
              `WebSocket multi-part frame exceeded maximum reassembly size (${maxFrameBytes} bytes).`,
            ),
          }),
        });
      return {
        upgrade: reader.upgrade,
        pull: Effect.flatMap(reader.pull, (chunks) => {
          const out: Array<string | Uint8Array> = [];
          for (const frame of chunks) {
            if (typeof frame !== "string") {
              out.push(frame);
              continue;
            }
            if (frame.startsWith(PART_PREFIX)) {
              const part = frame.slice(PART_PREFIX.length);
              pendingLength += part.length;
              if (pendingLength > maxFrameBytes) {
                resetPending();
                return Effect.fail(overflowError());
              }
              pendingParts.push(part);
              out.push(PART_RECEIVED_FRAME);
              continue;
            }
            if (pendingParts.length === 0) {
              out.push(frame);
              continue;
            }
            if (pendingLength + frame.length > maxFrameBytes) {
              resetPending();
              return Effect.fail(overflowError());
            }
            pendingParts.push(frame);
            const whole = pendingParts.join("");
            resetPending();
            out.push(whole);
          }
          return Effect.succeed(out as unknown as Arr.NonEmptyReadonlyArray<string | Uint8Array>);
        }),
      };
    }),
    writer: socket.writer,
  });
}
