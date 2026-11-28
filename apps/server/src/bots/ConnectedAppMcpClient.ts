import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

/** Where a connected app's MCP server lives, and the credential the user saved for it. */
export interface ConnectedAppEndpoint {
  readonly url: string;
  readonly bearerToken?: string | undefined;
}

export const RemoteTool = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  inputSchema: Schema.optional(Schema.Unknown),
  annotations: Schema.optional(
    Schema.Struct({
      readOnlyHint: Schema.optional(Schema.Boolean),
      destructiveHint: Schema.optional(Schema.Boolean),
    }),
  ),
});
export type RemoteTool = typeof RemoteTool.Type;

export const RemoteToolResult = Schema.Struct({
  content: Schema.optional(
    Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })),
  ),
  structuredContent: Schema.optional(Schema.Unknown),
  isError: Schema.optional(Schema.Boolean),
});
export type RemoteToolResult = typeof RemoteToolResult.Type;

export class ConnectedAppMcpError extends Schema.TaggedError<ConnectedAppMcpError>()(
  "ConnectedAppMcpError",
  { message: Schema.String },
) {}

/** Talks to a connected app's own MCP server (streamable HTTP) on a bot's behalf. */
export class ConnectedAppMcpClient extends Context.Service<
  ConnectedAppMcpClient,
  {
    readonly listTools: (
      endpoint: ConnectedAppEndpoint,
    ) => Effect.Effect<ReadonlyArray<RemoteTool>, ConnectedAppMcpError>;
    readonly callTool: (
      endpoint: ConnectedAppEndpoint,
      name: string,
      args: Record<string, unknown>,
    ) => Effect.Effect<RemoteToolResult, ConnectedAppMcpError>;
  }
>()("t3/bots/ConnectedAppMcpClient") {}

const PROTOCOL_VERSION = "2025-06-18";
const HANDSHAKE_TIMEOUT = Duration.seconds(20);
const CALL_TIMEOUT = Duration.minutes(5);

const JsonRpcResponse = Schema.Struct({
  id: Schema.optional(Schema.Unknown),
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Struct({ code: Schema.Number, message: Schema.String })),
});
const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(JsonRpcResponse));
const decodeTools = Schema.decodeUnknownEffect(
  Schema.Struct({ tools: Schema.Array(RemoteTool), nextCursor: Schema.optional(Schema.String) }),
);
const decodeResult = Schema.decodeUnknownEffect(RemoteToolResult);

/** The JSON-RPC message answering `id`, from a JSON body or a stream of server-sent events. */
export const responseFor = (contentType: string | undefined, text: string, id: number) => {
  const messages =
    contentType?.includes("text/event-stream") === true
      ? text.split(/\r?\n\r?\n/).map((event) =>
          event
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice("data:".length).trimStart())
            .join("\n"),
        )
      : [text];
  for (const message of messages) {
    const decoded = decodeMessage(message);
    if (Option.isSome(decoded) && decoded.value.id === id) return decoded.value;
  }
  return undefined;
};

const failure = (message: string) => new ConnectedAppMcpError({ message });

const rpc = (id: number, method: string, params: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params });
const INITIALIZE = rpc(0, "initialize", {
  protocolVersion: PROTOCOL_VERSION,
  capabilities: {},
  clientInfo: { name: "r3code-bots", version: "1" },
});
const LIST_TOOLS = rpc(1, "tools/list", {});
const slow = failure("The app's MCP server did not answer in time.");
const INITIALIZED = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;

  const post = (
    endpoint: ConnectedAppEndpoint,
    body: string,
    headers: Readonly<Record<string, string>> = {},
  ) =>
    httpClient
      .execute(
        HttpClientRequest.post(endpoint.url).pipe(
          HttpClientRequest.setHeaders({
            accept: "application/json, text/event-stream",
            ...(endpoint.bearerToken === undefined
              ? {}
              : { authorization: `Bearer ${endpoint.bearerToken}` }),
            ...headers,
          }),
          HttpClientRequest.setBody(HttpBody.text(body, "application/json")),
        ),
      )
      .pipe(Effect.mapError(() => failure("The app's MCP server could not be reached.")));

  /** Opens a session, sends one request, and returns its result. */
  const request = Effect.fn("ConnectedAppMcpClient.request")(function* (
    endpoint: ConnectedAppEndpoint,
    body: string,
  ) {
    const initialized = yield* post(endpoint, INITIALIZE).pipe(
      Effect.timeoutOrElse({ duration: HANDSHAKE_TIMEOUT, orElse: () => Effect.fail(slow) }),
    );
    if (initialized.status === 401 || initialized.status === 403)
      return yield* failure(
        "The app's MCP server refused the saved credential. Reconnect the app in Bots → Connected apps.",
      );
    if (initialized.status < 200 || initialized.status >= 300)
      return yield* failure(
        `The app's MCP server refused to start a session (HTTP ${initialized.status}).`,
      );
    const handshake = responseFor(
      initialized.headers["content-type"],
      yield* initialized.text.pipe(Effect.orElseSucceed(() => "")),
      0,
    );
    if (handshake?.error !== undefined)
      return yield* failure(`The app's MCP server failed to start: ${handshake.error.message}`);
    const sessionId = initialized.headers["mcp-session-id"];
    const session = {
      "mcp-protocol-version": PROTOCOL_VERSION,
      ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
    };
    yield* post(endpoint, INITIALIZED, session).pipe(
      Effect.timeoutOrElse({ duration: HANDSHAKE_TIMEOUT, orElse: () => Effect.fail(slow) }),
    );
    const response = yield* post(endpoint, body, session).pipe(
      Effect.timeoutOrElse({ duration: CALL_TIMEOUT, orElse: () => Effect.fail(slow) }),
    );
    const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    const answer = responseFor(response.headers["content-type"], text, 1);
    if (answer === undefined)
      return yield* failure(`The app's MCP server sent no answer (HTTP ${response.status}).`);
    if (answer.error !== undefined) return yield* failure(answer.error.message);
    return answer.result;
  });

  return ConnectedAppMcpClient.of({
    listTools: Effect.fn("ConnectedAppMcpClient.listTools")(function* (endpoint) {
      const result = yield* request(endpoint, LIST_TOOLS);
      const { tools } = yield* decodeTools(result).pipe(
        Effect.mapError(() => failure("The app's MCP server sent a tool list R3 cannot read.")),
      );
      return tools;
    }),
    callTool: Effect.fn("ConnectedAppMcpClient.callTool")(function* (endpoint, name, args) {
      const result = yield* request(endpoint, rpc(1, "tools/call", { name, arguments: args }));
      return yield* decodeResult(result).pipe(
        Effect.mapError(() => failure("The app's MCP server sent a result R3 cannot read.")),
      );
    }),
  });
});

/** Over fetch, refusing redirects so a saved credential never follows one to another host. */
export const layer = Layer.effect(ConnectedAppMcpClient, make).pipe(
  Layer.provide(
    Layer.mergeAll(
      FetchHttpClient.layer,
      Layer.succeed(FetchHttpClient.RequestInit, { redirect: "error" }),
    ),
  ),
);
