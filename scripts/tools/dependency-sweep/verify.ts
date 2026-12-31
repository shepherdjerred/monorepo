import type { RenovateTarget } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { renovateTargetToVersion } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import {
  type VersionCatalogEntry,
  parseVersionCatalogText,
  upstreamName,
} from "@shepherdjerred/version-catalog";
import path from "node:path";
import { z } from "zod";
import { bunVerifier } from "./bun.ts";

const providers = z.object({
  providers: z.array(z.object({ source: z.string(), version: z.string() })),
});
const tools = z.object({
  tools: z.record(z.string(), z.object({ version: z.string() })),
});

function exact(actual: string[], expected: string) {
  if (actual.length === 0) return ["missing pin"];
  return actual
    .filter((pin) => pin !== expected)
    .map((pin) => `found ${pin}, expected ${expected}`);
}

function pythonName(name: string) {
  return name.toLowerCase().replaceAll(/[-_.]+/gu, "-");
}

function pythonVersions(text: string, name: string) {
  const matches = text.matchAll(
    /^([\w.-]+)(?:\[[^\]]+\])?\s*==\s*([^\s;\\]+)/gmu,
  );
  return [...matches].flatMap(([, key, version]) =>
    key !== undefined &&
    version !== undefined &&
    pythonName(key) === pythonName(name)
      ? [version]
      : [],
  );
}

function sourcePinIssues(value: string, tag: string, managed: boolean) {
  const checksum = managed ? /^[a-f0-9]{40}$/u : /^sha256:[a-f0-9]{64}$/u;
  const prefix = tag + "@";
  if (!value.startsWith(prefix) || !checksum.test(value.slice(prefix.length)))
    return ["missing or stale source pin"];
  return;
}

function catalogSourceMatches(
  entry: VersionCatalogEntry,
  target: RenovateTarget,
) {
  const { management } = entry;
  if (!management.managed) return entry.artifactType === "source";
  return (
    management.datasource === target.datasource &&
    upstreamName(entry) === (target.lookupName ?? target.packageName) &&
    (target.registryUrl === undefined ||
      target.registryUrl.replace(/\/+$/u, "") ===
        management.registryUrl?.replace(/\/+$/u, ""))
  );
}

function catalogIssues(text: string, target: RenovateTarget) {
  const entry = parseVersionCatalogText(text).entries.find(
    (row) => row.name === target.packageName,
  );
  if (!entry) return ["missing pin"];
  const { management, value } = entry;
  if (!catalogSourceMatches(entry, target))
    return ["catalog source does not match ranked target"];
  if (target.datasource === "docker" && target.digest === null)
    return ["missing ranked image digest"];
  // The release lookup may omit the source commit or binary checksum.
  // Check the version here and require independent evidence for its digest.
  if (
    entry.artifactType === "source" &&
    target.digest === null &&
    (value.includes("@") ||
      !management.managed ||
      target.currentDigest !== null)
  ) {
    return sourcePinIssues(value, target.targetValue, management.managed);
  }
  // Helm repository checksums belong to the upstream index. Only OCI
  // charts store their digest alongside the version in the catalog.
  const expected =
    target.digest === null || target.datasource === "helm"
      ? target.targetValue
      : `${target.targetValue}@${target.digest}`;
  return exact([value], expected);
}

// Undefined means that the target needs ecosystem-native verification. An
// empty array means a supported pin was actually verified against the tree.
export function verifier(read: (file: string) => Promise<string | undefined>) {
  const checkBun = bunVerifier(read);
  return async (target: RenovateTarget): Promise<string[] | undefined> => {
    const file = target.filePath;
    if (
      path.isAbsolute(file) ||
      path.normalize(file) !== file ||
      file.startsWith("..")
    ) {
      throw new Error(`Invalid target path ${file}`);
    }
    const text = await read(file);
    if (text === undefined) return ["missing file"];
    if (
      target.datasource === "npm" &&
      (target.manager === "bun" || target.manager === "custom.jsonata")
    ) {
      return checkBun(target);
    }
    if (file === "packages/version-catalog/src/catalog.json")
      return catalogIssues(text, target);
    const name = target.lookupName ?? target.packageName;
    const version = renovateTargetToVersion(target);
    if (target.manager === "pip_requirements")
      return exact(pythonVersions(text, name), version);
    if (file.endsWith("/provider-versions.json")) {
      const pins = providers
        .parse(JSON.parse(text))
        .providers.filter((p) => p.source === name);
      return exact(
        pins.map((p) => p.version),
        version,
      );
    }
    if (file.endsWith("/dotnet-tools.json")) {
      return exact(
        [tools.parse(JSON.parse(text)).tools[name]?.version ?? "missing"],
        version,
      );
    }
    return;
  };
}
