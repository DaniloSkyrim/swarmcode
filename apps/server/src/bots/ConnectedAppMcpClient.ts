import type { BotConnectedAppAuthHeaderContract } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

/** Where a connected app's MCP server lives, and the credential the user saved for it. */
export interface ConnectedAppEndpoint {
  readonly url: string;
  readonly bearerToken?: string | undefined;
  readonly authHeader?: BotConnectedAppAuthHeaderContract | undefined;
}

export interface ConnectedAppConnectionTestResult {
  readonly ok: boolean;
  readonly toolCount: number;
  readonly readOnlyCount: number;
  readonly latencyMs: number;
  readonly error?: string | undefined;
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
    readonly testConnection: (
      endpoint: ConnectedAppEndpoint,
    ) => Effect.Effect<ConnectedAppConnectionTestResult>;
  }
>()("t3/bots/ConnectedAppMcpClient") {}

const PROTOCOL_VERSION = "2025-06-18";
const HANDSHAKE_TIMEOUT = Duration.seconds(20);
const CALL_TIMEOUT = Duration.minutes(5);
const DELETE_TIMEOUT = Duration.seconds(3);
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_TOOL_PAGES = 20;
const MAX_TOOLS = 2_000;
const TOOL_LIST_CACHE_TTL_MS = 30_000;
const SESSION_IDLE_TTL_MS = 5 * 60_000;
const MAX_POOLED_SESSIONS = 32;
const MAX_CACHED_TOOL_LISTS = 32;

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
const isConnectedAppMcpError = Schema.is(ConnectedAppMcpError);

const rpc = (id: number, method: string, params: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params });
const INITIALIZE = rpc(0, "initialize", {
  protocolVersion: PROTOCOL_VERSION,
  capabilities: {},
  clientInfo: { name: "r3code-bots", version: "1" },
});
const slow = failure("The app's MCP server did not answer in time.");
const authRejected = failure(
  "The app's MCP server refused the saved credential. Reconnect the app in Bots → Connected apps.",
);
const INITIALIZED = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const authHeadersFor = (endpoint: ConnectedAppEndpoint): Readonly<Record<string, string>> => {
  if (endpoint.bearerToken === undefined) return {};
  return endpoint.authHeader === "x-consumer-api-key"
    ? { "x-consumer-api-key": endpoint.bearerToken }
    : { authorization: `Bearer ${endpoint.bearerToken}` };
};

const sha256Hex = (value: string) =>
  Effect.promise(async () => {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", textEncoder.encode(value));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  });

const endpointCacheKey = (endpoint: ConnectedAppEndpoint) =>
  Effect.map(
    endpoint.bearerToken === undefined ? Effect.succeed("") : sha256Hex(endpoint.bearerToken),
    (tokenHash) => `${endpoint.url}\0${endpoint.authHeader ?? "authorization"}\0${tokenHash}`,
  );

const drainResponse = (response: HttpClientResponse.HttpClientResponse) =>
  Stream.runDrain(response.stream).pipe(
    Effect.timeoutOption(DELETE_TIMEOUT),
    Effect.asVoid,
    Effect.ignoreCause,
  );

const readBoundedResponseText = (
  response: HttpClientResponse.HttpClientResponse,
  timeout: Duration.Duration,
): Effect.Effect<string, ConnectedAppMcpError> => {
  const contentLength = Number(response.headers["content-length"]);
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    return Stream.take(response.stream, 1).pipe(
      Stream.runDrain,
      Effect.timeoutOption(DELETE_TIMEOUT),
      Effect.asVoid,
      Effect.ignoreCause,
      Effect.andThen(
        Effect.fail(failure("The app's MCP server sent a response exceeding the 4 MiB limit.")),
      ),
    );
  }
  return Effect.gen(function* () {
    const chunks: Array<Uint8Array> = [];
    let totalBytes = 0;
    yield* Stream.runForEach(response.stream, (chunk) =>
      Effect.suspend(() => {
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          return Effect.fail(
            failure("The app's MCP server sent a response exceeding the 4 MiB limit."),
          );
        }
        chunks.push(chunk);
        return Effect.void;
      }),
    ).pipe(
      Effect.mapError((error) =>
        isConnectedAppMcpError(error)
          ? error
          : failure("Failed while reading the app's MCP server response."),
      ),
    );
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return textDecoder.decode(merged);
  }).pipe(Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.fail(slow) }));
};

interface PooledSession {
  readonly instanceId: number;
  readonly endpoint: ConnectedAppEndpoint;
  readonly sessionId: string | undefined;
  lastUsedAtMs: number;
  activeRequests: number;
  closeWhenIdle: boolean;
}

interface CachedToolList {
  readonly tools: ReadonlyArray<RemoteTool>;
  readonly expiresAtMs: number;
}

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const serviceScope = yield* Effect.scope;
  const sessions = new Map<string, PooledSession>();
  const toolListCache = new Map<string, CachedToolList>();
  const inFlightSessions = new Map<
    string,
    Deferred.Deferred<Exit.Exit<PooledSession, ConnectedAppMcpError>>
  >();
  const inFlightToolLists = new Map<
    string,
    Deferred.Deferred<Exit.Exit<ReadonlyArray<RemoteTool>, ConnectedAppMcpError>>
  >();
  let nextRpcId = 1;
  let nextSessionInstanceId = 1;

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
            ...authHeadersFor(endpoint),
            ...headers,
          }),
          HttpClientRequest.setBody(HttpBody.text(body, "application/json")),
        ),
      )
      .pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Connected app MCP HTTP request failed", {
            url: endpoint.url,
            cause,
          }),
        ),
        Effect.mapError(() => failure("The app's MCP server could not be reached.")),
      );

  const closeSession = (entry: PooledSession) => {
    if (entry.sessionId === undefined) return Effect.void;
    return httpClient
      .execute(
        HttpClientRequest.delete(entry.endpoint.url).pipe(
          HttpClientRequest.setHeaders({
            ...authHeadersFor(entry.endpoint),
            "mcp-protocol-version": PROTOCOL_VERSION,
            "mcp-session-id": entry.sessionId,
          }),
        ),
      )
      .pipe(
        Effect.flatMap(drainResponse),
        Effect.timeoutOption(DELETE_TIMEOUT),
        Effect.asVoid,
        Effect.ignoreCause,
      );
  };

  const closeSessionInBackground = (entry: PooledSession) =>
    entry.sessionId === undefined
      ? Effect.void
      : closeSession(entry).pipe(Effect.forkIn(serviceScope), Effect.asVoid);

  const retireSession = (entry: PooledSession) => {
    if (entry.activeRequests > 0) {
      entry.closeWhenIdle = true;
      return Effect.void;
    }
    return closeSessionInBackground(entry);
  };

  const releaseSessionUse = (entry: PooledSession) =>
    Effect.suspend(() => {
      entry.activeRequests = Math.max(0, entry.activeRequests - 1);
      if (entry.activeRequests === 0 && entry.closeWhenIdle) {
        entry.closeWhenIdle = false;
        return closeSessionInBackground(entry);
      }
      return Effect.void;
    });

  yield* Effect.addFinalizer(() =>
    Effect.forEach([...sessions.values()], closeSession, { concurrency: 4, discard: true }).pipe(
      Effect.tap(() => Effect.sync(() => sessions.clear())),
    ),
  );

  const openSession = Effect.fn("ConnectedAppMcpClient.openSession")(function* (
    endpoint: ConnectedAppEndpoint,
  ) {
    const initialized = yield* post(endpoint, INITIALIZE).pipe(
      Effect.timeoutOrElse({ duration: HANDSHAKE_TIMEOUT, orElse: () => Effect.fail(slow) }),
    );
    if (initialized.status === 401 || initialized.status === 403) {
      yield* drainResponse(initialized);
      return yield* authRejected;
    }
    if (initialized.status < 200 || initialized.status >= 300) {
      yield* drainResponse(initialized);
      return yield* failure(
        `The app's MCP server refused to start a session (HTTP ${initialized.status}).`,
      );
    }
    const handshakeText = yield* readBoundedResponseText(initialized, HANDSHAKE_TIMEOUT).pipe(
      Effect.orElseSucceed(() => ""),
    );
    const handshake = responseFor(initialized.headers["content-type"], handshakeText, 0);
    if (handshake?.error !== undefined) {
      return yield* failure(`The app's MCP server failed to start: ${handshake.error.message}`);
    }
    const sessionId = initialized.headers["mcp-session-id"];
    const sessionHeaders: Readonly<Record<string, string>> = {
      "mcp-protocol-version": PROTOCOL_VERSION,
      ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
    };
    const ack = yield* post(endpoint, INITIALIZED, sessionHeaders).pipe(
      Effect.timeoutOrElse({ duration: HANDSHAKE_TIMEOUT, orElse: () => Effect.fail(slow) }),
    );
    yield* drainResponse(ack);
    if (ack.status === 401 || ack.status === 403) return yield* authRejected;
    const nowMs = yield* Clock.currentTimeMillis;
    const instanceId = nextSessionInstanceId;
    nextSessionInstanceId += 1;
    return {
      instanceId,
      endpoint,
      sessionId,
      lastUsedAtMs: nowMs,
      activeRequests: 0,
      closeWhenIdle: false,
    } satisfies PooledSession;
  });

  const touchSessionLru = (key: string, entry: PooledSession, nowMs: number) => {
    entry.lastUsedAtMs = nowMs;
    sessions.delete(key);
    sessions.set(key, entry);
  };

  const acquireSession = Effect.fnUntraced(function* (
    key: string,
    endpoint: ConnectedAppEndpoint,
    forceFresh: boolean,
  ) {
    let shouldForceFresh = forceFresh;
    while (true) {
      const nowMs = yield* Clock.currentTimeMillis;
      const existing = sessions.get(key);
      if (existing !== undefined) {
        const expired = nowMs - existing.lastUsedAtMs > SESSION_IDLE_TTL_MS;
        if (!shouldForceFresh && !expired) {
          touchSessionLru(key, existing, nowMs);
          return existing;
        }
        sessions.delete(key);
        shouldForceFresh = false;
        yield* retireSession(existing);
      }
      const inFlight = inFlightSessions.get(key);
      if (inFlight !== undefined) {
        const leaderExit = yield* Deferred.await(inFlight);
        if (Exit.isSuccess(leaderExit)) return leaderExit.value;
        if (!Cause.hasInterruptsOnly(leaderExit.cause)) {
          return yield* Effect.failCause(leaderExit.cause);
        }
        continue;
      }
      const deferred = yield* Deferred.make<Exit.Exit<PooledSession, ConnectedAppMcpError>>();
      inFlightSessions.set(key, deferred);
      return yield* openSession(endpoint).pipe(
        Effect.tap((fresh) =>
          Effect.gen(function* () {
            if (fresh.sessionId !== undefined) {
              const displaced = sessions.get(key);
              if (displaced !== undefined && displaced.instanceId !== fresh.instanceId) {
                sessions.delete(key);
                yield* retireSession(displaced);
              }
              if (sessions.size >= MAX_POOLED_SESSIONS && !sessions.has(key)) {
                const oldestKey = sessions.keys().next().value;
                if (oldestKey !== undefined) {
                  const oldest = sessions.get(oldestKey);
                  sessions.delete(oldestKey);
                  if (oldest !== undefined) yield* retireSession(oldest);
                }
              }
              sessions.set(key, fresh);
            }
          }),
        ),
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (inFlightSessions.get(key) === deferred) {
              inFlightSessions.delete(key);
            }
          }).pipe(Effect.andThen(Deferred.succeed(deferred, exit).pipe(Effect.ignore))),
        ),
      );
    }
  });

  const invalidateSessionIfSame = (key: string, pooled: PooledSession) => {
    if (sessions.get(key)?.instanceId === pooled.instanceId) {
      sessions.delete(key);
    }
  };

  /** Sends one JSON-RPC request over a pooled session, retrying once on expired 404/410 sessions. */
  const request = Effect.fn("ConnectedAppMcpClient.request")(function* (
    endpoint: ConnectedAppEndpoint,
    method: string,
    params: unknown,
  ) {
    const key = yield* endpointCacheKey(endpoint);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const id = nextRpcId;
      nextRpcId += 1;
      const pooled = yield* acquireSession(key, endpoint, attempt > 0);
      pooled.activeRequests += 1;
      const outcome = yield* Effect.gen(function* () {
        const sessionHeaders: Readonly<Record<string, string>> = {
          "mcp-protocol-version": PROTOCOL_VERSION,
          ...(pooled.sessionId === undefined ? {} : { "mcp-session-id": pooled.sessionId }),
        };
        const response = yield* post(endpoint, rpc(id, method, params), sessionHeaders).pipe(
          Effect.timeoutOrElse({ duration: CALL_TIMEOUT, orElse: () => Effect.fail(slow) }),
        );
        if (response.status === 401 || response.status === 403) {
          yield* drainResponse(response);
          invalidateSessionIfSame(key, pooled);
          return yield* authRejected;
        }
        if (
          (response.status === 404 || response.status === 410) &&
          attempt === 0 &&
          pooled.sessionId !== undefined
        ) {
          yield* drainResponse(response);
          invalidateSessionIfSame(key, pooled);
          return { retry: true as const };
        }
        const text = yield* readBoundedResponseText(response, CALL_TIMEOUT);
        if (response.status < 200 || response.status >= 300) {
          const errorAnswer = responseFor(response.headers["content-type"], text, id);
          if (errorAnswer?.error !== undefined) return yield* failure(errorAnswer.error.message);
          return yield* failure(`The app's MCP server sent no answer (HTTP ${response.status}).`);
        }
        const answer = responseFor(response.headers["content-type"], text, id);
        if (answer === undefined) {
          return yield* failure(`The app's MCP server sent no answer (HTTP ${response.status}).`);
        }
        if (answer.error !== undefined) return yield* failure(answer.error.message);
        return { retry: false as const, result: answer.result };
      }).pipe(Effect.ensuring(releaseSessionUse(pooled)));
      if (outcome.retry) continue;
      return outcome.result;
    }
    return yield* failure("The app's MCP server session expired repeatedly.");
  });

  const listToolsUncached = Effect.fn("ConnectedAppMcpClient.listToolsUncached")(function* (
    endpoint: ConnectedAppEndpoint,
  ) {
    const collected: Array<RemoteTool> = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
      const result = yield* request(endpoint, "tools/list", cursor === undefined ? {} : { cursor });
      const decoded = yield* decodeTools(result).pipe(
        Effect.mapError(() => failure("The app's MCP server sent a tool list R3 cannot read.")),
      );
      for (const tool of decoded.tools) {
        collected.push(tool);
        if (collected.length >= MAX_TOOLS) return collected;
      }
      const next = decoded.nextCursor;
      if (next === undefined || next.length === 0 || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    }
    return collected;
  });

  const listTools: ConnectedAppMcpClient["Service"]["listTools"] = Effect.fn(
    "ConnectedAppMcpClient.listTools",
  )(function* (endpoint) {
    const key = yield* endpointCacheKey(endpoint);
    while (true) {
      const nowMs = yield* Clock.currentTimeMillis;
      const cached = toolListCache.get(key);
      if (cached !== undefined && cached.expiresAtMs > nowMs) {
        toolListCache.delete(key);
        toolListCache.set(key, cached);
        return cached.tools;
      }
      const inFlight = inFlightToolLists.get(key);
      if (inFlight !== undefined) {
        const leaderExit = yield* Deferred.await(inFlight);
        if (Exit.isSuccess(leaderExit)) return leaderExit.value;
        if (!Cause.hasInterruptsOnly(leaderExit.cause)) {
          return yield* Effect.failCause(leaderExit.cause);
        }
        continue;
      }
      const deferred =
        yield* Deferred.make<Exit.Exit<ReadonlyArray<RemoteTool>, ConnectedAppMcpError>>();
      inFlightToolLists.set(key, deferred);
      return yield* listToolsUncached(endpoint).pipe(
        Effect.tap((tools) =>
          Effect.gen(function* () {
            const completedAtMs = yield* Clock.currentTimeMillis;
            if (toolListCache.has(key)) {
              toolListCache.delete(key);
            } else if (toolListCache.size >= MAX_CACHED_TOOL_LISTS) {
              const oldestKey = toolListCache.keys().next().value;
              if (oldestKey !== undefined) toolListCache.delete(oldestKey);
            }
            toolListCache.set(key, { tools, expiresAtMs: completedAtMs + TOOL_LIST_CACHE_TTL_MS });
          }),
        ),
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (inFlightToolLists.get(key) === deferred) {
              inFlightToolLists.delete(key);
            }
          }).pipe(Effect.andThen(Deferred.succeed(deferred, exit).pipe(Effect.ignore))),
        ),
      );
    }
  });

  const testConnection: ConnectedAppMcpClient["Service"]["testConnection"] = Effect.fn(
    "ConnectedAppMcpClient.testConnection",
  )(function* (endpoint) {
    const startedAtMs = yield* Clock.currentTimeMillis;
    return yield* listToolsUncached(endpoint).pipe(
      Effect.flatMap((tools) =>
        Effect.map(Clock.currentTimeMillis, (finishedAtMs) => ({
          ok: true,
          toolCount: tools.length,
          readOnlyCount: tools.filter((tool) => tool.annotations?.readOnlyHint === true).length,
          latencyMs: Math.max(0, finishedAtMs - startedAtMs),
        })),
      ),
      Effect.catch((error) =>
        Effect.map(Clock.currentTimeMillis, (finishedAtMs) => ({
          ok: false,
          toolCount: 0,
          readOnlyCount: 0,
          latencyMs: Math.max(0, finishedAtMs - startedAtMs),
          error: error.message,
        })),
      ),
    );
  });

  return ConnectedAppMcpClient.of({
    listTools,
    callTool: Effect.fn("ConnectedAppMcpClient.callTool")(function* (endpoint, name, args) {
      const result = yield* request(endpoint, "tools/call", { name, arguments: args });
      return yield* decodeResult(result).pipe(
        Effect.mapError(() => failure("The app's MCP server sent a result R3 cannot read.")),
      );
    }),
    testConnection,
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

/** Runs a one-shot connection test when no shared ConnectedAppMcpClient layer is in context. */
export const testEndpointConnection = (
  endpoint: ConnectedAppEndpoint,
): Effect.Effect<ConnectedAppConnectionTestResult> =>
  Effect.flatMap(ConnectedAppMcpClient, (client) => client.testConnection(endpoint)).pipe(
    Effect.provide(layer),
  );
