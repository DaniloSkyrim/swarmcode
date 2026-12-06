// @effect-diagnostics nodeBuiltinImport:off - The test stands up a real MCP endpoint over node:http.
import * as NodeHttp from "node:http";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as ConnectedAppMcpClient from "./ConnectedAppMcpClient.ts";

const tools = [
  { name: "search", description: "Search mail", annotations: { readOnlyHint: true } },
  { name: "send", description: "Send mail" },
];

/** A streamable-HTTP MCP server; `sse` answers requests as server-sent events. */
const serve = (sse: boolean) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{
          readonly url: string;
          readonly server: NodeHttp.Server;
          seen: Array<string>;
        }>((resolve) => {
          const seen: Array<string> = [];
          const deletes: Array<string> = [];
          const server = NodeHttp.createServer((request, response) => {
            if (request.method === "DELETE") {
              deletes.push(String(request.headers["mcp-session-id"] ?? ""));
              response.writeHead(204).end();
              return;
            }
            let body = "";
            request.on("data", (chunk) => (body += chunk));
            request.on("end", () => {
              seen.push(
                `${request.headers.authorization ?? request.headers["x-consumer-api-key"] ?? ""} ${request.headers["mcp-session-id"] ?? ""}`,
              );
              const message = JSON.parse(body) as {
                id?: number;
                method: string;
                params?: { name?: string; cursor?: string };
              };
              if (message.id === undefined) {
                response.writeHead(202).end();
                return;
              }
              const result =
                message.method === "initialize"
                  ? {
                      protocolVersion: "2025-06-18",
                      capabilities: {},
                      serverInfo: { name: "mail" },
                    }
                  : message.method === "tools/list"
                    ? message.params?.cursor === "page-2"
                      ? { tools: [tools[1]!] }
                      : { tools: [tools[0]!], nextCursor: "page-2" }
                    : { content: [{ type: "text", text: `ran ${message.params?.name}` }] };
              const reply = JSON.stringify({ jsonrpc: "2.0", id: message.id, result });
              response.setHeader("mcp-session-id", "session-1");
              if (sse) {
                response.setHeader("content-type", "text/event-stream");
                response.end(
                  `event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: ${reply}\n\n`,
                );
              } else {
                response.setHeader("content-type", "application/json");
                response.end(reply);
              }
            });
          });
          server.listen(0, "127.0.0.1", () => {
            const address = server.address() as { port: number };
            resolve({ url: `http://127.0.0.1:${address.port}/mcp`, server, seen });
          });
        }),
    ),
    ({ server }) => Effect.promise(() => new Promise<void>((done) => server.close(() => done()))),
  );

it.effect.each([false, true])("lists and calls a connected app's tools (SSE: %s)", (sse) =>
  Effect.gen(function* () {
    const { url, seen } = yield* serve(sse);
    const client = yield* ConnectedAppMcpClient.ConnectedAppMcpClient;
    const endpoint = { url, bearerToken: "secret" };
    assert.deepStrictEqual(
      (yield* client.listTools(endpoint)).map((tool) => tool.name),
      ["search", "send"],
    );
    const result = yield* client.callTool(endpoint, "search", { query: "invoice" });
    assert.deepStrictEqual(result.content, [{ type: "text", text: "ran search" }]);
    // The handshake carries the credential; later requests reuse the session and paginate tools/list.
    assert.strictEqual(seen[0], "Bearer secret ");
    assert.strictEqual(seen.at(-1), "Bearer secret session-1");
    // Session pooling + tool-list pagination: initialize, initialized, page 1, page 2, callTool = 5 calls.
    assert.strictEqual(seen.length, 5);
    const testResult = yield* client.testConnection({
      url,
      bearerToken: "composio-key",
      authHeader: "x-consumer-api-key",
    });
    assert.isTrue(testResult.ok);
    assert.strictEqual(testResult.toolCount, 2);
    assert.strictEqual(testResult.readOnlyCount, 1);
    assert.isTrue(seen.some((entry) => entry.startsWith("composio-key ")));
  }).pipe(Effect.provide(ConnectedAppMcpClient.layer), Effect.scoped),
);

it("finds the answer among several server-sent events", () => {
  const text = `data: {"jsonrpc":"2.0","id":0,"result":{}}\n\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n`;
  assert.deepStrictEqual(ConnectedAppMcpClient.responseFor("text/event-stream", text, 1)?.result, {
    ok: true,
  });
  assert.isUndefined(ConnectedAppMcpClient.responseFor("application/json", "nope", 1));
});

it.effect("coalesces concurrent listTools and session handshakes for the same endpoint", () =>
  Effect.gen(function* () {
    const { url, seen } = yield* serve(false);
    const client = yield* ConnectedAppMcpClient.ConnectedAppMcpClient;
    const endpoint = { url, bearerToken: "secret" };
    const results = yield* Effect.all(
      [
        client.listTools(endpoint),
        client.listTools(endpoint),
        client.listTools(endpoint),
        client.listTools(endpoint),
      ],
      { concurrency: "unbounded" },
    );
    for (const listed of results) {
      assert.deepStrictEqual(
        listed.map((tool) => tool.name),
        ["search", "send"],
      );
    }
    // Single handshake + single paginated tools/list across all 4 concurrent callers:
    // initialize, initialized, page 1, page 2 = 4 calls total.
    assert.strictEqual(seen.length, 4);
  }).pipe(Effect.provide(ConnectedAppMcpClient.layer), Effect.scoped),
);
