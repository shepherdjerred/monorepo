import type { Construct } from "constructs";
import { DataResource } from "cdktn";
import type { LocalExecProvisioner } from "cdktn";
import type { S3Bucket } from "#generated/providers/aws/s3-bucket/index.ts";
import { STATE_ENDPOINT } from "#src/homelab-stack.ts";
import { immutablePrefixesByBucket } from "homelab/src/platform-model.ts";

/**
 * Expire old content-hashed assets 90 days after they were last written. The
 * (now-removed) CI site deploy uploaded these prefixes with a 1-year
 * `immutable` Cache-Control and WITHOUT `--delete`, so a deploy never 404s a
 * hashed chunk that a still-open browser tab references. Any future manual
 * deploy should follow the same convention: re-upload the current build's
 * hashed files (fresh mtime resets their age) so only prior builds' hashes
 * age out.
 *
 * The prefixes are each static site's `immutablePrefixes` in the platform
 * model (`packages/homelab/src/platform-model.json`), which the `cloudflare`
 * stack caches as immutable. A site with none there has no rule here:
 * non-hashed sites (resume, webring), and `scout-design-system`, whose
 * Storybook chunks share the `assets/` prefix with the unhashed Scout game
 * art, fonts, and theme bootstrap that scoutAssetsPlugin copies in, so an
 * immutable rule there would pin those forever.
 */
export function staticSiteImmutablePrefixes(): Record<
  string,
  readonly string[]
> {
  return {
    ...Object.fromEntries(immutablePrefixesByBucket()),
    ...RETAINED_IMMUTABLE_PREFIXES,
  };
}

/**
 * Expiry rules of buckets no static site serves, so the model has no site to
 * declare them on. The both-sides test lists each as debt
 * (`cdk8s/src/platform-model/debt-allowlists.ts`).
 */
const RETAINED_IMMUTABLE_PREFIXES = {
  // Retained assets from the retired Astro portal; no active site deploys here.
  "ts-mc": ["_astro/"],
} as const;

/** The lifecycle call every expiry provisioner opens with. */
export const PUT_LIFECYCLE = [
  "aws s3api put-bucket-lifecycle-configuration \\",
  '  --bucket "${self.input.bucket}" \\',
  '  --endpoint-url "${self.input.endpoint_url}" \\',
];

/**
 * The `input` of a provisioner-bearing `terraform_data`, also as its
 * `triggers_replace`. A provisioner runs only when the resource is created or
 * replaced, and a changed `input` is an in-place update that never re-runs it,
 * so every value the script depends on must also force replacement. Every
 * provisioner script here is idempotent (a bucket lifecycle PUT or an
 * overwriting `aws s3 cp`), so a replacement is safe to repeat.
 */
export function rerunOnChange<const Values extends Record<string, unknown>>(
  values: Values,
): { input: Values; triggersReplace: Values } {
  return { input: values, triggersReplace: values };
}

type ExpiryRule = {
  readonly days: number;
  /** The lifecycle rule's `ID`. */
  readonly rule: string;
  /** Key prefix the rule covers; empty for every object. */
  readonly prefix: string;
};

/**
 * A bucket's whole lifecycle configuration. `put-bucket-lifecycle-configuration`
 * replaces the bucket's entire configuration, so every rule of a bucket is
 * declared here, in one call; a second `expiry` for the same bucket would
 * silently drop the first one's rules.
 */
export type Expiry = {
  readonly bucket: S3Bucket;
  readonly rules: readonly [ExpiryRule, ...ExpiryRule[]];
};

/**
 * `terraform_data.<id>`: the lifecycle configuration of a bucket, expiring
 * its objects under each rule's prefix after the rule's days. A bucket with
 * one rule keeps its `expire_days` input and inline JSON; a bucket with
 * several takes its configuration as one `jsonencode`d `rules` input, the
 * shape of the static-site asset lifecycle.
 */
export function declareExpiry(
  scope: Construct,
  id: string,
  expiry: Expiry,
  deploy: (lines: readonly string[]) => LocalExecProvisioner,
): void {
  const [only, ...more] = expiry.rules;
  if (more.length === 0) {
    new DataResource(scope, id, {
      ...rerunOnChange({
        bucket: expiry.bucket.id,
        expire_days: only.days,
        endpoint_url: STATE_ENDPOINT,
      }),
      provisioners: [
        deploy([
          ...PUT_LIFECYCLE,
          "  --lifecycle-configuration '{",
          '    "Rules": [{',
          `      "ID": "${only.rule}",`,
          '      "Status": "Enabled",',
          `      "Filter": {"Prefix": "${only.prefix}"},`,
          '      "Expiration": {"Days": ${self.input.expire_days}}',
          "    }]",
          "  }'",
        ]),
      ],
    });
    return;
  }
  const rules = expiry.rules
    .map(
      (rule) =>
        `{ ID = "${rule.rule}", Status = "Enabled", Filter = { Prefix = "${rule.prefix}" }, Expiration = { Days = ${rule.days.toString()} } }`,
    )
    .join(", ");
  new DataResource(scope, id, {
    ...rerunOnChange({
      bucket: expiry.bucket.id,
      endpoint_url: STATE_ENDPOINT,
      // Re-runs the provisioner whenever a rule, prefix or TTL changes.
      rules: `\${jsonencode({ Rules = [${rules}] })}`,
    }),
    provisioners: [
      deploy([
        ...PUT_LIFECYCLE,
        "  --lifecycle-configuration '${self.input.rules}'",
      ]),
    ],
  });
}
