import type { FilePlanEntry } from "#automation/files/types.ts";
import type { ImportFile } from "#filesystem/operations-types.ts";

export function importDescriptor(entry: FilePlanEntry): ImportFile {
  return {
    operationId: entry.operationId,
    downloadPath: entry.downloadPath,
    libraryPath: entry.libraryPath,
    sha256: entry.checksum,
    ...(entry.previousChecksum === null
      ? {}
      : { previousSha256: entry.previousChecksum }),
  };
}
