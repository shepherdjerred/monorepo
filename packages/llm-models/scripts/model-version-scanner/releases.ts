import {
  LITELLM,
  MODELS_DEV,
  addToCatalog,
  confirmedStable,
  fetchJson,
  indexLiteLlm,
  indexModelsDev,
  parseCatalogEntries,
  released,
} from "./release-feeds.ts";
import {
  ASTRA,
  ASTRA_DOCS,
  GOOGLE_LIFECYCLE,
  compareVersion,
  googleSuccessors,
  isNewerRelease,
  lineage,
  migrationBlocker,
  reviewedEntry,
  toJsonObject,
  trackedTier,
  vendors,
  type Candidate,
  type JsonObject,
  type Lineage,
  type Provider,
  type TrackedTier,
} from "./release-rules.ts";

type ReleaseFinding = {
  kind:
    | "catalog-added"
    | "missing-catalog-entry"
    | "catalog-lifecycle"
    | "provider-migration"
    | "missing-release-evidence";
  model: string;
  replacement?: string;
  reason: string;
  source?: string;
};

export type ReleasePlan = {
  catalogText: string;
  knownIds: string[];
  upgrades: Record<string, { to: string; canEdit: boolean; reason: string }>;
  findings: ReleaseFinding[];
};

function latestByTier(
  provider: Provider,
  entries: Map<string, JsonObject>,
  today: string,
  catalog: Map<string, JsonObject>,
): Map<string, Candidate[]> {
  const latest = new Map<string, Candidate[]>();
  for (const [id, row] of entries) {
    const localStatus = catalog.get(id)?.["status"];
    if (localStatus === "deprecated" || localStatus === "preview") continue;
    const version = lineage(provider, id);
    if (version === undefined || version.pinned || !released(row, today)) {
      continue;
    }
    const first = latest.get(version.tier)?.[0];
    const comparison =
      first === undefined ? 1 : compareVersion(version, first.version);
    const candidate = { id, version, row };
    if (comparison > 0) latest.set(version.tier, [candidate]);
    if (comparison === 0) latest.get(version.tier)?.push(candidate);
  }
  return latest;
}

function trackedTiers(
  provider: Provider,
  catalog: Map<string, JsonObject>,
): Map<string, TrackedTier> {
  const tiers = new Map<string, TrackedTier>();
  for (const [id, entry] of catalog) {
    if (entry["provider"] !== provider) continue;
    const version = lineage(provider, id);
    if (version === undefined) continue;
    const previous = tiers.get(version.tier);
    const current = trackedTier(id, entry, version);
    const comparison =
      previous === undefined ? 1 : compareVersion(version, previous.version);
    if (
      comparison > 0 ||
      (comparison === 0 && previous?.preview === true && !current.preview)
    ) {
      tiers.set(version.tier, current);
    }
  }
  return tiers;
}

type ProviderContext = {
  provider: Provider;
  today: string;
  catalog: Map<string, JsonObject>;
  tracked: Map<string, TrackedTier>;
  releases: Map<string, JsonObject>;
  direct: Map<string, JsonObject>;
  latest: Map<string, Candidate[]>;
  knownIds: Set<string>;
  upgrades: Map<string, ReleasePlan["upgrades"][string]>;
  findings: ReleaseFinding[];
  additions: Record<string, JsonObject>;
};

function unmatchedDirectReleases(ctx: ProviderContext): ReleaseFinding[] {
  const unmatched = new Map<string, { id: string; version: Lineage }>();
  for (const id of [...ctx.direct.keys()].toSorted()) {
    if (ctx.releases.has(id) || ctx.catalog.has(id)) continue;
    const version = lineage(ctx.provider, id);
    if (version === undefined || version.pinned) continue;
    const known = ctx.tracked.get(version.tier);
    if (known === undefined || !isNewerRelease(known, id, version)) continue;
    const stable = ctx.latest.get(version.tier)?.[0];
    if (stable !== undefined && compareVersion(version, stable.version) <= 0) {
      continue;
    }
    const previous = unmatched.get(version.tier);
    if (
      previous === undefined ||
      compareVersion(version, previous.version) > 0
    ) {
      unmatched.set(version.tier, { id, version });
    }
  }
  return [...unmatched.values()].map(({ id }) => ({
    kind: "missing-catalog-entry",
    model: id,
    source: vendors[ctx.provider].docs,
    reason:
      "Newer direct-provider ID in LiteLLM; verify stable availability and metadata before using it",
  }));
}

function appendCoverageFindings(ctx: ProviderContext): number {
  const observed = new Set<string>();
  for (const ids of [ctx.releases.keys(), ctx.direct.keys()]) {
    for (const id of ids) {
      const version = lineage(ctx.provider, id);
      if (version !== undefined) observed.add(version.tier);
    }
  }
  let coveredTiers = 0;
  for (const [tier, entry] of ctx.tracked) {
    const documentedMigration =
      ctx.provider === "google" && googleSuccessors.has(entry.id);
    if (documentedMigration || observed.has(tier)) coveredTiers += 1;
    if (
      documentedMigration ||
      ctx.latest.has(tier) ||
      (entry.preview && confirmedStable(ctx.releases.get(entry.id), ctx.today))
    ) {
      continue;
    }
    ctx.findings.push({
      kind: "missing-release-evidence",
      model: entry.id,
      reason: `No dated stable release found for the tracked ${ctx.provider} ${tier} tier; verify its lifecycle and availability`,
      source: vendors[ctx.provider].docs,
    });
  }
  return coveredTiers;
}

function recordDocumentedMigration(
  ctx: ProviderContext,
  id: string,
): { documented: string | undefined; handled: boolean } {
  const documented =
    ctx.provider === "google" ? googleSuccessors.get(id) : undefined;
  if (documented === undefined)
    return { documented: undefined, handled: false };
  const corroborated =
    ctx.releases.has(documented) ||
    ctx.direct.has(documented) ||
    ctx.catalog.has(documented);
  const reason = corroborated
    ? "The Gemini API lifecycle notice recommends this successor; verify the route, capabilities, and pricing"
    : "The Gemini API lifecycle notice recommends this successor; release feeds lack a matching model ID";
  ctx.knownIds.add(documented);
  ctx.findings.push({
    kind: "provider-migration",
    model: id,
    replacement: documented,
    source: GOOGLE_LIFECYCLE,
    reason,
  });
  ctx.upgrades.set(id, { to: documented, canEdit: false, reason });
  return { documented, handled: corroborated };
}

function recordMissingCandidate(
  ctx: ProviderContext,
  next: Candidate,
  directEntry: JsonObject | undefined,
): void {
  if (
    ctx.catalog.has(next.id) ||
    Object.hasOwn(ctx.additions, next.id) ||
    ctx.findings.some((finding) => finding.model === next.id)
  ) {
    return;
  }
  const source = next.id === ASTRA ? ASTRA_DOCS : vendors[ctx.provider].docs;
  const addition = reviewedEntry(next, directEntry);
  if (addition !== undefined) ctx.additions[next.id] = addition;
  ctx.findings.push({
    kind: addition === undefined ? "missing-catalog-entry" : "catalog-added",
    model: next.id,
    source,
    reason:
      addition === undefined
        ? "New stable release in a tracked tier; verify availability, pricing, capabilities, and routes before adding it"
        : "Added with provider-documented metadata corroborated by the two direct-provider datasets",
  });
}

function evaluateCatalogEntry(
  ctx: ProviderContext,
  id: string,
  entry: JsonObject,
): void {
  const { documented, handled } = recordDocumentedMigration(ctx, id);
  if (handled) return;

  const upstream = ctx.releases.get(id);
  if (entry["status"] === "preview" && confirmedStable(upstream, ctx.today)) {
    ctx.findings.push({
      kind: "catalog-lifecycle",
      model: id,
      source: vendors[ctx.provider].docs,
      reason:
        "The first-party release record now marks this catalog preview stable; verify the catalog status and metadata",
    });
  }
  const version = lineage(ctx.provider, id);
  if (version === undefined) return;
  const previous = trackedTier(id, entry, version);
  const possible = ctx.latest.get(version.tier) ?? [];
  const next = possible[0];
  if (next === undefined || !isNewerRelease(previous, next.id, next.version)) {
    return;
  }
  if (possible.length > 1) {
    const choices = possible
      .map((candidate) => candidate.id)
      .toSorted()
      .join(", ");
    ctx.upgrades.set(id, {
      to: choices,
      canEdit: false,
      reason:
        "Several stable IDs share the latest version; confirm the canonical model",
    });
    return;
  }
  const directEntry = ctx.direct.get(next.id);
  recordMissingCandidate(ctx, next, directEntry);
  const replacement = ctx.catalog.get(next.id) ?? ctx.additions[next.id];
  const blocker =
    documented === undefined
      ? migrationBlocker({
          from: previous,
          directEntry,
          before: entry,
          after: replacement,
          nextId: next.id,
        })
      : "The provider documents a separate successor; verify the migration and route";
  ctx.upgrades.set(id, {
    to: next.id,
    canEdit: blocker === undefined,
    reason: blocker ?? "Latest stable release in the same provider and tier",
  });
}

export function planReleases(
  catalogText: string,
  modelsDev: unknown,
  liteLlm: unknown,
  now = new Date(),
): ReleasePlan {
  const primary = toJsonObject(modelsDev);
  const secondary = toJsonObject(liteLlm);
  if (primary === undefined || secondary === undefined) {
    throw new Error("Release catalogs returned invalid data");
  }
  const { catalog, providers } = parseCatalogEntries(catalogText);
  const knownIds = new Set(catalog.keys());
  const upgrades = new Map<string, ReleasePlan["upgrades"][string]>();
  const findings: ReleaseFinding[] = [];
  const additions: Record<string, JsonObject> = {};
  const today = now.toISOString().slice(0, 10);
  let trackedTierCount = 0;
  let coveredTierCount = 0;

  for (const provider of providers) {
    const vendor = vendors[provider];
    const releases = indexModelsDev(primary, vendor.modelsDev);
    const direct = indexLiteLlm(secondary, vendor.liteLlm);
    if (releases.size === 0 || direct.size === 0) {
      throw new Error(
        `Incomplete first-party release coverage for ${provider}`,
      );
    }
    for (const id of releases.keys()) knownIds.add(id);
    for (const id of direct.keys()) knownIds.add(id);
    const ctx: ProviderContext = {
      provider,
      today,
      catalog,
      tracked: trackedTiers(provider, catalog),
      releases,
      direct,
      latest: latestByTier(provider, releases, today, catalog),
      knownIds,
      upgrades,
      findings,
      additions,
    };
    trackedTierCount += ctx.tracked.size;
    coveredTierCount += appendCoverageFindings(ctx);
    findings.push(...unmatchedDirectReleases(ctx));
    for (const [id, entry] of catalog) {
      if (entry["provider"] === provider) evaluateCatalogEntry(ctx, id, entry);
    }
  }
  if (coveredTierCount === 0 && trackedTierCount > 0) {
    throw new Error(
      `Incomplete first-party release coverage for all tracked ${[...providers].join(", ")} tiers`,
    );
  }
  return {
    catalogText: addToCatalog(catalogText, additions),
    knownIds: [...knownIds].toSorted(),
    upgrades: Object.fromEntries(upgrades),
    findings,
  };
}

export async function loadReleasePlan(
  catalogText: string,
): Promise<ReleasePlan> {
  const [modelsDev, liteLlm] = await Promise.all([
    fetchJson(MODELS_DEV),
    fetchJson(LITELLM),
  ]);
  return planReleases(catalogText, modelsDev, liteLlm);
}
