import { z } from "zod";
import { redactSecrets } from "../../../packages/temporal/src/shared/redact.ts";

const Digest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const Image = z.string().regex(/^shepherdjerred\/[a-z0-9][a-z0-9_-]*$/u);
const Report = z
  .object({
    SchemaVersion: z.number().int().positive(),
    ArtifactName: z.string(),
    ArtifactType: z.literal("container_image"),
    Metadata: z.object({
      ImageConfig: z.object({
        architecture: z.literal("amd64"),
        os: z.literal("linux"),
      }),
      OS: z
        .object({ Family: z.string().min(1) })
        .nullable()
        .optional(),
    }),
    Results: z
      .array(
        z
          .object({
            Vulnerabilities: z
              .array(
                z
                  .object({
                    VulnerabilityID: z.string(),
                    PkgName: z.string(),
                    Severity: z.enum(["HIGH", "CRITICAL"]),
                  })
                  .loose(),
              )
              .nullable()
              .optional(),
          })
          .loose(),
      )
      .nullable()
      .optional(),
  })
  .loose();
export type ImageOsScan = {
  image: string;
  digest: string;
  platform: "linux/amd64";
  osDetected: boolean;
  high: number;
  critical: number;
};
type Executor = (args: readonly string[]) => Promise<string>;

async function runTrivy(args: readonly string[]): Promise<string> {
  const process = Bun.spawn(["trivy", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);
  if (status !== 0) {
    const secrets = Object.entries(Bun.env)
      .filter(
        ([key, value]) =>
          value !== undefined &&
          /TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL|AUTH/iu.test(key),
      )
      .map(([, value = ""]) => value);
    throw new Error(
      `Trivy image scan failed (exit ${String(status)}): ${redactSecrets(stderr.trim().slice(-1000), secrets)}`,
    );
  }
  return stdout;
}

/** Scan each exact final image digest using one freshly downloaded vulnerability DB. */
export async function scanProtectedImages(
  digests: Readonly<Record<string, string>>,
  execute: Executor = runTrivy,
): Promise<ImageOsScan[]> {
  const entries = Object.entries(digests).toSorted(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  if (entries.length === 0) return [];
  for (const [image, digest] of entries) {
    Image.parse(image);
    Digest.parse(digest);
  }
  const cache = "/workspace/tmp/trivy-cache";
  await execute([
    "image",
    "--cache-dir",
    cache,
    "--download-db-only",
    "--no-progress",
  ]);
  const scans: ImageOsScan[] = [];
  for (const [image, digest] of entries) {
    const reference = `docker.io/${image}@${digest}`;
    const result = Report.parse(
      JSON.parse(
        await execute([
          "image",
          "--image-src",
          "remote",
          "--cache-dir",
          cache,
          "--skip-db-update",
          "--scanners",
          "vuln",
          "--pkg-types",
          "os",
          "--severity",
          "HIGH,CRITICAL",
          "--platform",
          "linux/amd64",
          "--no-progress",
          "--format",
          "json",
          "--list-all-pkgs=false",
          reference,
        ]),
      ),
    );
    if (result.ArtifactName !== reference)
      throw new Error("Trivy report names a different image");
    const vulnerabilities = (result.Results ?? []).flatMap(
      (entry) => entry.Vulnerabilities ?? [],
    );
    const scan: ImageOsScan = {
      image,
      digest,
      platform: "linux/amd64",
      osDetected:
        result.Metadata.OS !== undefined && result.Metadata.OS !== null,
      high: vulnerabilities.filter(
        (vulnerability) => vulnerability.Severity === "HIGH",
      ).length,
      critical: vulnerabilities.filter(
        (vulnerability) => vulnerability.Severity === "CRITICAL",
      ).length,
    };
    console.log(
      scan.osDetected
        ? `OS scan ${image}@${digest} linux/amd64: ${String(scan.high)} high, ${String(scan.critical)} critical`
        : `OS scan ${image}@${digest} linux/amd64: no OS package database detected`,
    );
    for (const vulnerability of vulnerabilities)
      console.log(
        `  ${vulnerability.Severity} ${vulnerability.VulnerabilityID} ${vulnerability.PkgName}`,
      );
    scans.push(scan);
  }
  return scans;
}
