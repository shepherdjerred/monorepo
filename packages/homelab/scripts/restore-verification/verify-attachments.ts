import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const AttachmentPath = z
  .string()
  .regex(/^[\w./-]+$/u)
  .refine((value) =>
    value
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== ".."),
  );
const AttachmentSize = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);
const Attachment = z
  .object({
    path: AttachmentPath,
    sizeBytes: AttachmentSize,
  })
  .strict();
const TrackerAttachment = Attachment.extend({
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
});

type Workload = "tracker" | "storm-forum";
type Reference = z.infer<typeof Attachment> & { sha256?: string };
type Check = "verified" | "missing" | "sizeMismatch" | "checksumMismatch";

class VerificationInputError extends Error {}

function parseReferences(workload: Workload, manifest: string): Reference[] {
  const schema = workload === "tracker" ? TrackerAttachment : Attachment;
  const records = manifest.trim().split(/\r?\n/u);
  return records.map((record, index) => {
    try {
      return schema.parse(JSON.parse(record));
    } catch {
      throw new VerificationInputError(
        `Invalid attachment record at line ${String(index + 1)}`,
      );
    }
  });
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function checkReference(
  root: string,
  reference: Reference,
): Promise<Check> {
  const filename = path.resolve(root, reference.path);
  try {
    const real = await realpath(filename);
    const child = path.relative(root, real);
    const stat = await lstat(filename);
    if (
      child === ".." ||
      path.isAbsolute(child) ||
      child.startsWith(`..${path.sep}`) ||
      !stat.isFile()
    ) {
      throw new VerificationInputError(
        "Attachment is outside the restore directory or not a regular file",
      );
    }
    if (stat.size !== reference.sizeBytes) return "sizeMismatch";
    if (reference.sha256 === undefined) return "verified";
    const hash = new Bun.CryptoHasher("sha256");
    for await (const chunk of Bun.file(real).stream()) hash.update(chunk);
    return hash.digest("hex") === reference.sha256
      ? "verified"
      : "checksumMismatch";
  } catch (error) {
    if (isMissing(error)) return "missing";
    throw error;
  }
}

export async function verifyAttachments(
  workload: Workload,
  filesRoot: string,
  manifest: string,
): Promise<{ checked: number } & Record<Check, number>> {
  const records = parseReferences(workload, manifest);
  const root = await realpath(filesRoot);
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory())
    throw new VerificationInputError("Restore path must be a directory");
  const counts = {
    checked: records.length,
    verified: 0,
    missing: 0,
    sizeMismatch: 0,
    checksumMismatch: 0,
  };
  for (const reference of records) {
    counts[await checkReference(root, reference)]++;
  }
  return counts;
}

async function main(): Promise<number> {
  const [workload, filesRoot, manifest, ...rest] = Bun.argv.slice(2);
  if (
    filesRoot === undefined ||
    manifest === undefined ||
    rest.length > 0 ||
    (workload !== "tracker" && workload !== "storm-forum")
  ) {
    console.error(
      "Usage: bun verify-attachments.ts <tracker|storm-forum> <restore-directory> <manifest.ndjson|->",
    );
    return 2;
  }

  try {
    const input = await (
      manifest === "-" ? Bun.stdin : Bun.file(manifest)
    ).text();
    const counts = await verifyAttachments(workload, filesRoot, input);
    console.log(JSON.stringify({ workload, ...counts }));
    return counts.checked === counts.verified ? 0 : 1;
  } catch (error) {
    const message =
      error instanceof VerificationInputError
        ? error.message
        : "Could not read the manifest or restored files";
    console.error(message);
    return 2;
  }
}

if (import.meta.main) process.exitCode = await main();
