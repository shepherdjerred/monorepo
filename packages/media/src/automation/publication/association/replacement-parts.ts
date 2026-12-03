import type { PlexItem } from "#integrations/plex.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import { MOVIE_EDITION_REGISTRY } from "#shared/movie-editions/registry.ts";
import type { PlexCanonicalTarget } from "#shared/plex-binding/canonical.ts";
import {
  plexScopeKey,
  type PlexAccess,
  type PlexBindingScope,
} from "#shared/plex-binding/contract.ts";
import type { PlexVerificationProtected } from "#shared/plex-binding/observations.ts";
import { matchesTarget, type readHierarchy } from "./hierarchy.ts";
import { observedEditionTitle, projectItem } from "./projection.ts";
import type { VideoSection } from "./types.ts";

type File = { path: string; sizeBytes: string };
type Part = {
  ratingKey: string;
  part: { id: string; file: string; sizeBytes: string };
};
type ScopedMember = {
  target: PlexCanonicalTarget;
};
type Member = ScopedMember & {
  predecessor: { ratingKey: string; partId: string } | null;
};
type InventoryRow = {
  section: VideoSection;
  item: PlexItem;
  hierarchy: Awaited<ReturnType<typeof readHierarchy>> | null;
};
type Role = "predecessor" | "candidate";
type Scope<M extends ScopedMember = ScopedMember> = {
  access: PlexAccess;
  members: readonly M[];
  inventory: readonly InventoryRow[];
};
export type ReplacementPartsInput = Scope<Member> & {
  predecessor: File | null;
  candidate: File;
};
type CanonicalMember = ScopedMember & {
  predecessor?: { ratingKey: string; partId: string; sizeBytes: string };
};
export type CanonicalReplacementPartsInput = Scope<CanonicalMember> & {
  canonical: File;
  alias: File;
};
export type ReplacementPartsObservation =
  | {
      status: "matched";
      members: {
        scope: PlexBindingScope;
        predecessor: Part | null;
        candidate: Part;
      }[];
    }
  | { status: "missing"; role: Role }
  | PlexVerificationProtected;
export type CanonicalReplacementPartsObservation =
  | {
      status: "matched";
      members: {
        scope: PlexBindingScope;
        canonical: Part;
        alias: Part | null;
      }[];
    }
  | { status: "missing"; role: "canonical" }
  | PlexVerificationProtected;

/** One observation of the complete inventory on the caller's verified server. */
export function matchReplacementParts(
  input: ReplacementPartsInput,
): ReplacementPartsObservation {
  return protectObservation(() => matchParts(input));
}

/** An optional alias remains usable, but only the permanent Part can complete the swap. */
export function matchCanonicalReplacementParts(
  input: CanonicalReplacementPartsInput,
): CanonicalReplacementPartsObservation {
  return protectObservation(() => matchCanonicalParts(input));
}

function protectObservation<T>(
  observe: () => T,
): T | PlexVerificationProtected {
  try {
    return observe();
  } catch (error) {
    if (!(error instanceof PlexBindingProtection)) throw error;
    return { status: "protected", reason: error.reason };
  }
}

function matchParts(input: ReplacementPartsInput): ReplacementPartsObservation {
  const { members, predecessor, candidate, inventory } = input;
  assertScope(
    input,
    predecessor === null ? [candidate] : [predecessor, candidate],
  );
  if (!validPredecessors(members, predecessor))
    throw new PlexBindingProtection("scope_changed");
  const paths = new Map<string, Role>([[candidate.path, "candidate"]]);
  if (predecessor !== null) paths.set(predecessor.path, "predecessor");
  const matched = {
    predecessor: new Map<string, Part>(),
    candidate: new Map<string, Part>(),
  };
  observeParts(input, paths, matched);
  assertSizes(matched.candidate, candidate.sizeBytes);
  if (predecessor !== null)
    assertSizes(matched.predecessor, predecessor.sizeBytes);
  const priorClaims =
    predecessor === null
      ? []
      : members.flatMap((member) => {
          const expected = member.predecessor;
          return expected === null
            ? []
            : [{ ...expected, path: predecessor.path }];
        });
  assertPartClaims(
    inventory,
    [...matched.predecessor.values(), ...matched.candidate.values()],
    priorClaims,
  );
  return completePairs(input, matched);
}

function observeParts<R extends string>(
  input: Scope,
  paths: ReadonlyMap<string, R>,
  matched: Record<R, Map<string, Part>>,
) {
  const ratingKeys = new Set<string>();
  for (const row of input.inventory) {
    if (ratingKeys.has(row.item.ratingKey))
      throw new PlexBindingProtection("ambiguous_item");
    ratingKeys.add(row.item.ratingKey);
    if (
      row.item.Media?.some((media) =>
        media.Part.some((part) => paths.has(part.file)),
      ) === true
    )
      observeRow(input, row, paths, matched);
  }
}

function observeRow<R extends string>(
  input: Scope,
  row: InventoryRow,
  paths: ReadonlyMap<string, R>,
  matched: Record<R, Map<string, Part>>,
) {
  assertSection(input.access, row);
  const { ratingKey, media } = projectItem(row.item);
  const scope = memberScope(input.members, row);
  for (const version of media) {
    const part = version.parts[0];
    if (part === undefined || version.parts.length !== 1)
      throw new PlexBindingProtection("unsupported_media_parts");
    const role = paths.get(part.file);
    if (role === undefined || matched[role].has(scope))
      throw new PlexBindingProtection("ambiguous_item");
    if (part.sizeBytes === undefined)
      throw new PlexBindingProtection("metadata_changed");
    matched[role].set(scope, {
      ratingKey,
      part: { ...part, sizeBytes: part.sizeBytes },
    });
  }
}

function assertSizes(parts: ReadonlyMap<string, Part>, sizeBytes: string) {
  for (const { part } of parts.values())
    if (part.sizeBytes !== sizeBytes)
      throw new PlexBindingProtection("metadata_changed");
}

function matchCanonicalParts(
  input: CanonicalReplacementPartsInput,
): CanonicalReplacementPartsObservation {
  const { canonical, alias, members, inventory } = input;
  assertScope(input, [canonical, alias]);
  if (canonical.sizeBytes !== alias.sizeBytes)
    throw new PlexBindingProtection("scope_changed");
  const paths = new Map<string, "canonical" | "alias">([
    [canonical.path, "canonical"],
    [alias.path, "alias"],
  ]);
  const matched = {
    canonical: new Map<string, Part>(),
    alias: new Map<string, Part>(),
  };
  observeParts(input, paths, matched);
  assertSizes(matched.alias, alias.sizeBytes);
  assertPartClaims(
    inventory,
    [...matched.canonical.values(), ...matched.alias.values()],
    [],
  );
  const result = [];
  for (const { target, predecessor } of members) {
    const scope = target.scope;
    const key = plexScopeKey(scope);
    const observed = matched.canonical.get(key);
    if (observed === undefined) continue;
    if (observed.part.sizeBytes !== canonical.sizeBytes) {
      if (
        observed.ratingKey !== predecessor?.ratingKey ||
        observed.part.id !== predecessor.partId ||
        observed.part.sizeBytes !== predecessor.sizeBytes
      )
        throw new PlexBindingProtection("metadata_changed");
      continue;
    }
    result.push({
      scope,
      canonical: observed,
      alias: matched.alias.get(key) ?? null,
    });
  }
  return result.length === members.length
    ? { status: "matched", members: result }
    : { status: "missing", role: "canonical" };
}

function completePairs(
  { members, predecessor: expectedFile }: ReplacementPartsInput,
  matched: Record<Role, ReadonlyMap<string, Part>>,
): ReplacementPartsObservation {
  for (const { target, predecessor: expected } of members) {
    const predecessor = matched.predecessor.get(plexScopeKey(target.scope));
    if (
      predecessor !== undefined &&
      (predecessor.ratingKey !== expected?.ratingKey ||
        predecessor.part.id !== expected.partId)
    )
      throw new PlexBindingProtection("metadata_changed");
  }
  if (expectedFile !== null && matched.predecessor.size !== members.length)
    return { status: "missing", role: "predecessor" };
  if (matched.candidate.size !== members.length)
    return { status: "missing", role: "candidate" };
  return {
    status: "matched",
    members: members.map(({ target }) => memberPair(target.scope, matched)),
  };
}

function memberPair(
  scope: PlexBindingScope,
  matched: Record<Role, ReadonlyMap<string, Part>>,
) {
  const key = plexScopeKey(scope);
  const predecessor = matched.predecessor.get(key) ?? null,
    candidate = matched.candidate.get(key);
  if (candidate === undefined)
    throw new Error("Complete replacement observation lost a matched member");
  return { scope, predecessor, candidate };
}

function assertScope(input: Scope, files: readonly File[]) {
  const { members } = input;
  const first = members[0]?.target;
  if (
    first === undefined ||
    members.length > 100 ||
    (first.kind === "movie" &&
      (members.length !== 1 ||
        first.scope.mediaId !== first.canonicalRootId)) ||
    new Set(files.map((file) => file.path)).size !== files.length ||
    files.some(
      (file) =>
        !file.path.startsWith("/") || !/^[1-9]\d*$/u.test(file.sizeBytes),
    ) ||
    new Set(members.map(({ target }) => plexScopeKey(target.scope))).size !==
      members.length ||
    members.some(
      ({ target }) =>
        target.kind !== first.kind ||
        target.canonicalRootId !== first.canonicalRootId ||
        target.scope.edition !== first.scope.edition ||
        (target.kind === "episode" &&
          (target.scope.edition !== "default" ||
            target.coordinate.mediaId !== target.scope.mediaId ||
            target.coordinate.seriesId !== target.canonicalRootId)),
    )
  )
    throw new PlexBindingProtection("scope_changed");
  if (input.access.sectionType !== (first.kind === "movie" ? "movie" : "show"))
    throw new PlexBindingProtection("wrong_section");
  if (input.inventory.length > 10_000)
    throw new PlexBindingProtection("incomplete_inventory");
}

function validPredecessors(
  members: readonly Member[],
  predecessor: File | null,
) {
  const ratingKeys = members.flatMap((member) =>
    member.predecessor === null ? [] : [member.predecessor.ratingKey],
  );
  return predecessor === null
    ? ratingKeys.length === 0
    : new Set(ratingKeys).size === members.length;
}

function assertSection(access: PlexAccess, row: InventoryRow) {
  if (
    row.section.sectionId !== access.sectionId ||
    row.section.sectionType !== access.sectionType ||
    (row.item.librarySectionID !== undefined &&
      String(row.item.librarySectionID) !== access.sectionId)
  )
    throw new PlexBindingProtection("wrong_section");
}

function memberScope(
  members: readonly ScopedMember[],
  row: InventoryRow,
): string {
  const { item, hierarchy } = row;
  if (item.type === "episode") assertHierarchy(row);
  const matches = members.filter(({ target }) =>
    matchesTarget(target, item, hierarchy),
  );
  const target = matches[0]?.target;
  if (target === undefined)
    throw new PlexBindingProtection("unresolved_identity");
  if (matches.length !== 1) throw new PlexBindingProtection("ambiguous_item");
  if (
    target.kind === "movie" &&
    observedEditionTitle(item) !==
      (MOVIE_EDITION_REGISTRY[target.scope.edition].plexLabel || null)
  )
    throw new PlexBindingProtection("metadata_changed");
  return plexScopeKey(target.scope);
}

function assertHierarchy({ item, hierarchy, section }: InventoryRow) {
  if (hierarchy === null)
    throw new PlexBindingProtection("unresolved_identity");
  const { episode, season, show } = hierarchy;
  if (
    episode.ratingKey !== item.ratingKey ||
    episode.parentRatingKey !== item.parentRatingKey ||
    episode.grandparentRatingKey !== item.grandparentRatingKey ||
    episode.index !== item.index ||
    episode.parentIndex !== item.parentIndex ||
    new Set([episode.ratingKey, season.ratingKey, show.ratingKey]).size !== 3 ||
    season.ratingKey !== episode.parentRatingKey ||
    show.ratingKey !== episode.grandparentRatingKey ||
    season.parentRatingKey !== show.ratingKey ||
    season.index !== episode.parentIndex ||
    (season.sectionId !== undefined &&
      season.sectionId !== section.sectionId) ||
    (show.sectionId !== undefined && show.sectionId !== section.sectionId)
  )
    throw new PlexBindingProtection("metadata_changed");
}

type PartClaim = { path: string; ratingKeys: Set<string> };

function assertPartClaims(
  inventory: readonly InventoryRow[],
  parts: readonly Part[],
  prior: readonly { path: string; partId: string; ratingKey: string }[],
) {
  const claims = new Map<string, PartClaim>();
  const claim = (partId: string, path: string, ratingKey: string) => {
    const existing = claims.get(partId);
    if (existing !== undefined && existing.path !== path)
      throw new PlexBindingProtection("ambiguous_item");
    if (existing === undefined)
      claims.set(partId, { path, ratingKeys: new Set([ratingKey]) });
    else existing.ratingKeys.add(ratingKey);
  };
  for (const { path, partId, ratingKey } of prior)
    claim(partId, path, ratingKey);
  for (const { ratingKey, part } of parts) claim(part.id, part.file, ratingKey);
  assertClaimsObservedInScope(inventory, claims);
}

function assertClaimsObservedInScope(
  inventory: readonly InventoryRow[],
  claims: ReadonlyMap<string, PartClaim>,
) {
  for (const { item } of inventory)
    for (const version of item.Media ?? [])
      for (const part of version.Part) {
        const owner = claims.get(String(part.id));
        if (
          owner !== undefined &&
          (owner.path !== part.file || !owner.ratingKeys.has(item.ratingKey))
        )
          throw new PlexBindingProtection("ambiguous_item");
      }
}
