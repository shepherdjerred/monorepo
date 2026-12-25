import { z } from "zod";

/**
 * The one rule every package gets for free. Named here so a package cannot
 * accidentally shadow it with a boundary of the same name.
 */
export const CIRCULAR_RULE_NAME = "no-circular";

/**
 * Prefix applied to the negative-fixture variant of a boundary rule, so a
 * fixture violation is never confused with a real source violation.
 */
export const FIXTURE_RULE_PREFIX = "negative-";

/** Default directory holding the deliberate violations that prove the rules bite. */
export const DEFAULT_FIXTURE_ROOT = "architecture-fixtures";

const SEGMENT = "[a-z0-9]+(?:-[a-z0-9]+)*";

/**
 * A layer is a directory under the source root, named as one or more kebab-case
 * segments. Nesting is permitted because not every package puts its layers
 * directly under `src/`: monarch's vendor adapters live in `src/lib/`, and
 * narrowing its source root to match would take `src/index.ts` out of the
 * cycle check. Restricting the shape to literal segments keeps the generated
 * regular expressions literal — a layer path can never smuggle regex syntax
 * into a rule.
 */
const LAYER_PATH = new RegExp(`^${SEGMENT}(?:/${SEGMENT})*$`, "u");

const RULE_NAME = new RegExp(`^${SEGMENT}$`, "u");

/**
 * A directory relative to the package root. Wider than a layer path because
 * real roots are not all kebab-case (`private_dot_config`), but still literal:
 * no character here means anything to a regular expression.
 */
const SOURCE_ROOT = /^[\w-]+(?:\/[\w-]+)*$/u;

const DEFAULT_SOURCE_ROOT = "src";

const LayerBoundarySchema = z.object({
  /** dependency-cruiser rule name. Appears verbatim in violation output. */
  name: z.string().regex(RULE_NAME),
  /** Why the boundary exists. dependency-cruiser prints it next to every violation. */
  comment: z.string().min(1),
  /** Layer directory the rule applies from, relative to the source root. */
  from: z.string().regex(LAYER_PATH),
  /** Layer directories `from` may not depend on, relative to the source root. */
  to: z.array(z.string().regex(LAYER_PATH)).min(1),
});

/**
 * A set of sibling layers, none of which may depend on another — a horizontal
 * rule rather than a vertical one. Monarch's per-vendor statement parsers are
 * the motivating case: there is no ordering among them, only the requirement
 * that each stays self-contained.
 *
 * It expands to one ordinary boundary per member, which is the point. Writing
 * the same N×(N−1) matrix by hand states one architectural idea as N unrelated
 * rules, and nothing then keeps the matrix symmetric when a member is added.
 */
const IsolatedGroupSchema = z.object({
  /**
   * Prefix for the generated rule names. Each member yields
   * `<name>-<member with slashes replaced by dashes>`.
   */
  name: z.string().regex(RULE_NAME),
  /** Why the members must stay independent. Applied to every generated rule. */
  comment: z.string().min(1),
  /** The mutually independent layers, relative to the source root. */
  layers: z.array(z.string().regex(LAYER_PATH)).min(2),
});

type IsolatedGroup = z.output<typeof IsolatedGroupSchema>;

/**
 * A module only the named places may import. A boundary says what one layer
 * may not reach; an owner says who may reach one module, so a file added
 * anywhere else in the package is covered without being listed.
 */
const OwnerSchema = z.object({
  /** dependency-cruiser rule name. Appears verbatim in violation output. */
  name: z.string().regex(RULE_NAME),
  /** Why the module's importers are restricted. Printed next to every violation. */
  comment: z.string().min(1),
  /** The owned module: a file stem or a directory under the source root, without extension. */
  module: z.string().regex(LAYER_PATH),
  /** Layers or file stems that may import it, besides the module's own files. */
  allowedFrom: z.array(z.string().regex(LAYER_PATH)).default([]),
  /** "exempt" lets `*.test.*` and `*.spec.*` files import the module from anywhere. */
  tests: z.enum(["enforced", "exempt"]).default("enforced"),
});

export type Owner = z.output<typeof OwnerSchema>;

/**
 * Whether `ancestor` contains `descendant` in the directory tree, counting a
 * layer as containing itself.
 *
 * A layer path becomes an anchored directory pattern, so containment is not a
 * stylistic concern: `^src/lib/` matches every file under `src/lib/amazon/`
 * too. Two layers in a containment relationship cannot both be treated as
 * distinct regions of the tree.
 */
export function contains(ancestor: string, descendant: string): boolean {
  return descendant === ancestor || descendant.startsWith(`${ancestor}/`);
}

/** Rule and fixture names are flat, so a nested layer path is flattened. */
export function flattenLayerPath(layer: string): string {
  return layer.replaceAll("/", "-");
}

/**
 * What an owner's fixtures are named after, before the trailing dash. It uses
 * the rule name rather than the module path so that two owners of one module
 * would still need separate fixtures.
 */
export function ownerFixtureStem(owner: Owner): string {
  return `owned-${owner.name}`;
}

/**
 * Fixture files are selected by a flattened layer prefix plus a trailing dash.
 * Distinct layer paths can therefore still overlap: `foo` matches fixtures for
 * both `foo-*` and `foo-bar-*`. Such boundaries cannot share the flat fixture
 * directory, because one deliberate violation would exercise both rules.
 */
function fixturePrefixesOverlap(first: string, second: string): boolean {
  return (
    first === second ||
    first.startsWith(`${second}-`) ||
    second.startsWith(`${first}-`)
  );
}

function expandIsolatedGroup(group: IsolatedGroup): LayerBoundary[] {
  return group.layers.map((layer) => ({
    name: `${group.name}-${flattenLayerPath(layer)}`,
    comment: group.comment,
    from: layer,
    to: group.layers.filter((other) => other !== layer),
  }));
}

type IssueSink = {
  addIssue: (issue: { code: "custom"; message: string }) => void;
};

/**
 * A boundary's targets have to be regions distinct from its source, and from
 * each other.
 *
 * This is stricter than `to.includes(from)` because layer paths nest. A
 * boundary from `lib/amazon` targeting `lib` generates `to: ^src/(lib)/`,
 * which every import *inside* `src/lib/amazon/` matches — ordinary same-layer
 * imports would be reported as cross-layer violations, and the reverse
 * direction makes the rule claim the descendant's files as its own sources.
 * Targeting both a layer and its descendant is merely redundant, but it reads
 * as though the narrower one adds something, so it is refused too.
 */
function checkTargetContainsSource(
  boundary: LayerBoundary,
  target: string,
  sink: IssueSink,
): void {
  if (contains(target, boundary.from) || contains(boundary.from, target)) {
    sink.addIssue({
      code: "custom",
      message: `boundary "${boundary.name}" forbids "${boundary.from}" from depending on "${target}", which is the same layer or contains it`,
    });
  }
}

function checkTargetDescendants(
  boundary: LayerBoundary,
  target: string,
  sink: IssueSink,
): void {
  for (const other of boundary.to) {
    if (target !== other && contains(target, other)) {
      sink.addIssue({
        code: "custom",
        message: `boundary "${boundary.name}" targets both "${target}" and its descendant "${other}"; the wider target already covers it`,
      });
    }
  }
}

function checkTargets(boundary: LayerBoundary, sink: IssueSink): void {
  for (const target of boundary.to) {
    checkTargetContainsSource(boundary, target, sink);
    checkTargetDescendants(boundary, target, sink);
  }
}

function checkIsolatedGroup(group: IsolatedGroup, sink: IssueSink): void {
  if (new Set(group.layers).size !== group.layers.length) {
    sink.addIssue({
      code: "custom",
      message: `isolated group "${group.name}" repeats a layer`,
    });
  }
  for (const layer of group.layers) {
    for (const other of group.layers) {
      if (layer !== other && contains(layer, other)) {
        sink.addIssue({
          code: "custom",
          message: `isolated group "${group.name}" contains "${layer}" and its descendant "${other}"; a group's members have to be disjoint regions of the tree`,
        });
      }
    }
  }
}

function checkFixturePrefixOverlaps(
  boundary: LayerBoundary,
  prefixes: ReadonlyMap<string, string>,
  sink: IssueSink,
): void {
  const prefix = flattenLayerPath(boundary.from);
  for (const [otherPrefix, otherLayer] of prefixes) {
    if (fixturePrefixesOverlap(prefix, otherPrefix)) {
      sink.addIssue({
        code: "custom",
        message: `layers "${otherLayer}" and "${boundary.from}" have overlapping fixture prefixes "${otherPrefix}-" and "${prefix}-"`,
      });
    }
  }
}

function checkBoundaryName(
  boundary: LayerBoundary,
  names: ReadonlySet<string>,
  sink: IssueSink,
): void {
  if (boundary.name === CIRCULAR_RULE_NAME) {
    sink.addIssue({
      code: "custom",
      message: `"${CIRCULAR_RULE_NAME}" is always enforced and cannot be redefined as a boundary`,
    });
  }
  if (names.has(boundary.name)) {
    sink.addIssue({
      code: "custom",
      message: `duplicate boundary name "${boundary.name}"`,
    });
  }
}

function checkRepeatedTargets(boundary: LayerBoundary, sink: IssueSink): void {
  if (new Set(boundary.to).size !== boundary.to.length) {
    sink.addIssue({
      code: "custom",
      message: `boundary "${boundary.name}" repeats a target layer`,
    });
  }
}

function checkOwnerName(
  owner: Owner,
  names: ReadonlySet<string>,
  sink: IssueSink,
): void {
  if (owner.name === CIRCULAR_RULE_NAME) {
    sink.addIssue({
      code: "custom",
      message: `"${CIRCULAR_RULE_NAME}" is always enforced and cannot be redefined as an owner`,
    });
  }
  if (names.has(owner.name)) {
    sink.addIssue({
      code: "custom",
      message: `duplicate rule name "${owner.name}"`,
    });
  }
}

/**
 * An allowed importer has to be a region distinct from the owned module. One
 * inside the module is already allowed, and one containing it would read as
 * though the module's neighbours were a separate place.
 */
function checkAllowedImporters(owner: Owner, sink: IssueSink): void {
  if (new Set(owner.allowedFrom).size !== owner.allowedFrom.length) {
    sink.addIssue({
      code: "custom",
      message: `owner "${owner.name}" repeats an allowed importer`,
    });
  }
  for (const entry of owner.allowedFrom) {
    if (contains(entry, owner.module) || contains(owner.module, entry)) {
      sink.addIssue({
        code: "custom",
        message: `owner "${owner.name}" allows "${entry}", which is the owned module or overlaps it; the module's own files are always allowed`,
      });
    }
  }
}

function checkOwnerFixturePrefix(
  owner: Owner,
  boundaryPrefixes: ReadonlyMap<string, string>,
  otherOwners: readonly Owner[],
  sink: IssueSink,
): void {
  const stem = ownerFixtureStem(owner);
  for (const [prefix, layer] of boundaryPrefixes) {
    if (fixturePrefixesOverlap(prefix, stem)) {
      sink.addIssue({
        code: "custom",
        message: `owner "${owner.name}" and layer "${layer}" have overlapping fixture prefixes`,
      });
    }
  }
  for (const other of otherOwners) {
    if (fixturePrefixesOverlap(ownerFixtureStem(other), stem)) {
      sink.addIssue({
        code: "custom",
        message: `owners "${other.name}" and "${owner.name}" have overlapping fixture prefixes`,
      });
    }
  }
}

function checkSourceRoots(roots: readonly string[], sink: IssueSink): void {
  for (const [index, root] of roots.entries()) {
    for (const other of roots.slice(index + 1)) {
      if (contains(root, other) || contains(other, root)) {
        sink.addIssue({
          code: "custom",
          message: `sourceRoots "${root}" and "${other}" are the same directory or one contains the other`,
        });
      }
    }
  }
}

/**
 * With one source root a layer path is relative to it. With several, that
 * would leave `harness` meaning any of `tests/harness` and `tools/harness`, so
 * a layer path starts at the package root and has to name the source root it
 * is in. One that does not is refused rather than searched for.
 */
function checkLayerRoot(
  layer: string,
  owner: string,
  context: { roots: readonly string[]; sink: IssueSink },
): void {
  if (!context.roots.some((root) => contains(root, layer))) {
    context.sink.addIssue({
      code: "custom",
      message: `${owner} names "${layer}", which is in none of the source roots ${context.roots.join(", ")}; with several sourceRoots a path starts at the package root`,
    });
  }
}

function checkLayerRoots(
  roots: readonly string[],
  rules: { boundaries: readonly LayerBoundary[]; owners: readonly Owner[] },
  sink: IssueSink,
): void {
  const context = { roots, sink };
  for (const boundary of rules.boundaries) {
    for (const layer of [boundary.from, ...boundary.to]) {
      checkLayerRoot(layer, `boundary "${boundary.name}"`, context);
    }
  }
  for (const owner of rules.owners) {
    for (const layer of [owner.module, ...owner.allowedFrom]) {
      checkLayerRoot(layer, `owner "${owner.name}"`, context);
    }
  }
}

const ArchitectureDefinitionSchema = z
  .object({
    /**
     * The one directory the cruise starts from, relative to the package root
     * (default `src`). Layer paths are relative to it.
     */
    sourceRoot: z.string().regex(SOURCE_ROOT).optional(),
    /**
     * Several directories, cruised as one graph, for a package whose modules
     * do not share one. Layer paths are relative to the package root. Declare
     * this or `sourceRoot`, not both.
     */
    sourceRoots: z.array(z.string().regex(SOURCE_ROOT)).min(2).optional(),
    /** tsconfig used to resolve and transpile, relative to the package root. */
    tsConfigFileName: z.string().min(1).default("tsconfig.json"),
    /**
     * Layer boundaries. `no-circular` is always enforced and is deliberately
     * not expressible here.
     */
    boundaries: z.array(LayerBoundarySchema).default([]),
    /** Mutual-independence groups, expanded into ordinary boundaries. */
    isolatedGroups: z.array(IsolatedGroupSchema).default([]),
    /** Modules that only the named places may import. */
    owners: z.array(OwnerSchema).default([]),
  })
  .superRefine((definition, context) => {
    const boundaries = expandBoundaries(definition);
    if (definition.sourceRoots !== undefined) {
      if (definition.sourceRoot !== undefined) {
        context.addIssue({
          code: "custom",
          message: "declare sourceRoot or sourceRoots, not both",
        });
      }
      checkSourceRoots(definition.sourceRoots, context);
      checkLayerRoots(
        definition.sourceRoots,
        { boundaries, owners: definition.owners },
        context,
      );
    }
    const seenNames = new Set<string>();
    const seenFixturePrefixes = new Map<string, string>();
    for (const group of definition.isolatedGroups) {
      checkIsolatedGroup(group, context);
    }
    for (const boundary of boundaries) {
      const prefix = flattenLayerPath(boundary.from);
      checkFixturePrefixOverlaps(boundary, seenFixturePrefixes, context);
      seenFixturePrefixes.set(prefix, boundary.from);
      checkBoundaryName(boundary, seenNames, context);
      seenNames.add(boundary.name);
      checkTargets(boundary, context);
      checkRepeatedTargets(boundary, context);
    }
    for (const [index, owner] of definition.owners.entries()) {
      checkOwnerName(owner, seenNames, context);
      seenNames.add(owner.name);
      checkAllowedImporters(owner, context);
      checkOwnerFixturePrefix(
        owner,
        seenFixturePrefixes,
        definition.owners.slice(0, index),
        context,
      );
    }
  });

/** What a package writes in `architecture.config.ts`. */
export type ArchitectureDefinition = z.input<
  typeof ArchitectureDefinitionSchema
>;

export type LayerBoundary = z.output<typeof LayerBoundarySchema>;

/**
 * A definition with every default filled in, every isolated group expanded,
 * and every invariant checked. Groups are gone by this point on purpose:
 * everything downstream — rule generation, fixture derivation, the coverage
 * guard — sees one flat boundary list and needs to know nothing about how a
 * boundary was declared.
 */
export type ResolvedArchitecture = (
  | { sourceRoot: string }
  | { sourceRoots: string[] }
) & {
  tsConfigFileName: string;
  boundaries: LayerBoundary[];
  owners: Owner[];
};

/** Every directory the cruise covers, relative to the package root. */
export function sourceRootsOf(
  architecture: ResolvedArchitecture,
): readonly string[] {
  return "sourceRoots" in architecture
    ? architecture.sourceRoots
    : [architecture.sourceRoot];
}

/** What a layer path is relative to, as a path prefix from the package root. */
export function layerBase(architecture: ResolvedArchitecture): string {
  return "sourceRoots" in architecture ? "" : `${architecture.sourceRoot}/`;
}

function expandBoundaries(definition: {
  boundaries: LayerBoundary[];
  isolatedGroups: IsolatedGroup[];
}): LayerBoundary[] {
  return [
    ...definition.boundaries,
    ...definition.isolatedGroups.flatMap((group) => expandIsolatedGroup(group)),
  ];
}

export function resolveArchitecture(definition: unknown): ResolvedArchitecture {
  const parsed = ArchitectureDefinitionSchema.parse(definition);
  return {
    ...(parsed.sourceRoots === undefined
      ? { sourceRoot: parsed.sourceRoot ?? DEFAULT_SOURCE_ROOT }
      : { sourceRoots: parsed.sourceRoots }),
    tsConfigFileName: parsed.tsConfigFileName,
    boundaries: expandBoundaries(parsed),
    owners: parsed.owners,
  };
}
