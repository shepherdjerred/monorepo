import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { ContentProof } from "#filesystem/content-proof.ts";
import { FileOperationConflict } from "#filesystem/operations-types.ts";
import { movieContentMeasurements } from "./movie-content.ts";
import { MovieStagingCheckpoint } from "./movie-staging.ts";

it("resumes a publication checksum across invocations and remeasures changed content", async () => {
  const folder = await realpath(
    await mkdtemp(path.join(tmpdir(), "media-movie-proof-")),
  );
  try {
    const roots = {
      control: path.join(folder, "control"),
      library: path.join(folder, "library"),
      downloads: path.join(folder, "downloads"),
    };
    for (const root of Object.values(roots)) await mkdir(root);
    const checkpoint = vi.fn(() => Promise.resolve());
    const options = {
      roots,
      operationId: crypto.randomUUID(),
      checkpoint,
      chunkBytes: 9,
      assertActive: () => {
        /* Test invocation stays active. */
      },
      verifyPlexExclusion: undefined,
    };
    const measure = () =>
      movieContentMeasurements(options)("library", "candidate.mkv");
    const candidate = path.join(roots.library, "candidate.mkv");
    const originals = ["video content bytes", "Video Content Bytes"];
    for (const data of originals) {
      await writeFile(candidate, data);
      await expect(measure()).rejects.toBeInstanceOf(MovieStagingCheckpoint);
      const directory = path.join(roots.control, "measurements");
      const [filename] = await readdir(directory);
      if (filename === undefined)
        throw new Error("Missing measurement journal");
      const raw = JSON.parse(
        await readFile(path.join(directory, filename), "utf8"),
      );
      expect(raw).toMatchObject({ status: "hashing", offsetBytes: "9" });
      await expect(measure()).rejects.toBeInstanceOf(MovieStagingCheckpoint);
      const expected = createHash("sha256").update(data).digest("hex");
      const measured = await measure();
      if (measured === null) throw new Error("Missing measured file");
      expect(measured.proof.sha256).toBe(expected);
      const content = new ContentProof();
      await content.captureVerified(measured.proof, measured.ancestors);
      content.seal();
      expect(await content.digest(candidate)).toBe(expected);
    }
    const capture = await measure();
    if (capture === null) throw new Error("Missing cached measurement");
    await writeFile(candidate, "later different contents");
    await expect(
      new ContentProof().captureVerified(capture.proof, capture.ancestors),
    ).rejects.toBeInstanceOf(FileOperationConflict);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
