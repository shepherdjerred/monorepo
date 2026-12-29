import { z } from "zod";

export const PHYSICAL_PREFIX = "crypt-v2";
export const LOGICAL_BUCKET = "archive";
export const LOGICAL_DIRECTORY = "objects";

// Backblaze limits apply to UTF-8 bytes in the stored name, including
// plaintext prefix and slash separators.
const B2_PATH_BYTES = 1024;
const B2_SEGMENT_BYTES = 250;
const MAX_UPLOAD_BYTES = 10_000 * 16 * 1024 * 1024;
const MULTIPART_LEAF =
  ".rclone_temp_multipart_00000000-0000-0000-0000-000000000000";
const PUT_LEAF = ".rclone_temp_put_00000000-0000-0000-0000-000000000000";
const VERSION_SUFFIX = /-v\d{4}-\d{2}-\d{2}-\d{6}-\d{3}$/u;

type NameEncoding = "base32" | "base64";

// With standard name encryption, rclone PKCS#7-pads each segment to
// AES's 16-byte block size and encodes the result without base padding.
function encryptedBytes(segment: string, encoding: NameEncoding): number {
  const bytes = Buffer.byteLength(segment, "utf8");
  const padded = 16 * (Math.floor(bytes / 16) + 1);
  return encoding === "base32"
    ? Math.ceil((padded * 8) / 5)
    : Math.ceil((padded * 4) / 3);
}

export function inspectKey(
  bucket: string,
  key: string,
  encoding: NameEncoding = "base32",
): {
  invalidShape: boolean;
  versionSuffix: boolean;
  maxStoredPath: number;
  maxStoredSegment: number;
  fits: boolean;
} {
  const parts = key.split("/");
  const invalidShape = parts.some(
    (part) =>
      part === "" ||
      part === "." ||
      part === ".." ||
      part.startsWith(".rclone_temp_"),
  );
  const leaf = parts.pop() ?? "";
  // rclone preserves a recognized B2 version timestamp before the final
  // filename extension. Flag candidates rather than treating them as opaque.
  const lastDot = leaf.lastIndexOf(".");
  const stem = lastDot > 0 ? leaf.slice(0, lastDot) : leaf;
  const versionSuffix = VERSION_SUFFIX.test(stem);
  const directories = [LOGICAL_BUCKET, LOGICAL_DIRECTORY, bucket, ...parts].map(
    (part) => encryptedBytes(part, encoding),
  );
  const leafBytes = Math.max(
    encryptedBytes(leaf, encoding),
    encryptedBytes(MULTIPART_LEAF, encoding),
    encryptedBytes(PUT_LEAF, encoding),
  );
  const maxStoredPath =
    PHYSICAL_PREFIX.length +
    directories.reduce((sum, directory) => sum + directory + 1, 0) +
    leafBytes +
    1;
  const maxStoredSegment = Math.max(leafBytes, ...directories);
  return {
    invalidShape,
    versionSuffix,
    maxStoredPath,
    maxStoredSegment,
    fits:
      !invalidShape &&
      !versionSuffix &&
      maxStoredPath <= B2_PATH_BYTES &&
      maxStoredSegment <= B2_SEGMENT_BYTES,
  };
}

const ArgsSchema = z.array(z.string()).min(1);
const BucketsSchema = z.array(z.string().min(1)).min(1);
const VersioningSchema = z.object({
  Status: z.enum(["Enabled", "Suspended"]).nullable(),
});

async function command(args: [string, ...string[]]): Promise<unknown> {
  const proc = Bun.spawn(args, {
    stdout: "pipe",
    windowsHide: true,
    // A failed listing can contain object names in the provider error.
    stderr: "ignore",
  });
  const result: unknown = await new Response(proc.stdout).json().catch(() => {
    throw new Error(`${args[0]} did not return JSON`);
  });
  if ((await proc.exited) !== 0) {
    throw new Error(`${args[0]} failed`);
  }
  return result;
}

async function backupPolicy(): Promise<Set<string>> {
  const args = ArgsSchema.parse(
    await command([
      "kubectl",
      "-n",
      "seaweedfs",
      "get",
      "deployment",
      "seaweedfs-backup",
      "-o",
      'jsonpath={.spec.template.spec.containers[?(@.name=="filer-backup")].args}',
    ]),
  );
  const filter = args.find((arg) => arg.startsWith("-filerExcludePaths="));
  if (filter === undefined || !args.includes("-filerPath=/buckets")) {
    throw new Error("Could not determine the live filer backup scope");
  }
  const exclusions = filter.slice("-filerExcludePaths=".length).split(",");
  if (exclusions.some((item) => !/^\/buckets\/[a-z0-9.-]+$/u.test(item))) {
    throw new Error("Filer backup has exclusions beyond whole buckets");
  }
  return new Set(exclusions.map((item) => item.slice("/buckets/".length)));
}

const aws = [
  "aws",
  "--profile",
  "seaweedfs",
  "--no-cli-pager",
  "--output",
  "json",
  "s3api",
] as const;

async function createInventory(bucket: string) {
  const versioning = VersioningSchema.parse(
    await command([
      ...aws,
      "get-bucket-versioning",
      "--bucket",
      bucket,
      "--query",
      "{Status: Status}",
    ]),
  );
  return {
    bucket,
    versions: versioning.Status ?? "unversioned",
    objects: 0,
    bytes: 0,
    invalidShape: 0,
    visibleVersionSuffix: 0,
    oversizedObject: 0,
    base32Violations: 0,
    base64Violations: 0,
    maxBase32Path: 0,
    maxBase32Segment: 0,
  };
}

type Inventory = Awaited<ReturnType<typeof createInventory>>;

function addObject(
  result: Inventory,
  key: string,
  size: number | undefined,
): void {
  if (size === undefined || !Number.isSafeInteger(size) || size < 0) {
    throw new Error("Unexpected source object size");
  }
  const base32 = inspectKey(result.bucket, key);
  const base64 = inspectKey(result.bucket, key, "base64");
  result.objects++;
  result.bytes += size;
  if (base32.invalidShape) result.invalidShape++;
  if (base32.versionSuffix) result.visibleVersionSuffix++;
  // The B2 multipart stream includes rclone's header and authentication
  // tag for every 64 KiB plaintext block.
  const storedBytes = 32 + size + 16 * Math.ceil(size / (64 * 1024));
  if (storedBytes > MAX_UPLOAD_BYTES) result.oversizedObject++;
  if (!base32.fits) result.base32Violations++;
  if (!base64.fits) result.base64Violations++;
  result.maxBase32Path = Math.max(result.maxBase32Path, base32.maxStoredPath);
  result.maxBase32Segment = Math.max(
    result.maxBase32Segment,
    base32.maxStoredSegment,
  );
}

async function scanBucket(
  bucket: string,
  options: S3Credentials,
): Promise<Inventory> {
  const result = await createInventory(bucket);
  const client = new Bun.S3Client({ ...options, bucket });
  let continuationToken: string | undefined;
  for (let pages = 1; ; pages++) {
    const page = await client.list({
      encodingType: "url",
      ...(continuationToken === undefined ? {} : { continuationToken }),
    });
    if (page.encodingType !== "url" || page.isTruncated === undefined) {
      throw new Error(`Unrecognized listing response for bucket ${bucket}`);
    }
    for (const item of page.contents ?? []) {
      addObject(result, decodeURIComponent(item.key), item.size);
    }
    if (pages % 250 === 0) {
      console.error(`Scanned ${String(pages)} pages in ${bucket}`);
    }
    if (!page.isTruncated) return result;
    if (
      page.nextContinuationToken === undefined ||
      page.nextContinuationToken === "" ||
      page.nextContinuationToken === continuationToken
    ) {
      throw new Error(
        `Missing or repeated continuation token for bucket ${bucket}`,
      );
    }
    continuationToken = page.nextContinuationToken;
  }
}

type S3Credentials = {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
};

async function main(): Promise<void> {
  const accessKeyId = Bun.env["SEAWEEDFS_S3_ACCESS_KEY_ID"] ?? "";
  const secretAccessKey = Bun.env["SEAWEEDFS_S3_SECRET_ACCESS_KEY"] ?? "";
  if (accessKeyId === "" || secretAccessKey === "") {
    throw new Error("Use the SeaweedFS credential wrapper");
  }
  const exclusions = await backupPolicy();
  const bucketList = BucketsSchema.parse(
    await command([...aws, "list-buckets", "--query", "Buckets[].Name"]),
  );
  const options = {
    endpoint: "https://seaweedfs-s3.tailnet-1a49.ts.net",
    region: "us-east-1",
    accessKeyId,
    secretAccessKey,
  };
  const included = bucketList.filter((bucket) => !exclusions.has(bucket));
  for (const bucket of included) {
    const result = await scanBucket(bucket, options);
    console.log(JSON.stringify(result));
    if (
      result.versions !== "unversioned" ||
      result.oversizedObject > 0 ||
      result.base32Violations > 0
    ) {
      process.exitCode = 1;
    }
  }
}

if (import.meta.main) {
  await main().catch(() => {
    // Avoid leaking keys even if a nested parser or provider includes them.
    console.error(
      "SeaweedFS crypt preflight failed before inventory completed",
    );
    process.exitCode = 2;
  });
}
