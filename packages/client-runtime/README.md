# Client Runtime

Shared client behavior for web and mobile. Public APIs are organized by package subpath (see `package.json` `exports`; there is intentionally no root or broad `state` barrel export).

## Dependency direction

Platform applications provide `platform` services. `connection` composes those capabilities with `authorization`, `relay`, and `rpc` to supervise environment sessions. Independent `state/<domain>` modules consume the connection registry and expose focused state or Atom constructors to application-owned runtimes.

`voice-input` binds transcription preparation to a single cancellation signal; applications provide recorder events, permissions, native transcription implementations, and presentation.
