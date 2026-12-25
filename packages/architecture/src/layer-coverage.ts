import { readdir } from "node:fs/promises";
import path from "node:path";
import {
  contains,
  isExactFile,
  layerBase,
  type ResolvedArchitecture,
} from "#src/definition.ts";
import { SCRIPT_FILE } from "#src/options.ts";
import { layerPattern } from "#src/rules.ts";

/** What a workspace that declares layers leaves outside its rules. */
export type LayerGaps = {
  /** Modules in no declared layer, relative to the package root, sorted. */
  unassignedModules: string[];
  /**
   * Layers that may import anything and that some other layer may import,
   * sorted. Naming one in a rule's `to` says little about it.
   */
  openLayers: string[];
};

/** Not product modules: tests, declarations and machine-written trees. */
const NOT_A_MODULE = [
  /\.(?:test|spec)\.[cm]?[jt]sx?$/u,
  /(?:^|\/)__tests__\//u,
  /\.d\.[cm]?ts$/u,
  /(?:^|\/)generated\//u,
];

function layersOf(architecture: ResolvedArchitecture): string[] {
  return [
    ...new Set(
      architecture.boundaries.flatMap(({ from, to }) => [from, ...to]),
    ),
  ];
}

/** Uses the pattern the rules use, so the two cannot disagree on membership. */
function matcher(
  architecture: ResolvedArchitecture,
): (layer: string, module: string) => boolean {
  const base = layerBase(architecture);
  const patterns = new Map<string, RegExp>();
  return (layer, module) => {
    let pattern = patterns.get(layer);
    if (pattern === undefined) {
      pattern = new RegExp(layerPattern(base, layer), "u");
      patterns.set(layer, pattern);
    }
    return pattern.test(module);
  };
}

/**
 * Every other layer is forbidden to import it, as for an entry point. A
 * boundary that lets `import type` through does not close it.
 */
function isClosed(
  architecture: ResolvedArchitecture,
  layers: readonly string[],
  layer: string,
): boolean {
  return layers
    .filter((other) => !contains(other, layer) && !contains(layer, other))
    .every((other) =>
      architecture.boundaries.some(
        ({ from, to, typeImports }) =>
          typeImports !== "exempt" &&
          contains(from, other) &&
          to.some((target) => contains(target, layer)),
      ),
    );
}

/**
 * The modules no layer holds, and the layers no rule holds. Undefined for a
 * workspace that declares no boundaries: it makes no claim about its
 * structure, so there is nothing for a module to be left out of.
 *
 * An owned module needs no layer. Its rule already names every importer.
 */
export function measureLayerGaps(
  architecture: ResolvedArchitecture,
  modules: readonly string[],
): LayerGaps | undefined {
  if (architecture.boundaries.length === 0) return undefined;
  const holds = matcher(architecture);
  const layers = layersOf(architecture);
  const restricted = new Set(
    layers.filter(
      (layer) =>
        architecture.boundaries.some(({ from }) => from === layer) ||
        isClosed(architecture, layers, layer),
    ),
  );
  const unassigned: string[] = [];
  const open = new Set<string>();
  for (const module of modules) {
    if (
      !SCRIPT_FILE.test(module) ||
      NOT_A_MODULE.some((pattern) => pattern.test(module)) ||
      architecture.owners.some((owner) => holds(owner.module, module))
    ) {
      continue;
    }
    const holders = layers.filter((layer) => holds(layer, module));
    // Layers that hold one module are nested, so the longest is the innermost.
    const innermost = holders.sort((a, b) => b.length - a.length)[0];
    if (innermost === undefined) unassigned.push(module);
    else if (!holders.some((layer) => restricted.has(layer)))
      open.add(innermost);
  }
  return {
    unassignedModules: unassigned.sort(),
    openLayers: [...open].sort(),
  };
}

/** A non-empty directory, or a file such as `index.ts` or `page.astro`. */
async function existsOnDisk(root: string, layer: string): Promise<boolean> {
  const absolute = path.join(root, layer);
  const siblings = await entriesOf(path.dirname(absolute));
  const name = path.basename(absolute);
  if (siblings.some((entry) => entry.startsWith(`${name}.`))) return true;
  if (!siblings.includes(name)) return false;
  const entries = await entriesOf(absolute);
  return entries.length > 0;
}

/** Empty when the directory is missing; any other failure throws. */
async function entriesOf(directory: string): Promise<string[]> {
  try {
    return await readdir(directory);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

/**
 * Layers whose rules cannot mean anything: one that names no file, and one
 * that holds every module and so separates nothing. Neither can be recorded.
 */
export async function meaninglessLayers(
  packageRoot: string,
  architecture: ResolvedArchitecture,
  modules: readonly string[],
): Promise<string[]> {
  const holds = matcher(architecture);
  const scripts = modules.filter((module) => SCRIPT_FILE.test(module));
  const root = path.join(packageRoot, layerBase(architecture));
  const errors: string[] = [];
  for (const layer of layersOf(architecture)) {
    const held = scripts.filter((module) => holds(layer, module)).length;
    if (held === scripts.length) {
      errors.push(
        `layer "${layer}" holds every module, so its rules separate nothing; name narrower layers in architecture.config.ts`,
      );
    } else if (held === 0 && !(await existsOnDisk(root, layer))) {
      errors.push(
        `layer "${layer}" matches no file, so its rules check nothing; correct or remove the path in architecture.config.ts`,
      );
    }
  }
  return errors;
}

/**
 * Exact files an owner allows that are not there. A renamed file would leave an
 * entry that allows nothing, or allows whatever later takes the name.
 */
export function missingExactFiles(
  architecture: ResolvedArchitecture,
  modules: readonly string[],
): string[] {
  const base = layerBase(architecture);
  return architecture.owners.flatMap(({ name, allowedFrom }) =>
    allowedFrom
      .filter(
        (entry) => isExactFile(entry) && !modules.includes(`${base}${entry}`),
      )
      .map(
        (entry) =>
          `owner "${name}" allows the file "${entry}", which does not exist; correct or remove it in architecture.config.ts`,
      ),
  );
}
