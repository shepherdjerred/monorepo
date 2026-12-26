import { describe, expect, test } from "vitest";
import { bootstrapViolations, lockViolations } from "./check-mise-lock-sync.ts";

const validChecksum = `sha256:${"a".repeat(64)}`;
const artifact = { url: "https://example.test/a.tgz", checksum: validChecksum };

function lock(tools: Record<string, unknown[]>): unknown {
  return { lockfile_version: 3, tools };
}

describe("lockViolations", () => {
  test("accepts entries bound to each requested version on all platforms", () => {
    expect(
      lockViolations(
        {
          tools: {
            node: "24.21.0",
            "cargo:cargo-packager": "0.11.8",
            "github:o/pg": { version: "18.6.0", bin_path: "bin" },
          },
        },
        lock({
          node: [
            {
              version: "24.21.0",
              backend: "core:node",
              specifiers: ["24.21.0"],
              "platforms.linux-x64": artifact,
              "platforms.linux-arm64": artifact,
              "platforms.macos-arm64": artifact,
            },
          ],
          "cargo:cargo-packager": [
            { version: "0.11.8", backend: "cargo:cargo-packager" },
          ],
          "github:o/pg": [
            {
              version: "18.6.0",
              backend: "github:o/pg",
              "platforms.linux-x64": artifact,
              "platforms.linux-arm64": artifact,
              "platforms.macos-arm64": artifact,
            },
          ],
        }),
      ),
    ).toEqual([]);
  });

  test("reports a version bump that was not relocked", () => {
    expect(
      lockViolations(
        { tools: { gh: "2.103.0" } },
        lock({ gh: [{ version: "2.102.0", backend: "aqua:cli/cli" }] }),
      ),
    ).toEqual([
      { file: "mise.lock", message: 'gh = "2.103.0" has no lock entry' },
    ]);
  });

  test("reports an artifact missing for a runner platform", () => {
    expect(
      lockViolations(
        { tools: { jq: "1.8.2" } },
        lock({
          jq: [
            {
              version: "1.8.2",
              backend: "aqua:jqlang/jq",
              "platforms.macos-arm64": artifact,
            },
          ],
        }),
      ),
    ).toEqual([
      {
        file: "mise.lock",
        message: "jq@1.8.2 has no artifact for linux-x64, linux-arm64",
      },
    ]);
  });

  test("rejects non-allowlisted backends with no platform artifacts", () => {
    expect(
      lockViolations(
        { tools: { jq: "1.8.2" } },
        lock({
          jq: [{ version: "1.8.2", backend: "aqua:jqlang/jq" }],
        }),
      ),
    ).toEqual([
      {
        file: "mise.lock",
        message: "jq@1.8.2 (aqua:jqlang/jq) has no platform artifacts",
      },
    ]);
  });

  test("rejects platform artifacts with missing or malformed checksums", () => {
    expect(
      lockViolations(
        { tools: { jq: "1.8.2" } },
        lock({
          jq: [
            {
              version: "1.8.2",
              backend: "aqua:jqlang/jq",
              "platforms.linux-x64": { url: "https://example.test/a.tgz" },
              "platforms.linux-arm64": {
                url: "https://example.test/b.tgz",
                checksum: "sha256:short",
              },
              "platforms.macos-arm64": artifact,
            },
          ],
        }),
      ),
    ).toEqual([
      {
        file: "mise.lock",
        message: "jq@1.8.2 (linux-x64) has missing or invalid checksum",
      },
      {
        file: "mise.lock",
        message: "jq@1.8.2 (linux-arm64) has missing or invalid checksum",
      },
    ]);
  });

  test("requires only the platforms an os-restricted tool installs on", () => {
    const macosOnly = {
      version: "2.48.0",
      backend: "aqua:o/gen",
      "platforms.macos-arm64": artifact,
    };
    expect(
      lockViolations(
        { tools: { "aqua:o/gen": { version: "2.48.0", os: ["macos"] } } },
        lock({ "aqua:o/gen": [macosOnly] }),
      ),
    ).toEqual([]);
    expect(
      lockViolations(
        { tools: { "aqua:o/gen": "2.48.0" } },
        lock({ "aqua:o/gen": [macosOnly] }),
      ),
    ).toEqual([
      {
        file: "mise.lock",
        message: "aqua:o/gen@2.48.0 has no artifact for linux-x64, linux-arm64",
      },
    ]);
  });

  test("reports entries for tools no longer configured", () => {
    expect(
      lockViolations(
        { tools: {} },
        lock({ yq: [{ version: "4.54.1", backend: "aqua:mikefarah/yq" }] }),
      ),
    ).toEqual([
      { file: "mise.lock", message: "yq is locked but no longer configured" },
    ]);
  });
});

describe("bootstrapViolations", () => {
  const dockerfile = "FROM x\nARG MISE_VERSION=v2026.10.6\n";
  const sum = "a".repeat(64);
  const toolchain = (version: string, assetVersion = version) =>
    `MISE_BOOTSTRAP_VERSION="${version}"\nMISE_BOOTSTRAP_SHA256="${sum}  mise-${assetVersion}-linux-x64-musl.tar.gz\n${sum}  mise-${assetVersion}-linux-arm64-musl.tar.gz"\n`;

  test("accepts matching pins", () => {
    expect(bootstrapViolations(dockerfile, toolchain("v2026.10.6"))).toEqual(
      [],
    );
  });

  test("reports drift between ci-base and the stale-image bootstrap", () => {
    expect(bootstrapViolations(dockerfile, toolchain("v2026.9.1"))).toEqual([
      {
        file: "ci/scripts/toolchain.sh",
        message:
          'MISE_BOOTSTRAP_VERSION="v2026.9.1" does not match ci/ci-image/Dockerfile\'s ARG MISE_VERSION=v2026.10.6',
      },
    ]);
  });

  test("reports checksums left behind by a version bump", () => {
    expect(
      bootstrapViolations(dockerfile, toolchain("v2026.10.6", "v2026.9.1")),
    ).toEqual([
      {
        file: "ci/scripts/toolchain.sh",
        message:
          "MISE_BOOTSTRAP_SHA256 has no checksum for mise-v2026.10.6-linux-x64-musl.tar.gz",
      },
      {
        file: "ci/scripts/toolchain.sh",
        message:
          "MISE_BOOTSTRAP_SHA256 has no checksum for mise-v2026.10.6-linux-arm64-musl.tar.gz",
      },
    ]);
  });

  test("requires pinned bootstrap checksums", () => {
    expect(
      bootstrapViolations(dockerfile, 'MISE_BOOTSTRAP_VERSION="v2026.10.6"\n'),
    ).toEqual([
      {
        file: "ci/scripts/toolchain.sh",
        message: "no MISE_BOOTSTRAP_SHA256 found",
      },
    ]);
  });
});
