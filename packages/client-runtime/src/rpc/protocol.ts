import * as Effect from "effect/Effect";
import { RpcClient } from "effect/rpc";

import { createWsRpcClientGroup, WsRpcClientGroup } from "./clientGroup.ts";

export const createWsRpcProtocolClient = () => RpcClient.make(createWsRpcClientGroup());
export const makeWsRpcProtocolClient = RpcClient.make(WsRpcClientGroup);
type RpcClientFactory = typeof makeWsRpcProtocolClient;
export type WsRpcProtocolClient =
  RpcClientFactory extends Effect.Effect<infer Client, any, any> ? Client : never;

// A server busy for a few seconds stops answering pings. Allow 15 seconds
// without any frame before dropping the socket.
export const PING_TIMEOUT = "15 seconds";
