import type { AgyFailoverTrigger, OrchestrationV2ProviderFailureClass } from "@t3tools/contracts";

const USAGE_LIMIT_PATTERN =
  /(?:usage[\s_-]*limit|quota[\s_-]*exceeded|out of (?:credits|usage)|billing[\s_-]*limit|weekly[\s_-]*limit|5[\s_-]*hour[\s_-]*limit|credit balance|quota)/iu;
const RATE_LIMIT_PATTERN =
  /(?:rate[\s_-]*limit|too many requests|\b429\b|requests? per minute|tokens? per minute|\brpm\b|\btpm\b)/iu;
const TRANSIENT_ERROR_PATTERN =
  /(?:\b50[0234]\b|\b529\b|overloaded|service unavailable|temporarily unavailable|capacity|timed?[\s_-]*out|econnreset|etimedout|socket hang up|network error|connection reset|bad gateway|gateway timeout)/iu;

/**
 * Normalizes provider failure metadata across all T3 Code provider adapters into a
 * failover trigger category, or `null` for non-failoverable errors (permissions, validation).
 */
export function classifyFailoverError(input: {
  readonly errorClass?: OrchestrationV2ProviderFailureClass | null | undefined;
  readonly message?: string | null | undefined;
  readonly code?: string | null | undefined;
}): AgyFailoverTrigger | null {
  if (input.errorClass === "permission_error" || input.errorClass === "validation_error") {
    return null;
  }
  const haystack = `${input.code ?? ""} ${input.message ?? ""}`.trim();
  if (input.errorClass === "usage_limit") {
    return RATE_LIMIT_PATTERN.test(haystack) && !USAGE_LIMIT_PATTERN.test(haystack)
      ? "rate_limit"
      : "usage_limit";
  }
  if (RATE_LIMIT_PATTERN.test(haystack)) {
    return "rate_limit";
  }
  if (USAGE_LIMIT_PATTERN.test(haystack)) {
    return "usage_limit";
  }
  if (input.errorClass === "transport_error" || TRANSIENT_ERROR_PATTERN.test(haystack)) {
    return "transient_error";
  }
  return null;
}
