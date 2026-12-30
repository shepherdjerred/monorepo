import { describe, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import {
  ARTIFACTS_SMOKE_ENV,
  BootstrapSchema as ArtifactsBootstrapSchema,
} from "../../../packages/artifacts/src/infrastructure/bootstrap.ts";
import { imageSmokeCommand } from "./smoke-app-in-image.ts";
import { renderBakeConfig } from "./bake/config.ts";
import { parseDockerfileStages } from "./guards/dockerfile-stage-entrypoints.ts";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

async function read(path: string): Promise<string> {
  return Bun.file(`${repoRoot}/${path}`).text();
}

describe("application image inputs", () => {
  test("exports final-image registry cache while keeping cache imports", () => {
    const cache =
      "type=registry,ref=docker.io/shepherdjerred/streambot:buildcache";
    const local = renderBakeConfig().target["streambot"];
    const disabled = renderBakeConfig({ PUSH_CACHE: "false" }).target[
      "streambot"
    ];
    const exporting = renderBakeConfig({ PUSH_CACHE: "true" }).target[
      "streambot"
    ];
    expect(local?.["cache-from"]).toEqual([cache]);
    expect(disabled?.["cache-from"]).toEqual([cache]);
    expect(exporting?.["cache-from"]).toEqual([cache]);
    expect(local?.["cache-to"]).toEqual([]);
    expect(disabled?.["cache-to"]).toEqual([]);
    expect(exporting?.["cache-to"]).toEqual([
      `${cache},mode=min,image-manifest=true`,
    ]);
  });
  test("publishes immutable candidate tags without mutable latest aliases", () => {
    expect(renderBakeConfig().target["streambot"]?.tags).toEqual([
      "streambot:dev",
    ]);
    const bake = renderBakeConfig({ PUSH_IMAGES: "true", GIT_SHA: "commit" });
    expect(bake.target["streambot"]?.tags).toEqual([
      "docker.io/shepherdjerred/streambot:candidate-commit",
    ]);
    expect(
      renderBakeConfig({
        PUSH_IMAGES: "true",
        GIT_SHA: "commit",
        CANDIDATE_ID: "commit-42",
      }).target["streambot"]?.tags,
    ).toEqual(["docker.io/shepherdjerred/streambot:candidate-commit-42"]);
  });

  test("pins and verifies yt-dlp release assets for both architectures", async () => {
    // Streambot is currently the only image that downloads a yt-dlp binary.
    // The loop stays so a second consumer is checked for pin drift the moment
    // one is added.
    const versions: string[] = [];
    for (const path of ["packages/streambot/Dockerfile"]) {
      const dockerfile = await read(path);
      const version = /^ARG YT_DLP_VERSION=(\S+)$/m.exec(dockerfile);
      expect(version).not.toBeNull();
      if (version === null) {
        throw new Error(`${path} is missing its yt-dlp version pin`);
      }
      versions.push(version[1] ?? "");
      expect(dockerfile).toContain(
        "# renovate: datasource=github-releases depName=yt-dlp/yt-dlp",
      );
      expect(dockerfile).toMatch(/^ARG YT_DLP_SHA256_AMD64=[a-f0-9]{64}$/m);
      expect(dockerfile).toMatch(/^ARG YT_DLP_SHA256_ARM64=[a-f0-9]{64}$/m);
      expect(dockerfile).toContain("sha256sum -c -");
      expect(dockerfile).not.toContain("SHA2-256SUMS");
      expect(dockerfile).not.toContain("releases/latest/download");
    }
    expect(new Set(versions).size).toBe(1);
    expect(versions[0]).not.toBe("");
  });

  test("pins uv instead of resolving the newest package during a build", async () => {
    const dockerfile = await read("packages/discord-plays-pokemon/Dockerfile");
    expect(dockerfile).toMatch(
      /^COPY --from=ghcr\.io\/astral-sh\/uv:\d+\.\d+\.\d+@sha256:[a-f0-9]{64} \/uv \/uvx \/usr\/local\/bin\/$/m,
    );
    expect(dockerfile).not.toContain("pip3 install");
  });

  test("loads from its one copied file and rejects a stale Scout contract", async () => {
    const directory = await mkdtemp(nodePath.join(tmpdir(), "in-image-smoke-"));
    try {
      // Dedicated Dockerfiles copy the entrypoint alone into the smoke stage.
      const entry = nodePath.join(directory, "smoke-app-in-image.ts");
      await Bun.write(
        entry,
        await read("ci/scripts/images/smoke-app-in-image.ts"),
      );
      const child = Bun.spawn(["bun", entry], {
        cwd: directory,
        env: {
          ...Bun.env,
          CI_IMAGE_SMOKE_TARGET: "scout-for-lol",
          CONTRACT_HASH: "candidate-contract",
          EXPECTED_CONTRACT_HASH: "current-contract",
        },
        stdout: "ignore",
        stderr: "pipe",
        windowsHide: true,
      });
      const [stderr, exitCode] = await Promise.all([
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(exitCode).not.toBe(0);
      expect(stderr).toContain(
        "Scout contract hash mismatch: expected current-contract, found candidate-contract",
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("only copies ci/ files that exist into image build contexts", async () => {
    const missing: string[] = [];
    const dockerfiles = new Bun.Glob("**/*Dockerfile").scan({
      cwd: repoRoot,
      onlyFiles: true,
    });
    for await (const path of dockerfiles) {
      if (path.includes("node_modules/") || path.startsWith(".claude/")) {
        continue;
      }
      const text = await read(path);
      for (const match of text.matchAll(/^COPY\s+(?:--\S+\s+)*(ci\/\S+)\s/gm)) {
        const source = match[1] ?? "";
        if (!(await Bun.file(`${repoRoot}/${source}`).exists())) {
          missing.push(`${path}: ${source}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});

describe("application image runtime and smoke contracts", () => {
  test("ships the local in-image smoke harness with fallback Bun binary for pure-Rust images", async () => {
    const dockerfile = await read("ci/application-image-smoke.Dockerfile");
    expect(dockerfile).toContain(
      "FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS bun-harness",
    );
    expect(dockerfile).toContain(
      'exec "$(command -v bun || echo /tmp/smoke-bun)" /app/ci/scripts/images/smoke-app-in-image.ts',
    );
    // The harness is bind-mounted into the smoke RUN, never committed as a
    // layer on top of each exact candidate.
    expect(dockerfile).toContain(
      "--mount=type=bind,from=bun-harness,source=/usr/local/bin/bun,target=/tmp/smoke-bun",
    );
    expect(dockerfile).toContain(
      "--mount=type=bind,source=ci/scripts/images/smoke-app-in-image.ts,target=/app/ci/scripts/images/smoke-app-in-image.ts",
    );
    expect(dockerfile).not.toMatch(/^(?:COPY|ADD)\s/m);
  });

  test("boots Artifacts with the shared smoke command's isolated environment", () => {
    expect(imageSmokeCommand("artifacts")).toEqual({
      command: "/usr/local/bin/artifacts --smoke",
      env: {},
    });
    const config = ArtifactsBootstrapSchema.parse(ARTIFACTS_SMOKE_ENV);
    expect(config).toMatchObject({
      HOST: "127.0.0.1",
      ENVIRONMENT: "test",
      FEATURE_FLAGS_MODE: "disabled",
    });
    expect(new URL(config.DATABASE_URL).hostname).toBe(config.HOST);
    expect(new URL(config.S3_ENDPOINT).hostname).toBe(config.HOST);
    const hosts = new Set([
      config.HOST,
      new URL(config.ARTIFACTS_APP_ORIGIN).hostname,
      new URL(config.ARTIFACTS_CONTENT_ORIGIN).hostname,
    ]);
    expect(hosts.size).toBe(3);
  });

  test("pins and verifies mozilla/sccache for both architectures in Rust Dockerfiles", async () => {
    const versions: string[] = [];
    for (const path of [
      "packages/charts/Dockerfile",
      "packages/ci-cache/Dockerfile",
      "packages/glitter-boys-launcher/Dockerfile",
    ]) {
      const dockerfile = await read(path);
      const version = /^ARG SCCACHE_VERSION=(\S+)$/m.exec(dockerfile);
      expect(version).not.toBeNull();
      versions.push(version?.[1] ?? "");
      expect(dockerfile).toContain(
        "# renovate: datasource=github-releases depName=mozilla/sccache",
      );
      expect(dockerfile).toContain("SCCACHE_SHA256_AMD64=");
      expect(dockerfile).toContain("SCCACHE_SHA256_ARM64=");
      expect(dockerfile).toContain("sha256sum -c -");
      expect(dockerfile).toContain("RUSTC_WRAPPER=/usr/local/bin/sccache");
    }
    expect(new Set(versions)).toEqual(new Set(["0.23.0"]));
  });
});

describe("application image runtime inputs", () => {
  test("ships Storm Forum's scrub cases in the published image", async () => {
    // runtime-smoke.ts runs the PHP scrubber against the published digest.
    // A COPY in the sibling smoke stage alone leaves its fixture behind.
    const stages = parseDockerfileStages(
      await read("packages/storm-forum/Dockerfile"),
    );
    expect(stages.find((stage) => stage.name === "image")?.base).toBe(
      "runtime",
    );
    const runtime = stages.find((stage) => stage.name === "runtime");
    const fixture = "packages/bugsink-config/contracts/scrub-cases.json";
    const contracts = nodePath.posix.dirname(fixture);
    const copies = runtime?.lines.filter(
      (line) =>
        /^COPY\s/iu.test(line) && !/\s--(?:from|exclude)[=\s]/u.test(line),
    );
    expect(
      copies?.some((line) => {
        const [source, destination] = line.split(/\s+/u).slice(-2);
        if (source === fixture)
          return (
            destination === `/app/${fixture}` ||
            destination === `/app/${contracts}/`
          );
        return [contracts, nodePath.posix.dirname(contracts)].some(
          (dir) =>
            source?.replace(/\/$/u, "") === dir &&
            destination?.replace(/\/$/u, "") === `/app/${dir}`,
        );
      }),
      `Expected a runtime COPY providing /app/${fixture}`,
    ).toBe(true);
  });

  test("keeps Storm Forum PHP-FPM in the foreground with stderr logging", async () => {
    const dockerfile = await read("packages/storm-forum/Dockerfile");
    const fpmConfig = await read("packages/storm-forum/runtime/fpm.conf");
    const smoke = await read("ci/scripts/images/smoke-app-in-image.ts");
    expect(dockerfile).toContain('"--nodaemonize", "--force-stderr"');
    expect(fpmConfig).not.toContain("/proc/self/fd/2");
    expect(fpmConfig).toContain("error_log = /tmp/php-fpm.log");
    expect(smoke).toContain(
      "php-fpm --test --nodaemonize --force-stderr --fpm-config",
    );
  });

  test("provisions throwaway PostgreSQL in exact-digest smoke for every application image whose Dockerfile smoke stage installs PostgreSQL", async () => {
    const dockerfile = await read("ci/application-image-smoke.Dockerfile");
    const match = /case "\$\{SMOKE_TARGET\}" in \\\n\s+([a-z0-9|-]+)\)/u.exec(
      dockerfile,
    );
    expect(match).not.toBeNull();
    const smokeCaseTargets = (match?.[1] ?? "").split("|").sort();
    expect(dockerfile).toContain("postgresql postgresql-client");

    const bake = renderBakeConfig();
    const appTargets = bake.group["app"]?.targets ?? [];
    expect(appTargets.length).toBeGreaterThan(0);

    const targetsWithSmokePostgres: string[] = [];
    for (const target of appTargets) {
      const targetConfig = bake.target[target];
      const dockerfilePath = targetConfig?.dockerfile;
      if (dockerfilePath === undefined) continue;
      const content = await read(dockerfilePath);
      const smokeStage = content
        .split(/^FROM\s+/mu)
        .find((stage) => /^\S+\s+AS\s+smoke\b/iu.test(stage));
      if (
        smokeStage !== undefined &&
        /apt-get install[^\n]+\bpostgresql\b|ARG POSTGRESQL_BINARIES_VERSION=/u.test(
          smokeStage,
        )
      ) {
        targetsWithSmokePostgres.push(target);
      }
    }

    expect(smokeCaseTargets).toEqual(targetsWithSmokePostgres.sort());
  });

  test("ships the shared report foundations in the Scout runtime image", async () => {
    const dockerfile = await read(
      "packages/scout-for-lol/packages/backend/Dockerfile",
    );
    const runtime = dockerfile
      .split("FROM base AS runtime")[1]
      ?.split("FROM runtime AS smoke")[0];
    if (runtime === undefined) {
      throw new Error("Scout Dockerfile is missing its runtime image stage");
    }
    expect(runtime).toContain("packages/scout-for-lol/packages/design-system");
    expect(runtime).toContain("packages/scout-for-lol/packages/report");
  });

  test("derives storm-stats smoke ingest schemaVersion from contracts/ingest-v1.json", async () => {
    const smoke = await read("packages/storm-stats/src/smoke.ts");
    expect(smoke).toContain(
      'import ingestContract from "#contracts/ingest-v1.json";',
    );
    expect(smoke).toContain("schemaVersion: ingestContract.schemaVersion");
    const contractText = await read(
      "packages/storm-stats/contracts/ingest-v1.json",
    );
    const contract: unknown = JSON.parse(contractText);
    expect(contract).toMatchObject({ schemaVersion: expect.any(Number) });
  });

  test("keeps temporal-worker runtime off HOME=/tmp and bundles both workflow entrypoints in smoke", async () => {
    const stages = parseDockerfileStages(
      await read("packages/temporal/Dockerfile"),
    );
    const runtime = stages.find((stage) => stage.name === "runtime");
    expect(runtime).toBeDefined();
    expect(runtime?.lines.join("\n")).not.toMatch(/\bHOME=\/tmp\b/u);
    const smoke = imageSmokeCommand("temporal-worker").command;
    expect(smoke).toContain("HOME=/home/bun");
    expect(smoke).toContain("bundleWorkflowCode");
    expect(smoke).toContain("/app/packages/temporal/src/workflows/index.ts");
    expect(smoke).toContain("/app/packages/temporal/src/workflows/delivery.ts");
  });
});
