import type { RenovateTarget } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { renovateTargetToVersion } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import {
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

function catalogIssues(text: string, target: RenovateTarget) {
  const entries = parseVersionCatalogText(text).entries.filter(
    (entry) =>
      entry.management.managed &&
      entry.management.datasource === target.datasource &&
      upstreamName(entry) === (target.lookupName ?? target.packageName),
  );
  if (target.datasource === "docker" && target.digest === null)
    return ["missing ranked image digest"];
  const expected =
    target.datasource === "docker" && target.digest !== null
      ? `${target.targetValue}@${target.digest}`
      : target.targetValue;
  return exact(
    entries.map((entry) => entry.value),
    expected,
  );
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
