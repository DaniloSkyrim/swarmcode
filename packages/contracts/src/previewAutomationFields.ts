import * as Schema from "effect/Schema";

import { PreviewTabId } from "./preview.ts";

export const OptionalTimeoutMs = Schema.optional(
  Schema.Int.check(Schema.isGreaterThan(0)).check(Schema.isLessThanOrEqualTo(60_000)),
).annotate({ description: "Default 15000." });

export const PreviewAutomationTabTargetFields = {
  tabId: Schema.optional(PreviewTabId),
};
