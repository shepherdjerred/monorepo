import { z } from "zod";
import {
  ACTIVE_APEX_DOMAINS,
  type PlatformModel,
  type SiteHealthPolicyEntry,
} from "./site-health-policy.ts";

const ZONE_REF_PATTERN = /^\$\{cloudflare_zone\.([a-z0-9_]+)\.id\}$/u;

const TofuZoneSchema = z.object({
  name: z.string().min(1),
});

const TofuZoneSettingSchema = z.object({
  setting_id: z.string().min(1),
  zone_id: z.string().min(1),
  value: z
    .union([
      z.string(),
      z.object({
        strict_transport_security: z
          .object({
            enabled: z.boolean().optional(),
            max_age: z.number().optional(),
          })
          .optional(),
      }),
    ])
    .optional(),
});

const TofuDnsRecordSchema = z.object({
  name: z.string().min(1),
  type: z.string().min(1),
  proxied: z.boolean().optional(),
  zone_id: z.string().min(1),
});

const TofuRulesetRuleSchema = z.object({
  ref: z.string().optional(),
  action: z.string().optional(),
  expression: z.string().optional(),
  action_parameters: z
    .object({
      from_value: z
        .object({
          target_url: z
            .object({
              expression: z.string().optional(),
              value: z.string().optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

const TofuRulesetSchema = z.object({
  name: z.string().optional(),
  phase: z.string().min(1),
  zone_id: z.string().min(1).optional(),
  rules: z.array(TofuRulesetRuleSchema).optional(),
});

export const CloudflareTofuConfigSchema = z.object({
  resource: z.object({
    cloudflare_zone: z.record(z.string(), TofuZoneSchema).default({}),
    cloudflare_zone_setting: z
      .record(z.string(), TofuZoneSettingSchema)
      .default({}),
    cloudflare_dns_record: z
      .record(z.string(), TofuDnsRecordSchema)
      .default({}),
    cloudflare_ruleset: z.record(z.string(), TofuRulesetSchema).default({}),
  }),
});

export type CloudflareTofuConfig = z.infer<typeof CloudflareTofuConfigSchema>;

function braceDelta(line: string): number {
  let delta = 0;
  for (const char of line) {
    if (char === "{") delta += 1;
    else if (char === "}") delta -= 1;
  }
  return delta;
}

export function parseCaddySiteBlocks(caddyfile: string): Map<string, string> {
  const blocks = new Map<string, string>();
  const lines = caddyfile.split("\n");
  let index = 0;

  while (index < lines.length) {
    const headerMatch = /^http:\/\/([^\s{]+)\s*\{$/u.exec(
      (lines[index] ?? "").trim(),
    );
    const hostname = headerMatch?.[1];
    if (hostname === undefined) {
      index += 1;
      continue;
    }
    let depth = 0;
    const blockLines: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? "";
      blockLines.push(current);
      depth += braceDelta(current);
      index += 1;
      if (depth === 0) break;
    }
    blocks.set(hostname, blockLines.join("\n"));
  }

  return blocks;
}

function hasCaddyDisallowRobotsBlock(block: string): boolean {
  const robotsMatch = /handle\s+\/robots\.txt\s*\{([\s\S]*?)\}/u.exec(block);
  return robotsMatch !== null && /Disallow:\s*\//u.test(robotsMatch[1] ?? "");
}

function checkCaddyStaticKind(
  entry: Extract<
    SiteHealthPolicyEntry,
    { kind: "public-static" | "hidden-static" }
  >,
  block: string,
): string[] {
  const errors: string[] = [];
  if (entry.kind === "public-static") {
    if (block.includes('X-Robots-Tag "noindex, nofollow"')) {
      errors.push(
        `caddy: public-static ${entry.hostname} must not set disallowCrawlers / X-Robots-Tag noindex`,
      );
    }
    if (hasCaddyDisallowRobotsBlock(block)) {
      errors.push(
        `caddy: public-static ${entry.hostname} must not serve a Disallow-all /robots.txt`,
      );
    }
    return errors;
  }
  if (!block.includes('X-Robots-Tag "noindex, nofollow"')) {
    errors.push(
      `caddy: hidden-static ${entry.hostname} must emit X-Robots-Tag "noindex, nofollow"`,
    );
  }
  if (!hasCaddyDisallowRobotsBlock(block)) {
    errors.push(
      `caddy: hidden-static ${entry.hostname} must serve handle /robots.txt with Disallow: /`,
    );
  }
  return errors;
}

function checkCaddyEntry(
  entry: SiteHealthPolicyEntry,
  blocks: ReadonlyMap<string, string>,
): string[] {
  if (
    entry.kind !== "public-static" &&
    entry.kind !== "hidden-static" &&
    !(entry.kind === "non-web" && entry.cspRequired === true)
  ) {
    return [];
  }
  const block = blocks.get(entry.hostname);
  if (block === undefined) {
    return [`caddy: missing site block for ${entry.hostname}`];
  }
  const errors: string[] = [];
  if (
    entry.cspRequired === true &&
    !block.includes("Content-Security-Policy")
  ) {
    errors.push(`caddy: ${entry.hostname} must emit Content-Security-Policy`);
  }
  if (entry.kind === "public-static" || entry.kind === "hidden-static") {
    errors.push(...checkCaddyStaticKind(entry, block));
  }
  return errors;
}

export function checkCaddyOriginInvariants(
  caddyfile: string,
  policy: readonly SiteHealthPolicyEntry[],
): string[] {
  const blocks = parseCaddySiteBlocks(caddyfile);
  return policy.flatMap((entry) => checkCaddyEntry(entry, blocks));
}

function zoneRefFromId(zoneId: string | undefined): string | undefined {
  return zoneId === undefined ? undefined : ZONE_REF_PATTERN.exec(zoneId)?.[1];
}

function zoneNameForHostname(
  hostname: string,
  zoneNames: ReadonlySet<string>,
): string | undefined {
  if (zoneNames.has(hostname)) return hostname;
  const parts = hostname.split(".");
  for (let index = 1; index < parts.length - 1; index += 1) {
    const candidate = parts.slice(index).join(".");
    if (zoneNames.has(candidate)) return candidate;
  }
  return undefined;
}

function checkZoneHstsSettings(
  zonesByRef: ReadonlyMap<string, string>,
  settings: Readonly<Record<string, z.infer<typeof TofuZoneSettingSchema>>>,
): string[] {
  const hstsByZoneRef = new Map<
    string,
    { enabled: boolean | undefined; maxAge: number | undefined }
  >();
  for (const setting of Object.values(settings)) {
    if (setting.setting_id !== "security_header") continue;
    const ref = zoneRefFromId(setting.zone_id);
    if (ref === undefined) continue;
    const hsts =
      typeof setting.value === "object"
        ? setting.value.strict_transport_security
        : undefined;
    hstsByZoneRef.set(ref, { enabled: hsts?.enabled, maxAge: hsts?.max_age });
  }

  const errors: string[] = [];
  for (const [ref, zoneName] of zonesByRef) {
    const hsts = hstsByZoneRef.get(ref);
    if (hsts === undefined) {
      errors.push(
        `cloudflare: zone ${zoneName} is missing a security_header setting`,
      );
      continue;
    }
    if (hsts.enabled !== true) {
      errors.push(
        `cloudflare: zone ${zoneName} security_header must set strict_transport_security.enabled = true`,
      );
    }
    if (hsts.maxAge === undefined || hsts.maxAge < 31_536_000) {
      errors.push(
        `cloudflare: zone ${zoneName} security_header must enforce strict_transport_security.max_age >= 31536000`,
      );
    }
  }
  return errors;
}

function proxiedWwwRecordTypes(
  zoneRef: string,
  apex: string,
  records: Readonly<Record<string, z.infer<typeof TofuDnsRecordSchema>>>,
): Set<string> {
  const types = new Set<string>();
  for (const record of Object.values(records)) {
    const matchesHost = record.name === "www" || record.name === `www.${apex}`;
    if (
      matchesHost &&
      record.proxied === true &&
      zoneRefFromId(record.zone_id) === zoneRef
    ) {
      types.add(record.type.toUpperCase());
    }
  }
  return types;
}

function hasWwwRedirectRule(
  zoneRef: string,
  apex: string,
  rulesets: Readonly<Record<string, z.infer<typeof TofuRulesetSchema>>>,
): boolean {
  return Object.values(rulesets).some((ruleset) => {
    if (
      ruleset.phase !== "http_request_dynamic_redirect" ||
      zoneRefFromId(ruleset.zone_id) !== zoneRef
    ) {
      return false;
    }
    return (ruleset.rules ?? []).some((rule) => {
      const targetUrl = rule.action_parameters?.from_value?.target_url;
      const target = `${targetUrl?.expression ?? ""} ${targetUrl?.value ?? ""}`;
      return (
        rule.action === "redirect" &&
        (rule.expression ?? "").includes(`www.${apex}`) &&
        target.includes(`https://${apex}`)
      );
    });
  });
}

function checkApexWwwRedirects(
  zoneRefByName: ReadonlyMap<string, string>,
  records: Readonly<Record<string, z.infer<typeof TofuDnsRecordSchema>>>,
  rulesets: Readonly<Record<string, z.infer<typeof TofuRulesetSchema>>>,
  activeApexDomains: readonly string[],
): string[] {
  const errors: string[] = [];
  for (const apex of activeApexDomains) {
    const zoneRef = zoneRefByName.get(apex);
    if (zoneRef === undefined) {
      errors.push(
        `cloudflare: active apex domain ${apex} has no cloudflare_zone`,
      );
      continue;
    }
    const wwwTypes = proxiedWwwRecordTypes(zoneRef, apex, records);
    if (wwwTypes.has("A") || wwwTypes.has("AAAA")) {
      if (!wwwTypes.has("A")) {
        errors.push(`cloudflare: ${apex} is missing a proxied www A record`);
      }
      if (!wwwTypes.has("AAAA")) {
        errors.push(`cloudflare: ${apex} is missing a proxied www AAAA record`);
      }
    } else {
      errors.push(
        `cloudflare: ${apex} is missing a proxied www placeholder DNS record (A/AAAA)`,
      );
    }
    if (!hasWwwRedirectRule(zoneRef, apex, rulesets)) {
      errors.push(
        `cloudflare: ${apex} is missing an http_request_dynamic_redirect rule from www.${apex} to https://${apex}`,
      );
    }
  }
  return errors;
}

function collectZoneImmutablePrefixes(
  zoneNames: ReadonlySet<string>,
  platformModel: PlatformModel,
): {
  readonly requiredPrefixesByZone: Map<string, Set<string>>;
  readonly errors: string[];
} {
  const errors: string[] = [];
  const requiredPrefixesByZone = new Map<string, Set<string>>();
  for (const site of platformModel.staticSites) {
    if (site.immutablePrefixes.length === 0) continue;
    const zone = zoneNameForHostname(site.hostname, zoneNames);
    if (zone === undefined) {
      errors.push(
        `cloudflare: staticSite ${site.hostname} has immutablePrefixes but no matching Cloudflare zone`,
      );
      continue;
    }
    const existing = requiredPrefixesByZone.get(zone) ?? new Set<string>();
    for (const prefix of site.immutablePrefixes) existing.add(prefix);
    requiredPrefixesByZone.set(zone, existing);
  }
  return { requiredPrefixesByZone, errors };
}

function checkStaticCacheRulesets(
  zoneRefByName: ReadonlyMap<string, string>,
  rulesets: Readonly<Record<string, z.infer<typeof TofuRulesetSchema>>>,
  platformModel: PlatformModel,
): string[] {
  const { requiredPrefixesByZone, errors } = collectZoneImmutablePrefixes(
    new Set(zoneRefByName.keys()),
    platformModel,
  );

  for (const [zoneName, prefixes] of requiredPrefixesByZone) {
    const zoneRef = zoneRefByName.get(zoneName);
    const cacheRulesets = Object.values(rulesets).filter(
      (ruleset) =>
        ruleset.phase === "http_request_cache_settings" &&
        zoneRefFromId(ruleset.zone_id) === zoneRef,
    );
    if (cacheRulesets.length === 0) {
      errors.push(
        `cloudflare: zone ${zoneName} requires a StaticCache (http_request_cache_settings) ruleset for immutablePrefixes`,
      );
      continue;
    }
    const expressions = cacheRulesets
      .flatMap((ruleset) => ruleset.rules ?? [])
      .map((rule) => rule.expression ?? "")
      .join("\n");
    for (const prefix of prefixes) {
      const normalized = prefix.startsWith("/") ? prefix : `/${prefix}`;
      if (!expressions.includes(normalized)) {
        errors.push(
          `cloudflare: zone ${zoneName} StaticCache ruleset does not cover immutable prefix ${normalized}`,
        );
      }
    }
  }
  return errors;
}

export function checkCloudflareTofuInvariants(
  tofuConfig: CloudflareTofuConfig,
  platformModel: PlatformModel,
  activeApexDomains: readonly string[] = ACTIVE_APEX_DOMAINS,
): string[] {
  const zonesByRef = new Map<string, string>();
  const zoneRefByName = new Map<string, string>();
  for (const [ref, zone] of Object.entries(
    tofuConfig.resource.cloudflare_zone,
  )) {
    zonesByRef.set(ref, zone.name);
    zoneRefByName.set(zone.name, ref);
  }
  return [
    ...checkZoneHstsSettings(
      zonesByRef,
      tofuConfig.resource.cloudflare_zone_setting,
    ),
    ...checkApexWwwRedirects(
      zoneRefByName,
      tofuConfig.resource.cloudflare_dns_record,
      tofuConfig.resource.cloudflare_ruleset,
      activeApexDomains,
    ),
    ...checkStaticCacheRulesets(
      zoneRefByName,
      tofuConfig.resource.cloudflare_ruleset,
      platformModel,
    ),
  ];
}
