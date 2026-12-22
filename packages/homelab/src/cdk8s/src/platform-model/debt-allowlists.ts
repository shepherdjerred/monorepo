import type { RuleId } from "./rules.ts";

/**
 * Debt allowlists for the "rendered on both sides" rules (`rules.ts`).
 *
 * Each set is the exceptions to one rule as of the day the platform model was
 * introduced: facts Kubernetes and OpenTofu disagree about today. The test
 * enforces both directions, like `fleet-policy/debt-allowlists.ts`: a
 * disagreement that is not listed fails, and a listed entry that no longer
 * disagrees fails until it is deleted. So these lists only shrink. Do not add
 * an entry to make a new hostname, site, service or credential pass; declare
 * it in `platform-model.json` and render it on both sides.
 */
export const DEBT: Readonly<Record<RuleId, ReadonlySet<string>>> = {
  publicHostnamesWithoutTunnelBinding: new Set(),

  /** Hostnames with a TunnelBinding whose DNS record is not a tunnel CNAME. */
  publicHostnamesWithoutTunnelRecord: new Set([
    // The record is an unproxied CNAME to ipv4.ddns.sjer.red, so the name
    // resolves to the arcade edge directly and the tunnel route is unused.
    "arcade.sjer.red",
    // Retired: the apex is a placeholder AAAA behind an edge redirect. The
    // binding and the static site were kept for the cutover release.
    "clauderon.com",
  ]),

  tunnelBindingsWithoutDefinition: new Set(),

  /** Tunnel CNAMEs that no TunnelBinding routes to a Service. */
  tunnelRecordsWithoutDefinition: new Set(),

  staticSitesWithoutCaddySite: new Set(),

  staticSitesWithoutBucket: new Set(),

  /** Buckets whose expiry rule matches no static site. */
  bucketsWithMismatchedExpiry: new Set([
    // Retained assets of the retired Astro portal; no site serves the bucket.
    "ts-mc",
  ]),

  zonesWithMismatchedImmutableCache: new Set(),

  tailnetServicesNotRendered: new Set(),
  tailnetDevicesWithoutDefinition: new Set(),
  tailnetTagsMismatched: new Set(),

  /** Tailnet names mentioned on one side that no workload publishes. */
  tailnetNamesWithoutDefinition: new Set([
    // A Turnstile widget domain for the beta forum, which has no release and
    // so renders no ingress.
    "opentofu cloudflare: storm-forum-beta.tailnet-1a49.ts.net",
  ]),

  scopedCredentialsWithoutWriter: new Set(),
  onePasswordWritersWithoutDefinition: new Set(),

  /**
   * Credentials a stack writes that no OnePasswordItem names by title. All
   * cluster-consumed scoped credentials are linked by title and operator-only
   * credentials declare `consumer: "external"`.
   */
  scopedCredentialsWithoutKubernetesReference: new Set([
    // Staged retirement: Scout pods now route Anthropic through llm-gateway;
    // keep the federation items in tofu until pods roll over and the stack retires them.
    "llm-anthropic-federation-scout-beta",
    "llm-anthropic-federation-scout-prod",
  ]),

  bucketConsumersNotRendered: new Set(),
  bucketEnvironmentWithoutDefinition: new Set(),
  bucketConsumersWithoutBucket: new Set(),

  /**
   * Buckets with no declared static site, workload consumer, or external owner.
   */
  bucketsWithoutConsumer: new Set(),

  onePasswordItemsOutsideVault: new Set(),
  stateBackendsOffTailnetEndpoint: new Set(),
  seaweedfsEndpointsMismatched: new Set(),
};
