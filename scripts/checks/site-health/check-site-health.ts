#!/usr/bin/env bun

import path from "node:path";
import {
  CloudflareTofuConfigSchema,
  checkCaddyOriginInvariants,
  checkCloudflareTofuInvariants,
} from "./check-site-health-infra.ts";
import {
  checkDynamicServiceInvariants,
  checkStaticSiteSourceInvariants,
} from "./check-site-health-sources.ts";
import {
  PlatformModelSchema,
  SITE_HEALTH_POLICY,
  collectPlatformModelHostnames,
  type PlatformModel,
  type SiteHealthPolicyEntry,
} from "./site-health-policy.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..");

export function checkInventoryCompleteness(
  platformModel: PlatformModel,
  policy: readonly SiteHealthPolicyEntry[],
): string[] {
  const errors: string[] = [];
  const modelHostnames = collectPlatformModelHostnames(platformModel);
  const seenPolicyHostnames = new Set<string>();

  for (const entry of policy) {
    if (seenPolicyHostnames.has(entry.hostname)) {
      errors.push(
        `inventory: duplicate policy entry for hostname ${entry.hostname}`,
      );
    }
    seenPolicyHostnames.add(entry.hostname);
    if (!modelHostnames.has(entry.hostname)) {
      errors.push(
        `inventory: policy declares ${entry.hostname} which is missing from platform-model.json`,
      );
    }
  }

  for (const hostname of [...modelHostnames].toSorted((a, b) =>
    a.localeCompare(b),
  )) {
    if (!seenPolicyHostnames.has(hostname)) {
      errors.push(
        `inventory: platform-model.json declares ${hostname} which is missing from site-health-policy.ts`,
      );
    }
  }

  return errors;
}

async function renderRepoCaddyfile(repoRoot = REPO_ROOT): Promise<string> {
  const child = Bun.spawn(
    ["bun", "--no-install", "scripts/generate-caddyfile.ts"],
    {
      cwd: path.join(repoRoot, "packages/homelab/src/cdk8s"),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (exitCode !== 0) {
    throw new Error(
      `Failed to render Caddyfile (exit ${String(exitCode)}): ${stderr}`,
    );
  }
  return stdout;
}

export async function runSiteHealthChecks(
  repoRoot = REPO_ROOT,
): Promise<{ readonly errors: string[]; readonly hostnameCount: number }> {
  const [platformModelText, tofuText, caddyfile] = await Promise.all([
    Bun.file(
      path.join(repoRoot, "packages/homelab/src/platform-model.json"),
    ).text(),
    Bun.file(
      path.join(repoRoot, "packages/homelab/src/tofu/cloudflare/main.tf.json"),
    ).text(),
    renderRepoCaddyfile(repoRoot),
  ]);

  const platformModel = PlatformModelSchema.parse(
    JSON.parse(platformModelText),
  );
  const tofuConfig = CloudflareTofuConfigSchema.parse(JSON.parse(tofuText));

  const [dynamicErrors, staticSourceErrors] = await Promise.all([
    checkDynamicServiceInvariants(repoRoot, SITE_HEALTH_POLICY),
    checkStaticSiteSourceInvariants(repoRoot, SITE_HEALTH_POLICY),
  ]);

  const errors = [
    ...checkInventoryCompleteness(platformModel, SITE_HEALTH_POLICY),
    ...checkCaddyOriginInvariants(caddyfile, SITE_HEALTH_POLICY),
    ...checkCloudflareTofuInvariants(tofuConfig, platformModel),
    ...dynamicErrors,
    ...staticSourceErrors,
  ];

  return { errors, hostnameCount: SITE_HEALTH_POLICY.length };
}

async function main(): Promise<void> {
  const { errors, hostnameCount } = await runSiteHealthChecks();
  if (errors.length > 0) {
    console.error(
      `✗ site-health: ${String(errors.length)} violation(s) found:\n${errors
        .map((error) => `  - ${error}`)
        .join("\n")}`,
    );
    process.exit(1);
  }
  console.log(
    `✓ site-health: validated ${String(hostnameCount)} classified hostnames across inventory, Caddy, Cloudflare OpenTofu, dynamic services, and static site sources`,
  );
}

if (import.meta.main) {
  await main();
}
