import type { TerraformStack } from "cdktn";
import { Ruleset } from "#generated/providers/cloudflare/ruleset/index.ts";
import type { Zone } from "#generated/providers/cloudflare/zone/index.ts";

/**
 * Stops a flood of Riot sign-ins before it reaches Scout, on every Scout stage.
 *
 * Starting one needs no account and writes a row, so Scout itself allows an
 * address 20 in five minutes. This allows 20 in ten seconds, so it refuses
 * only what Scout would refuse anyway. It does not count slow or widely spread
 * requests; Scout's own limits do that.
 *
 * Cloudflare Free allows one such rule per zone, matched by path alone, with
 * both times fixed at ten seconds.
 */
export function scoutSignInRateLimit(
  stack: TerraformStack,
  zone: Zone,
): Ruleset {
  return new Ruleset(stack, "scout_for_lol_sign_in_rate_limit", {
    zoneId: zone.id,
    name: "Scout Riot sign-in",
    kind: "zone",
    phase: "http_ratelimit",
    rules: [
      {
        ref: "scout_riot_sign_in_per_ip",
        description: "Limit how often one address can start Riot sign-in",
        enabled: true,
        expression: 'http.request.uri.path eq "/api/auth/riot/sign-in/start"',
        action: "block",
        ratelimit: {
          characteristics: ["cf.colo.id", "ip.src"],
          period: 10,
          requestsPerPeriod: 20,
          mitigationTimeout: 10,
        },
      },
    ],
  });
}
