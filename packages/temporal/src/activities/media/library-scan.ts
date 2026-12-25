import type {
  LibraryScanFileActivities,
  LibraryScanNetworkActivities,
} from "@shepherdjerred/media/library-scan";
import {
  getMediaFileRuntime,
  getMediaNetworkRuntime,
} from "#activities/media.ts";
import { mediaCall } from "./call.ts";

export const libraryScanFileActivities: LibraryScanFileActivities = {
  collectMediaLibraryDiskFiles: () =>
    mediaCall(async () => {
      const runtime = await getMediaFileRuntime();
      return await runtime.libraryScan.collectMediaLibraryDiskFiles();
    }),
};

export const libraryScanNetworkActivities: LibraryScanNetworkActivities = {
  reconcileMediaLibraryListing: (listing) =>
    mediaCall(async () => {
      const runtime = await getMediaNetworkRuntime();
      return await runtime.libraryScan.reconcileMediaLibraryListing(listing);
    }),
};
