/**
 * A workspace's `architecture-gaps.json` only shrinks.
 *
 * `check-architecture` compares the file with the workspace's modules in that
 * workspace's `lint`: a new gap fails, and so does an entry whose gap is
 * closed. What it cannot see is an entry added by hand along with the gap.
 * That needs the change base, so it is checked here, in a task that every run
 * includes and that is never cached.
 */
import {
  LAYER_GAPS_FILE,
  newLayerGaps,
  parseLayerGaps,
} from "@shepherdjerred/architecture/layer-gaps";
import { resolveChangeBase, textAt } from "../../tools/change-scope.ts";

/** Present at every base where the rule was already in force. */
const RULE_SOURCE = "packages/architecture/src/layer-gaps.ts";

/** A file's text at the change base, or undefined when it is absent there. */
export type BaseReader = (file: string) => Promise<string | undefined>;

export async function changeBaseReader(root: string): Promise<BaseReader> {
  const base = await resolveChangeBase("compliance-check", root, Bun.env);
  return async (file) => await textAt(root, base, file);
}

/** Errors for recorded gaps that the change base did not have. */
export async function collectArchitectureGapErrors(
  root: string,
  directories: Iterable<string>,
  openBase: (root: string) => Promise<BaseReader> = changeBaseReader,
): Promise<string[]> {
  const recorded: { file: string; text: string }[] = [];
  for (const directory of directories) {
    const file = `${directory}/${LAYER_GAPS_FILE}`;
    const source = Bun.file(`${root}/${file}`);
    if (await source.exists())
      recorded.push({ file, text: await source.text() });
  }
  if (recorded.length === 0) return [];
  const readBase = await openBase(root);
  // Only the change that introduces the rule may record gaps.
  if ((await readBase(RULE_SOURCE)) === undefined) return [];

  const errors: string[] = [];
  for (const { file, text } of recorded) {
    const before = await readBase(file);
    const added = newLayerGaps(
      parseLayerGaps(text),
      before === undefined
        ? { unassignedModules: [], openLayers: [] }
        : parseLayerGaps(before),
    );
    for (const entry of [
      ...added.unassignedModules,
      ...added.openLayers.map((layer) => `layer "${layer}"`),
    ]) {
      errors.push(
        `${file}: ${entry} is new since the change base: the file only shrinks, so give it a rule in architecture.config.ts instead (packages/architecture/README.md)`,
      );
    }
  }
  return errors;
}
