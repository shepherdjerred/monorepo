/**
 * Paths on the machine the daemon and the CLI share. Requests carry absolute
 * paths because the two processes share a machine, not a working directory.
 */
import path from "node:path";
import { z } from "zod";

/**
 * Judged by the host's path rules, so Windows drive paths (`C:\…`) qualify
 * there and POSIX paths (`/…`) elsewhere.
 */
export function isAbsoluteLocalPath(
  value: string,
  platformPath: Pick<typeof path, "isAbsolute"> = path,
): boolean {
  return platformPath.isAbsolute(value);
}

export const AbsoluteLocalPathSchema = z
  .string()
  .refine(
    (value) => isAbsoluteLocalPath(value),
    "must be an absolute local path",
  );

/** Normalizes relative paths to POSIX `/` separators for schemas, manifests, and URLs. */
export function toPosixPath(value: string): string {
  return value.replaceAll("\\", "/");
}
