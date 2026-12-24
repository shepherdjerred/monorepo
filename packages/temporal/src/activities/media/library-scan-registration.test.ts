import { expect, test } from "vitest";
import { QUEUE_WORKER_DEFINITIONS } from "#worker-config";

test("library files are collected only by media-files, the one worker that mounts /data", () => {
  const owners = QUEUE_WORKER_DEFINITIONS.filter(
    (item) =>
      item.kind === "activity" &&
      "collectMediaLibraryDiskFiles" in item.activities,
  ).map((item) => item.role);
  expect(owners).toEqual(["media-files"]);
});
