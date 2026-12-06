import { TerraformIterator, TerraformOutput, Token } from "cdktn";
import type { TerraformStack } from "cdktn";
import { domainRegistry } from "homelab/src/domain-registry.ts";
import { DnsRecord } from "#generated/providers/cloudflare/dns-record/index.ts";
import { DomainBaseline } from "#src/stacks/cloudflare/domain-baseline.ts";
import { TUNNEL } from "#src/stacks/cloudflare/records.ts";
import { MANAGED_DOMAINS, zoneResource } from "#src/stacks/cloudflare/zones.ts";
import type { Zones } from "#src/stacks/cloudflare/zones.ts";

/** The zone whose existing certificate-alert recipient is retained. */
const CT_RECIPIENT_RETAINED = "better-skill-capped.com";
/** The Cloudflare Registrar zone adopted through the normal CI apply. */
const STATICALLY_TYPED_ZONE_ID = "d4036b55fca60ca5f998866309e951d8";

/**
 * The shared security and mail baseline of every managed zone: one
 * {@link DomainBaseline} per domain of
 * `packages/homelab/src/domain-registry.json`, which is read here, at
 * synthesis. After changing the registry, re-synthesize and commit the
 * regenerated `cloudflare/main.tf.json`.
 */
export function domainBaseline(
  stack: TerraformStack,
  zones: Zones,
): DomainBaseline[] {
  const domains = Object.keys(domainRegistry.domains).toSorted();
  if (domains.join("\n") !== MANAGED_DOMAINS.toSorted().join("\n"))
    throw new Error(
      "Every Cloudflare zone must have exactly one domain registry entry and baseline binding.",
    );

  new TerraformOutput(stack, "managed_domains", {
    description: "Domains covered by the shared security and mail baseline.",
    value: domains,
  });

  const baselines = MANAGED_DOMAINS.map((domain) => {
    const entry = domainRegistry.domains[domain];
    if (entry === undefined)
      throw new Error(`${domain} has no domain registry entry`);
    const baseline = new DomainBaseline(stack, {
      domain,
      zoneId: zones[domain].id,
      resourcePrefix: zoneResource(domain),
      fastmailReady: entry.fastmailReady,
      wildcardMail: entry.wildcardMail,
      tls13: entry.tls13,
      mtaStsPublished: entry.mtaStsPublished,
      // This zone already has an alert recipient; retain it.
      ctAlertRecipient:
        domain === CT_RECIPIENT_RETAINED ? null : "root@sjer.red",
      mailPolicy: domainRegistry.mailPolicy,
      tunnelTarget: TUNNEL,
    });
    if (domain === "statically-typed.com") adoptStaticallyTyped(baseline);
    return baseline;
  });

  // Authorize aggregate reports to dmarc@sjer.red from every managed external
  // domain.
  const external = TerraformIterator.fromList(
    domains.filter((domain) => domain !== "sjer.red"),
  );
  new DnsRecord(stack, "dmarc_report", {
    forEach: external,
    zoneId: zones["sjer.red"].id,
    ttl: 1,
    name: `${Token.asString(external.key)}._report._dmarc`,
    type: "TXT",
    content: "v=DMARC1",
  });

  return baselines;
}

/**
 * statically-typed.com was adopted straight into the baseline, so the
 * settings every other zone moved in from its root are imported instead. The
 * zone itself is imported in `zones.ts`.
 */
function adoptStaticallyTyped(baseline: DomainBaseline): void {
  baseline.minTlsVersion.importFrom(
    `${STATICALLY_TYPED_ZONE_ID}/min_tls_version`,
  );
  baseline.securityHeader.importFrom(
    `${STATICALLY_TYPED_ZONE_ID}/security_header`,
  );
  baseline.dnssec.importFrom(STATICALLY_TYPED_ZONE_ID);
}
