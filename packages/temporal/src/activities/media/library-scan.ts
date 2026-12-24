import type { LibraryScanFileActivities } from "@shepherdjerred/media/library-scan";
import { getMediaFileRuntime } from "#activities/media.ts";
import { mediaCall } from "./call.ts";

export const libraryScanFileActivities: LibraryScanFileActivities = {
  collectMediaLibraryDiskFiles: () =>
    mediaCall(async () => {
      const runtime = await getMediaFileRuntime();
      return await runtime.libraryScan.collectMediaLibraryDiskFiles();
    }),
};
