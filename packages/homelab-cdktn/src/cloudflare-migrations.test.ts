import { describe, expect, test } from "vitest";
import { z } from "zod";
import { domainRegistry } from "homelab/src/domain-registry.ts";
import { useSynthesizedApp } from "#src/testing.ts";

const STATICALLY_TYPED = "d4036b55fca60ca5f998866309e951d8";

const BlockSchema = z.record(z.string(), z.unknown());
const ConfigurationSchema = z.looseObject({
  resource: z.record(z.string(), z.record(z.string(), BlockSchema)),
  import: z.array(z.strictObject({ to: z.string(), id: z.string() })),
  moved: z.array(z.strictObject({ from: z.string(), to: z.string() })),
  removed: z.array(BlockSchema).optional(),
});

const readStack = useSynthesizedApp();
const cloudflare = () => readStack("cloudflare", ConfigurationSchema);

const DOMAINS = Object.keys(domainRegistry.domains);
const CACHED_ZONES = [
  "better-skill-capped.com",
  "scout-for-lol.com",
  "sjer.red",
];
/** `sjer.red` is `sjer_red`, the resource name of its zone. */
const zoneResource = (domain: string) => domain.replaceAll(/[.-]/gu, "_");
const zoneId = (domain: string) =>
  `\${cloudflare_zone.${zoneResource(domain)}.id}`;
const sorted = (blocks: { to: string; id: string }[]) =>
  blocks.toSorted((left, right) => left.to.localeCompare(right.to));

/** Every managed address the configuration declares, `for_each` expanded. */
function declaredAddresses(
  resource: z.infer<typeof ConfigurationSchema>["resource"],
): string[] {
  return Object.entries(resource).flatMap(([type, byName]) =>
    Object.entries(byName).flatMap(([name, attributes]) => {
      if (attributes["for_each"] === undefined) return [`${type}.${name}`];
      // The one iterated resource: a DMARC report record per external domain.
      expect(`${type}.${name}`).toBe("cloudflare_dns_record.dmarc_report");
      return DOMAINS.filter((domain) => domain !== "sjer.red").map(
        (domain) => `${type}.${name}["${domain}"]`,
      );
    }),
  );
}

describe("cloudflare state migrations", () => {
  test("static cache modules move to declared root addresses, and nothing is orphaned", () => {
    const { moved, removed, resource } = cloudflare();
    const declared = declaredAddresses(resource);
    const expectedMoves = CACHED_ZONES.flatMap((zone) => [
      {
        from: `module.${zoneResource(zone)}_static_cache.cloudflare_ruleset.static_asset_cache`,
        to: `cloudflare_ruleset.${zoneResource(zone)}_static_cache`,
      },
      {
        from: `module.${zoneResource(zone)}_static_cache.cloudflare_tiered_cache.smart`,
        to: `cloudflare_tiered_cache.${zoneResource(zone)}_static_cache`,
      },
    ]);
    expect(moved.toSorted((a, b) => a.from.localeCompare(b.from))).toEqual(
      expectedMoves.toSorted((a, b) => a.from.localeCompare(b.from)),
    );
    for (const { to } of moved) expect(declared, to).toContain(to);
    expect(removed).toBeUndefined();
  });

  test("adopts every object the stack imports, at its root address", () => {
    const { import: imports, resource } = cloudflare();
    const declared = declaredAddresses(resource);
    for (const { to } of imports) expect(declared, to).toContain(to);
    const baseline = DOMAINS.flatMap((domain) => {
      const prefix = `${zoneResource(domain)}_baseline`;
      const setting = (name: string) =>
        `cloudflare_zone_setting.${prefix}_${name}`;
      const retained = domain === "better-skill-capped.com";
      return [
        { to: setting("https"), id: `${zoneId(domain)}/always_use_https` },
        { to: setting("ssl"), id: `${zoneId(domain)}/ssl` },
        { to: setting("tls_1_3"), id: `${zoneId(domain)}/tls_1_3` },
        {
          to: `cloudflare_ct_alerting.${prefix}_${retained ? "ct_existing" : "ct"}`,
          id: zoneId(domain),
        },
      ];
    });
    expect(sorted(imports)).toEqual(
      sorted([
        {
          to: "cloudflare_zone.statically_typed_com",
          id: STATICALLY_TYPED,
        },
        {
          to: "cloudflare_dns_record.sjer_red_cname_posthog",
          id: "879487f81194d63121d0b8dddd16f08f/cf96abd1cc751274baa8e16df54e2b45",
        },
        {
          to: "cloudflare_r2_bucket.sjerred",
          id: "${nonsensitive(var.cloudflare_account_id)}/sjerred/default",
        },
        {
          to: "cloudflare_r2_bucket.ts_mc",
          id: "${nonsensitive(var.cloudflare_account_id)}/ts-mc/default",
        },
        {
          to: "cloudflare_ruleset.bulk_redirects",
          id: "accounts/48948ed6cd40d73e34d27f0cc10e595f/ea1ab5d0737441118d227236662533ac",
        },
        ...baseline,
        // statically-typed.com was adopted straight into the baseline.
        {
          to: "cloudflare_zone_setting.statically_typed_com_baseline_min_tls_version",
          id: `${STATICALLY_TYPED}/min_tls_version`,
        },
        {
          to: "cloudflare_zone_setting.statically_typed_com_baseline_security_header",
          id: `${STATICALLY_TYPED}/security_header`,
        },
        {
          to: "cloudflare_zone_dnssec.statically_typed_com_baseline_dnssec",
          id: STATICALLY_TYPED,
        },
      ]),
    );
  });
});
