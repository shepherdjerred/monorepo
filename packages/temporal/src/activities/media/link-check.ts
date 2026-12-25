import type {
  LinkCheckFileActivities,
  LinkCheckNetworkActivities,
} from "@shepherdjerred/media/link-check";
import {
  getMediaFileRuntime,
  getMediaNetworkRuntime,
} from "#activities/media.ts";
import { mediaCall } from "./call.ts";

export const linkCheckNetworkActivities: LinkCheckNetworkActivities = {
  checkMediaNetworkLinks: () =>
    mediaCall(async () => {
      const runtime = await getMediaNetworkRuntime();
      return await runtime.linkCheck.checkMediaNetworkLinks();
    }),
};

export const linkCheckFileActivities: LinkCheckFileActivities = {
  checkMediaLibraryWritable: () =>
    mediaCall(async () => {
      const runtime = await getMediaFileRuntime();
      return await runtime.linkCheck.checkMediaLibraryWritable();
    }),
};
