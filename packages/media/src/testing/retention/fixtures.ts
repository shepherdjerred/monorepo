import { afterEach, beforeAll } from "vitest";
import { rm } from "node:fs/promises";
import { movieVideoFixture } from "#testing/movie-video.ts";

/** One actual video per suite; each consumer retains its own disposable resources. */
export function retentionVideoFixtures() {
  let video: Uint8Array | undefined;
  const closers: (() => Promise<void>)[] = [],
    directories: string[] = [];
  beforeAll(async () => {
    video = await movieVideoFixture();
  });
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
    for (const directory of directories.splice(0))
      await rm(directory, { recursive: true, force: true });
  });
  return {
    closers,
    directories,
    bytes() {
      if (video === undefined)
        throw new Error("Retention fixture video is not initialized");
      return video;
    },
  };
}
