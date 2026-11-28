import { assert, it } from "@effect/vitest";

import { boundedHeaders, redactBodyPreview } from "./BrowserDiagnostics.ts";

it("redacts credential headers and keeps the rest", () => {
  assert.deepStrictEqual(
    boundedHeaders({
      Authorization: "Bearer a",
      "x-api-key": "k",
      "X-CSRF-Token": "c",
      "proxy-authorization": "p",
      "set-cookie": "s",
      "content-type": "application/json",
      ":authority": "example.com",
    }),
    {
      Authorization: "<REDACTED>",
      "x-api-key": "<REDACTED>",
      "X-CSRF-Token": "<REDACTED>",
      "proxy-authorization": "<REDACTED>",
      "set-cookie": "<REDACTED>",
      "content-type": "application/json",
      ":authority": "example.com",
    },
  );
});

it("masks credential fields in JSON body previews, even when truncated", () => {
  assert.strictEqual(
    redactBodyPreview(
      '{"access_token":"abc\\"def","expires_in":3600,"author":"Ann","sessionId":12345,"max_tokens":8,"refresh_tok',
    ),
    '{"access_token":"<REDACTED>","expires_in":3600,"author":"Ann","sessionId":"<REDACTED>","max_tokens":8,"refresh_tok',
  );
});
