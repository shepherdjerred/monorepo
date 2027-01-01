import { fileURLToPath } from "node:url";

const DIRECT_S3_CLIENT_PATTERN = /\bnew\s+S3Client\s*\(/u;

export const CANONICAL_S3_CLIENT_PACKAGE =
  "@shepherdjerred/ops-clients/s3/client.ts";

export type S3ClientOwnershipViolation = {
  readonly file: string;
  readonly rule: "direct-s3-client-construction";
};

function isTestSupportPath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/");
  return (
    normalized.endsWith(".test.ts") ||
    normalized.includes("test-support.ts") ||
    normalized.startsWith("testing/") ||
    normalized.includes("/testing/")
  );
}

export async function findS3ClientOwnershipViolations(
  roots: readonly string[],
  allowedRelativePaths: readonly string[] = [],
): Promise<S3ClientOwnershipViolation[]> {
  const allowed = new Set(
    allowedRelativePaths.map((entry) => entry.replaceAll("\\", "/")),
  );
  const violations: S3ClientOwnershipViolation[] = [];
  for (const root of roots) {
    const glob = new Bun.Glob("**/*.ts");
    for await (const relativePath of glob.scan({
      cwd: root,
      onlyFiles: true,
    })) {
      const normalized = relativePath.replaceAll("\\", "/");
      if (allowed.has(normalized) || isTestSupportPath(normalized)) {
        continue;
      }
      const file = `${root}/${relativePath}`;
      const source = await Bun.file(file).text();
      if (DIRECT_S3_CLIENT_PATTERN.test(source)) {
        violations.push({ file, rule: "direct-s3-client-construction" });
      }
    }
  }
  return violations;
}

async function main(): Promise<void> {
  const roots = [fileURLToPath(new URL("../src", import.meta.url))];
  const violations = await findS3ClientOwnershipViolations(roots);
  if (violations.length === 0) return;
  const details = violations
    .map((violation) => `${violation.rule}: ${violation.file}`)
    .join("\n");
  throw new Error(
    `Direct \`new S3Client(...)\` construction is forbidden in packages/temporal/src. Use \`createS3Client\`, \`createSeaweedS3ClientFromEnv\`, or \`createOptionalSeaweedS3Client\` from \`${CANONICAL_S3_CLIENT_PACKAGE}\` instead:\n${details}`,
  );
}

if (import.meta.main) {
  await main();
}
