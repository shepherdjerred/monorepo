import path from "node:path";
import { isAudioPath } from "@shepherdjerred/streambot/sources/library.ts";
import type { Source } from "@shepherdjerred/streambot/sources/source.ts";
import { MusicError } from "./errors.ts";

export type FileSource = Extract<Source, { kind: "file" }>;

/** A source for a local library file; audio-only files carry music intent. */
export function librarySource(file: {
  path: string;
  title: string;
}): FileSource {
  return {
    kind: "file",
    path: file.path,
    title: file.title,
    ...(isAudioPath(file.path) ? { mode: "music" as const } : {}),
  };
}

/** Plays refuse a local item whose file has left the library, naming it rather than skipping it. */
export async function assertPlaylistFilesExist(
  sources: readonly Source[],
  exists: (filePath: string) => Promise<boolean> = (filePath) =>
    Bun.file(filePath).exists(),
): Promise<void> {
  for (const source of sources) {
    if (source.kind === "file" && !(await exists(source.path)))
      throw new MusicError(
        409,
        "file_missing",
        "“" +
          source.title +
          "” (" +
          path.basename(source.path) +
          ") is no longer in the library. Remove it from the playlist or restore the file.",
      );
  }
}
