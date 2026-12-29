import type { IRegularForbiddenRuleType } from "dependency-cruiser";
import {
  CIRCULAR_RULE_NAME,
  FIXTURE_RULE_PREFIX,
  isExactFile,
  layerBase,
  type LayerBoundary,
  type Owner,
  type ResolvedArchitecture,
} from "#src/definition.ts";
import { assignFixtures } from "#src/fixtures.ts";

/**
 * Eager runtime import cycles only.
 *
 * `viaOnly` narrows the rule to cycles in which every edge is an eager import.
 * A cycle closed by an `await import()` inside a function body resolves at call
 * time, long after every module has finished initialising, so it cannot make
 * initialisation order significant. It is also the sanctioned way to break a
 * registry cycle: a module that is itself registered but needs to look up the
 * complete registry cannot import it eagerly, by construction, so flagging the
 * deferral would leave no way to comply.
 *
 * Type-only edges are deliberately *not* excluded. dependency-cruiser's label
 * for them is not reliable — see `type-imports.ts` — so an exclusion could
 * silently do nothing.
 */
function circularRule(): IRegularForbiddenRuleType {
  return {
    name: CIRCULAR_RULE_NAME,
    comment:
      "An eager runtime import cycle makes module initialisation order significant, which is a " +
      "latent crash. Break it by extracting the shared piece into a module both sides depend on, " +
      "by inverting one of the two dependencies, or — for a registry lookup that cannot be " +
      "resolved eagerly — by deferring one edge behind an await import().",
    severity: "error",
    from: {},
    to: {
      circular: true,
      viaOnly: { dependencyTypesNot: ["dynamic-import"] },
    },
  };
}

/**
 * A layer is its directory *and* the module of the same name beside it.
 *
 * Scout-for-lol has both `src/configuration/` and `src/configuration.ts`, and
 * the root file is the bulk of the layer. Matching only `src/configuration/`
 * left it exempt, so the layer could import anything it liked through its own
 * front door and the rule still reported clean. `(?:/|\.)` covers the
 * directory and every `configuration.*` module without an extension list to
 * drift, and cannot bleed into a sibling: `^src/report(?:/|\.)` does not match
 * `report-lake.ts`, because the next character is a dash.
 */
const LAYER_BOUNDARY_SUFFIX = String.raw`(?:/|\.)`;

function layerAlternation(base: string, layers: string[]): string {
  return `^${base}(${layers.join("|")})${LAYER_BOUNDARY_SUFFIX}`;
}

/** Matches every file of one layer, or the one file an exact entry names. */
export function layerPattern(base: string, layer: string): string {
  if (isExactFile(layer)) {
    const escaped = layer.replaceAll(".", String.raw`\.`);
    if (layer.endsWith(".astro")) {
      return `^${base}${escaped}(?:\\.ts)?$`;
    }
    return `^${base}${escaped}$`;
  }
  return `^${base}${layer}${LAYER_BOUNDARY_SUFFIX}`;
}

function targetPattern(
  architecture: ResolvedArchitecture,
  boundary: LayerBoundary,
): string {
  return layerAlternation(layerBase(architecture), boundary.to);
}

const TEST_FILE = String.raw`\.(?:test|spec)\.[cm]?[jt]sx?$`;

function boundaryRule(
  architecture: ResolvedArchitecture,
  boundary: LayerBoundary,
  name: string,
  fromPattern: string,
): IRegularForbiddenRuleType {
  return {
    name,
    comment: boundary.comment,
    severity: "error",
    from: {
      path: fromPattern,
      ...(boundary.tests === "exempt" ? { pathNot: TEST_FILE } : {}),
    },
    to: { path: targetPattern(architecture, boundary) },
  };
}

function ownerRule(
  architecture: ResolvedArchitecture,
  owner: Owner,
  name: string,
  from: IRegularForbiddenRuleType["from"],
): IRegularForbiddenRuleType {
  return {
    name,
    comment: owner.comment,
    severity: "error",
    from,
    to: { path: layerPattern(layerBase(architecture), owner.module) },
  };
}

/** Every file except the owned module's own, its allowed importers and exempt tests. */
function disallowedImporters(
  architecture: ResolvedArchitecture,
  owner: Owner,
): IRegularForbiddenRuleType["from"] {
  return {
    pathNot: [
      ...[owner.module, ...owner.allowedFrom].map((layer) =>
        layerPattern(layerBase(architecture), layer),
      ),
      ...(owner.tests === "exempt" ? [TEST_FILE] : []),
    ],
  };
}

/** The rules enforced against a package's real source tree. */
export function sourceRules(
  architecture: ResolvedArchitecture,
): IRegularForbiddenRuleType[] {
  return [
    circularRule(),
    ...architecture.boundaries.map((boundary) =>
      boundaryRule(
        architecture,
        boundary,
        boundary.name,
        layerPattern(layerBase(architecture), boundary.from),
      ),
    ),
    ...architecture.owners.map((owner) =>
      ownerRule(
        architecture,
        owner,
        owner.name,
        disallowedImporters(architecture, owner),
      ),
    ),
  ];
}

/**
 * The same rules, re-pointed at the negative-fixture directory. Deriving them
 * rather than restating them is the whole point: a boundary can never be
 * proven by a fixture that has drifted away from the rule it is proving.
 *
 * Each rule applies from the fixtures {@link assignFixtures} gives it.
 */
export function fixtureRules(
  architecture: ResolvedArchitecture,
  fixtureRoot: string,
  fixtureFiles: readonly string[],
): IRegularForbiddenRuleType[] {
  const assigned = assignFixtures(architecture, fixtureRoot, fixtureFiles);
  const fromPattern = ({ name }: LayerBoundary | Owner) => {
    const files = (assigned.get(name) ?? []).map((file) => RegExp.escape(file));
    return `^${fixtureRoot}/(?:${files.join("|")})$`;
  };
  return [
    ...architecture.boundaries.map((boundary) =>
      boundaryRule(
        architecture,
        boundary,
        fixtureRuleName(boundary),
        fromPattern(boundary),
      ),
    ),
    ...architecture.owners.map((owner) =>
      ownerRule(architecture, owner, fixtureRuleName(owner), {
        path: fromPattern(owner),
      }),
    ),
  ];
}

function fixtureRuleName(rule: LayerBoundary | Owner): string {
  return `${FIXTURE_RULE_PREFIX}${rule.name}`;
}

/**
 * Rules, by the name they report under, that allow `import type`. The cruise
 * reports every edge; `withoutTypeImports` then drops the exempt ones.
 */
export function typeExemptRuleNames(
  architecture: ResolvedArchitecture,
): ReadonlySet<string> {
  return new Set(
    architecture.boundaries
      .filter(({ typeImports }) => typeImports === "exempt")
      .flatMap((boundary) => [boundary.name, fixtureRuleName(boundary)]),
  );
}

/** Every fixture rule name a complete negative-fixture suite must trigger. */
export function expectedFixtureRuleNames(
  architecture: ResolvedArchitecture,
): string[] {
  return [...architecture.boundaries, ...architecture.owners]
    .map((rule) => fixtureRuleName(rule))
    .sort();
}
