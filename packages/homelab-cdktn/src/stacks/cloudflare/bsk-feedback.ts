import type { TerraformStack } from "cdktn";
import { Ruleset } from "#generated/providers/cloudflare/ruleset/index.ts";
import type { Zone } from "#generated/providers/cloudflare/zone/index.ts";

/** Use the form's dedicated submit path so the zone rule works on Cloudflare Free. */
export function bskFeedbackRateLimit(
  stack: TerraformStack,
  zone: Zone,
): Ruleset {
  return new Ruleset(stack, "better_skill_capped_feedback_rate_limit", {
    zoneId: zone.id,
    name: "Better Skill Capped feedback",
    kind: "zone",
    phase: "http_ratelimit",
    rules: [
      {
        ref: "bsk_feedback_per_ip",
        description:
          "Limit submissions to the Better Skill Capped feedback form",
        enabled: true,
        expression: 'http.request.uri.path eq "/submit-bsk-feedback"',
        action: "block",
        ratelimit: {
          characteristics: ["cf.colo.id", "ip.src"],
          period: 10,
          requestsPerPeriod: 3,
          mitigationTimeout: 10,
        },
      },
    ],
  });
}
