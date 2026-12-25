import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { LayerGaps } from "#src/layer-coverage.ts";

/**
 * The gaps a workspace had when the layer rule landed, beside its
 * `architecture.config.ts`. Being the workspace's own file, it is hashed by
 * that workspace's `lint` and changes to it select that workspace.
 */
export const LAYER_GAPS_FILE = "architecture-gaps.json";

const LayerGapsSchema = z
  .object({
    version: z.literal(1),
    unassignedModules: z.array(z.string().min(1)),
    openLayers: z.array(z.string().min(1)),
  })
  .strict();

const NO_GAPS: LayerGaps = { unassignedModules: [], openLayers: [] };

export function parseLayerGaps(text: string): LayerGaps {
  const { unassignedModules, openLayers } = LayerGapsSchema.parse(
    JSON.parse(text),
  );
  return { unassignedModules, openLayers };
}

/** One list as Prettier writes it: on one line when that fits in 80 columns. */
function formatList(name: string, entries: readonly string[], end: string) {
  const items = entries.map((entry) => JSON.stringify(entry));
  const line = `  "${name}": [${items.join(", ")}]${end}`;
  return line.length <= 80
    ? line
    : `  "${name}": [\n${items.map((item) => `    ${item}`).join(",\n")}\n  ]${end}`;
}

export function formatLayerGaps(gaps: LayerGaps): string {
  return [
    "{",
    '  "version": 1,',
    formatList("unassignedModules", gaps.unassignedModules, ","),
    formatList("openLayers", gaps.openLayers, ""),
    "}",
    "",
  ].join("\n");
}

/** The recorded gaps, or undefined when the workspace has no such file. */
export async function readLayerGaps(
  packageRoot: string,
): Promise<LayerGaps | undefined> {
  try {
    return parseLayerGaps(
      await readFile(path.join(packageRoot, LAYER_GAPS_FILE), "utf8"),
    );
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

/** Drop the entries whose gap is closed, and the file with the last of them. */
export async function shrinkLayerGaps(
  packageRoot: string,
  measured: LayerGaps | undefined,
): Promise<void> {
  const recorded = await readLayerGaps(packageRoot);
  if (recorded === undefined) return;
  const now = measured ?? NO_GAPS;
  const kept: LayerGaps = {
    unassignedModules: recorded.unassignedModules.filter((module) =>
      now.unassignedModules.includes(module),
    ),
    openLayers: recorded.openLayers.filter((layer) =>
      now.openLayers.includes(layer),
    ),
  };
  const file = path.join(packageRoot, LAYER_GAPS_FILE);
  await (isEmpty(kept)
    ? rm(file)
    : writeFile(file, formatLayerGaps(kept), "utf8"));
}

function added(now: readonly string[], before: readonly string[]): string[] {
  return now.filter((entry) => !before.includes(entry));
}

/** What `gaps` has and `recorded` does not. */
export function newLayerGaps(gaps: LayerGaps, recorded: LayerGaps): LayerGaps {
  return {
    unassignedModules: added(
      gaps.unassignedModules,
      recorded.unassignedModules,
    ),
    openLayers: added(gaps.openLayers, recorded.openLayers),
  };
}

/** Printed once, after the errors about missing layers. */
const HOW_TO_ASSIGN = [
  "Every module needs a layer that a rule restricts. In architecture.config.ts, do one of:",
  "  - move the module into a layer's directory;",
  "  - add a boundary `from` its directory or file name, with what it may not import;",
  "  - for an entry point, add an owner, which names the only files that may import it.",
  `Each new rule needs a fixture. ${LAYER_GAPS_FILE} only shrinks: do not add to it.`,
  'See "Every module has a layer" in packages/architecture/README.md.',
].join("\n");

const STALE = `remove it from ${LAYER_GAPS_FILE} (\`bun run check-architecture --write\` in this workspace does)`;

function isSortedAndUnique(entries: readonly string[]): boolean {
  return entries.every((entry, index) => {
    const previous = entries[index - 1];
    return previous === undefined || previous < entry;
  });
}

/** Errors for gaps that are not recorded, and for records without a gap. */
export function compareLayerGaps(
  measured: LayerGaps | undefined,
  recorded: LayerGaps | undefined,
): { errors: string[]; advice: string } {
  if (measured === undefined) {
    return {
      errors:
        recorded === undefined
          ? []
          : [
              `${LAYER_GAPS_FILE} exists, but architecture.config.ts declares no boundaries; restore them or delete the file`,
            ],
      advice: "",
    };
  }
  const known = recorded ?? NO_GAPS;
  const fresh = newLayerGaps(measured, known);
  const gone = newLayerGaps(known, measured);
  const missing = [
    ...fresh.unassignedModules.map(
      (module) => `${module} belongs to no declared layer`,
    ),
    ...fresh.openLayers.map(
      (layer) =>
        `layer "${layer}" has no rule about what it may import, and another layer may import it`,
    ),
  ];
  const errors = [
    ...missing,
    ...gone.unassignedModules.map(
      (module) =>
        `stale entry ${module}: it now has a layer or is gone; ${STALE}`,
    ),
    ...gone.openLayers.map(
      (layer) =>
        `stale entry layer "${layer}": it is now restricted or gone; ${STALE}`,
    ),
  ];
  if (
    ![known.unassignedModules, known.openLayers].every((entries) =>
      isSortedAndUnique(entries),
    )
  ) {
    errors.push(
      `${LAYER_GAPS_FILE} is not sorted and unique: keep each list in code-unit order`,
    );
  }
  if (recorded !== undefined && isEmpty(recorded)) {
    errors.push(`${LAYER_GAPS_FILE} records nothing; delete it`);
  }
  return { errors, advice: missing.length > 0 ? HOW_TO_ASSIGN : "" };
}

function isEmpty(gaps: LayerGaps): boolean {
  return gaps.unassignedModules.length === 0 && gaps.openLayers.length === 0;
}
