import { mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { SHALLOW_HISTORY_DEPTH } from "#src/pipeline/git-history.ts";
import { fetchGoldenPack } from "./compact-golden.ts";
import { CommitSchema, git, verifyObjects } from "./git.ts";
import { TrainPackSchema } from "./golden.ts";
const { join } = path;

/**
 * Keep the recent slice in one self-contained pack inside the normal full
 * store. During the ordinary golden GC, exclude the objects already in that
 * pack. Both pools then carry a complete repository with no second copy of
 * the train seed. Only a private train clone discards the historical pack.
 */
export async function packTrainHistory(workspace: string, commit: string) {
  CommitSchema.parse(commit);
  if (
    (await git(workspace, ["rev-parse", "--is-shallow-repository"])) !== "false"
  )
    throw new Error("Golden history is incomplete");
  const temp = await mkdtemp(join(workspace, ".git", "train-"));
  try {
    await fetchGoldenPack(workspace, temp, commit, SHALLOW_HISTORY_DEPTH);
    const source = join(temp, "objects", "pack");
    const destination = join(workspace, ".git", "objects", "pack");
    const files = await readdir(source);
    const packs = files.filter((name) => name.endsWith(".pack"));
    if (packs.length !== 1 || packs[0] === undefined)
      throw new Error("Expected exactly one train pack");
    const shallow = await Bun.file(join(temp, "shallow")).text();
    const marker = TrainPackSchema.parse({
      pack: packs[0].slice(5, -5),
      shallow: shallow.trim().split("\n"),
    });
    const prefix = `pack-${marker.pack}`;
    for (const name of files) {
      if (!name.startsWith(`${prefix}.`))
        throw new Error("Unexpected train pack file");
      await rename(join(source, name), join(destination, name));
    }
    const keep = join(destination, `${prefix}.keep`);
    await writeFile(keep, "Train history\n", { flag: "wx" });
    try {
      await git(workspace, [
        "-c",
        "repack.packKeptObjects=false",
        "-c",
        "repack.writeBitmaps=false",
        "gc",
        "--prune=now",
        "--quiet",
      ]);
    } finally {
      await rm(keep);
    }
    await verifyObjects(workspace, commit);
    return marker;
  } finally {
    await rm(temp, { recursive: true });
  }
}
