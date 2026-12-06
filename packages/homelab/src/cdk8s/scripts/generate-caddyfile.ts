#!/usr/bin/env bun
/**
 * Generates the Caddyfile for S3 static sites.
 * Used for CI validation with caddy validate.
 */
import { generateCaddyfile } from "@shepherdjerred/homelab/cdk8s/src/misc/s3-static-site.ts";
import { mailPolicyHosts } from "homelab/src/domain-registry.ts";
import {
  staticSites,
  S3_ENDPOINT,
  INDEXNOW_KEY,
} from "@shepherdjerred/homelab/cdk8s/src/resources/s3-static-sites/sites.ts";

const caddyfile = generateCaddyfile({
  sites: staticSites,
  mailPolicies: mailPolicyHosts,
  s3Endpoint: S3_ENDPOINT,
  indexNowKey: INDEXNOW_KEY,
});

// Write the Caddyfile to stdout or a file
const outputPath = process.argv[2] ?? "-";
if (outputPath === "-") {
  console.log(caddyfile);
} else {
  await Bun.write(outputPath, caddyfile);
  console.error(`Caddyfile written to ${outputPath}`);
}
