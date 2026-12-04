import { expect, test } from "vitest";
import { scanProtectedImages } from "./image-refresh-scan.ts";

const digest = `sha256:${"a".repeat(64)}`;
test("refreshes its vulnerability DB once then scans exact digest with an explicit platform", async () => {
  const commands: string[][] = [];
  const result = await scanProtectedImages(
    { "shepherdjerred/test": digest },
    async (args) => {
      commands.push([...args]);
      if (args.includes("--download-db-only")) return "";
      return JSON.stringify({
        SchemaVersion: 2,
        ArtifactName: `docker.io/shepherdjerred/test@${digest}`,
        ArtifactType: "container_image",
        Metadata: {
          ImageConfig: { architecture: "amd64", os: "linux" },
          OS: { Family: "debian" },
        },
        Results: [
          {
            Vulnerabilities: [
              { VulnerabilityID: "CVE-1", PkgName: "curl", Severity: "HIGH" },
              {
                VulnerabilityID: "CVE-2",
                PkgName: "git",
                Severity: "CRITICAL",
              },
            ],
          },
        ],
      });
    },
  );
  expect(commands).toHaveLength(2);
  expect(commands[1]).toContain(`docker.io/shepherdjerred/test@${digest}`);
  expect(commands[1]).toContain("linux/amd64");
  expect(result).toEqual([
    {
      image: "shepherdjerred/test",
      digest,
      platform: "linux/amd64",
      osDetected: true,
      high: 1,
      critical: 1,
    },
  ]);
});
test("does not report an undetected OS as clean and rejects wrong architecture", async () => {
  const response = (architecture: string) =>
    JSON.stringify({
      SchemaVersion: 2,
      ArtifactName: `docker.io/shepherdjerred/test@${digest}`,
      ArtifactType: "container_image",
      Metadata: { ImageConfig: { architecture, os: "linux" } },
    });
  const unknown = await scanProtectedImages(
    { "shepherdjerred/test": digest },
    (args) =>
      Promise.resolve(
        args.includes("--download-db-only") ? "" : response("amd64"),
      ),
  );
  expect(unknown[0]?.osDetected).toBe(false);
  await expect(
    scanProtectedImages({ "shepherdjerred/test": digest }, (args) =>
      Promise.resolve(
        args.includes("--download-db-only") ? "" : response("arm64"),
      ),
    ),
  ).rejects.toThrow();
});
test("a missing vulnerability database or invalid image cannot become a clean scan", async () => {
  await expect(
    scanProtectedImages({ "shepherdjerred/test": digest }, () =>
      Promise.reject(new Error("DB unavailable")),
    ),
  ).rejects.toThrow("DB unavailable");
  await expect(
    scanProtectedImages({ "bad/test": digest }, () => Promise.resolve("")),
  ).rejects.toThrow();
});
