import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  ChampionTipsFileSchema,
  championTipsPath,
  type ChampionTipsFile,
} from "@scout-for-lol/data/tips/output/champion-tips.ts";
import type { TipsSource } from "#src/components/champions/tips/model.ts";

/**
 * Read a champion's generated tips at build time, for the static pages.
 * `directory` is the data package's `tips/generated`; nothing here is reachable
 * from the browser. A champion with no file has no tips (the matrix is pruned);
 * a file that fails its schema, or belongs to another champion, is a broken
 * contract and throws.
 */
export function createTipsSource(directory: string): TipsSource {
  const files = new Map<string, Promise<ChampionTipsFile | null>>();

  async function read(championKey: string): Promise<ChampionTipsFile | null> {
    let text: string;
    try {
      text = await readFile(
        path.join(directory, championTipsPath(championKey)),
        "utf8",
      );
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return null;
      }
      throw error;
    }
    const file = ChampionTipsFileSchema.parse(JSON.parse(text));
    if (file.champion !== championKey) {
      throw new Error(
        `The tips file for ${championKey} holds ${file.champion}`,
      );
    }
    return file;
  }

  return (championKey) => {
    const cached = files.get(championKey);
    if (cached !== undefined) {
      return cached;
    }
    const reading = read(championKey);
    files.set(championKey, reading);
    return reading;
  };
}
