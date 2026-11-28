import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { fetchJson, readJson } from "./io.ts";

const Runtime = Schema.Struct({
  pid: Schema.Int,
  port: Schema.Int,
  serverVersion: Schema.String,
  serviceManaged: Schema.optional(Schema.Boolean),
});
const Descriptor = Schema.Struct({ serverVersion: Schema.String });

export const readRuntime = (state: string) =>
  Effect.flatMap(Path.Path, (path) => readJson(Runtime, path.join(state, "server-runtime.json")));

/**
 * The healthy server of the build at `version`, or undefined. `owns` ties the runtime record's
 * process to that build, so a server of another install or an older build never counts.
 */
export const serverHealth = Effect.fn("r3Update.serverHealth")(function* <E, R>(
  state: string,
  version: string,
  owns: (pid: number) => Effect.Effect<boolean, E, R>,
) {
  const runtime = yield* readRuntime(state);
  if (
    !runtime ||
    runtime.serviceManaged ||
    runtime.port < 1 ||
    runtime.port > 65535 ||
    runtime.pid < 1 ||
    runtime.serverVersion !== version
  )
    return undefined;
  if (!(yield* owns(runtime.pid))) return undefined;
  const url = `http://127.0.0.1:${runtime.port}`;
  const descriptor = yield* fetchJson(`${url}/.well-known/t3/environment`).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Descriptor)),
    Effect.orElseSucceed(() => undefined),
  );
  return descriptor?.serverVersion === version ? { ...runtime, url } : undefined;
});
