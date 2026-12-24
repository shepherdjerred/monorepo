import { expect, test } from "vitest";
import {
  builderCreateCommand,
  builtImageDigest,
  ciImageBuildCommand,
  ciImageDefinition,
  ciImageSourceCommit,
  ciImageSelftestCommand,
  ciImageSourceFingerprint,
  ciImageTags,
} from "./build-ci-image-core.ts";

async function missingSource(): Promise<Uint8Array | undefined> {
  return;
}

test("binds image candidates to the verified maintenance checkout", () => {
  const verified = "a".repeat(40);
  const pipelineTip = "b".repeat(40);
  const env = {
    CI_COMMIT_SHA: pipelineTip,
    CI_MAINTENANCE_SOURCE: verified,
    CI_MAINTENANCE_KIND: "ci-images",
    CI_PIPELINE_EVENT: "manual",
  };
  expect(ciImageSourceCommit(env, verified)).toBe(verified);
  expect(() => ciImageSourceCommit(env, pipelineTip)).toThrow(
    "checked-out commit",
  );
  expect(() =>
    ciImageSourceCommit(
      { ...env, CI_MAINTENANCE_KIND: "workspace-golden" },
      verified,
    ),
  ).toThrow("manual ci-images");
  expect(() =>
    ciImageSourceCommit({ ...env, CI_PIPELINE_EVENT: "push" }, verified),
  ).toThrow("manual ci-images");
  expect(() =>
    ciImageSourceCommit({ ...env, CI_MAINTENANCE_SOURCE: "bad" }, verified),
  ).toThrow("full lowercase commit SHA");
  expect(ciImageSourceCommit({ CI_COMMIT_SHA: pipelineTip }, pipelineTip)).toBe(
    pipelineTip,
  );
  expect(() =>
    ciImageSourceCommit({ CI_COMMIT_SHA: pipelineTip }, verified),
  ).toThrow("checked-out commit");
});

test("tags only the content-addressed candidate", () => {
  expect(ciImageTags("docker.io/shepherdjerred/ci-playwright", "abc")).toEqual([
    "--tag",
    "docker.io/shepherdjerred/ci-playwright:candidate-abc",
  ]);
});

test("uses the remote builder for production pushes", () => {
  expect(builderCreateCommand).toContain(
    "tcp://buildkitd-buildkitd-service.buildkitd.svc.cluster.local:1234",
  );
  const command = ciImageBuildCommand(
    ciImageDefinition("ci-playwright"),
    "abc",
    "/tmp/metadata.json",
  );
  expect(command).toContain("ci");
  expect(command).toContain("ci/ci-playwright/Dockerfile");
  expect(command).toContain(
    "type=registry,ref=docker.io/shepherdjerred/ci-playwright:buildcache",
  );
  expect(command).toContain("/tmp/metadata.json");
  expect(command).toContain("--push");
  expect(command).not.toContain("latest");
  expect(command).not.toContain("--target");
  expect(command).not.toContain("--platform");
});

test("defines CI images independently", () => {
  expect(ciImageDefinition("ci-base").sourceFiles).toContain(
    "ci/scripts/swiftlint/pins.json",
  );
  expect(ciImageDefinition("ci-playwright").sourceFiles).toEqual([
    "ci/ci-playwright/Dockerfile",
    "ci/scripts/apt-https.sh",
    "ci/scripts/apt-snapshot.sh",
    ".mise.toml",
    "mise.lock",
  ]);
  expect(() => ciImageDefinition("unknown")).toThrow("Unknown CI image");
});

test("verifier producer fingerprints its public key and rebuilds its secret layer", async () => {
  const definition = ciImageDefinition("ci-image-refresh-verifier");
  expect(definition.repository).toBe("docker.io/shepherdjerred/ci-base");
  expect(definition.target).toBe("image-refresh-verifier");
  expect(definition.digestFile).not.toBe(
    ciImageDefinition("ci-base").digestFile,
  );
  const key = "ci/ci-image/IMAGE_REFRESH_PUBLIC_KEY.pem";
  expect(definition.sourceFiles).toContain(key);
  for (const file of [
    "ci/ci-image/image-refresh-verifier.mjs",
    "ci/ci-image/image-refresh-run.mjs",
    "ci/ci-image/image-refresh-run.sh",
  ])
    expect(definition.sourceFiles).toContain(file);
  const encoder = new TextEncoder();
  const fingerprint = (value: string) =>
    ciImageSourceFingerprint(definition, (file) =>
      Promise.resolve(encoder.encode(file === key ? value : file)),
    );
  const first = await fingerprint("key-a");
  expect(await fingerprint("key-b")).not.toBe(first);
  await expect(
    ciImageSourceFingerprint(definition, (file) =>
      Promise.resolve(file === key ? undefined : encoder.encode(file)),
    ),
  ).rejects.toThrow(`CI image source file is missing: ${key}`);
  const command = ciImageBuildCommand(definition, first, "/tmp/metadata.json");
  expect(command).toContain(`id=image_refresh_public_key,src=${key}`);
  expect(command).toContain(`IMAGE_REFRESH_INPUT_FINGERPRINT=${first}`);
  expect(command).toContain("image-refresh-verifier");
  expect(command).toContain(
    "type=registry,ref=docker.io/shepherdjerred/ci-base:image-refresh-verifier-buildcache",
  );
  const dockerfile = await Bun.file(
    new URL("../../ci-image/Dockerfile", import.meta.url),
  ).text();
  expect(dockerfile).toContain(
    "COPY ci/ci-image/image-refresh-verifier.mjs /opt/image-refresh/verifier.mjs",
  );
  expect(dockerfile).toContain(
    "COPY ci/ci-image/image-refresh-run.sh /opt/image-refresh/run.sh",
  );
  expect(dockerfile).toContain(
    "COPY ci/ci-image/image-refresh-run.mjs /opt/image-refresh/run.mjs",
  );
  expect(dockerfile).toContain("ARG IMAGE_REFRESH_INPUT_FINGERPRINT");
  expect(dockerfile).toContain('test -n "$IMAGE_REFRESH_INPUT_FINGERPRINT"');
});

test.each([
  ["ci-base", "../../ci-image/Dockerfile"],
  ["ci-playwright", "../../ci-playwright/Dockerfile"],
])(
  "fingerprints every explicit source copied or mounted into %s",
  async (name, dockerfile) => {
    const fullSource = await Bun.file(
      new URL(dockerfile, import.meta.url),
    ).text();
    // The separately built verifier stages are not ancestors of the final base.
    const source =
      name === "ci-base"
        ? (fullSource.split("# This target is built separately")[0] ?? "")
        : fullSource;
    const sources = new Set(ciImageDefinition(name).sourceFiles);
    for (const copy of source.matchAll(/^COPY (?!\s*--from=)(.+)$/gmu)) {
      const arguments_ = copy[1]?.trim().split(/\s+/u);
      if (arguments_ === undefined) throw new Error("Invalid Dockerfile COPY");
      for (const input of arguments_.slice(0, -1))
        expect(sources.has(input), `Missing image input: ${input}`).toBe(true);
    }
    for (const mount of source.matchAll(
      /--mount=type=bind,source=([^,\s]+)/gu,
    )) {
      const input = mount[1];
      if (input === undefined) throw new Error("Invalid Dockerfile mount");
      expect(sources.has(input), `Missing image input: ${input}`).toBe(true);
    }
  },
);

test("CI base authenticates tool downloads through a scoped BuildKit secret", async () => {
  const command = ciImageBuildCommand(
    ciImageDefinition("ci-base"),
    "abc",
    "/tmp/metadata.json",
  );
  const downloadSecret = command[command.indexOf("--secret") + 1];
  expect(downloadSecret?.split(",")).toEqual([
    "id=github-download-token",
    "env=GITHUB_DOWNLOAD_TOKEN",
  ]);
  expect(command).not.toContain("--build-arg");
  expect(
    ciImageBuildCommand(
      ciImageDefinition("ci-playwright"),
      "abc",
      "/tmp/metadata.json",
    ),
  ).toContain("--secret");
  const dockerfile = await Bun.file(
    new URL("../../ci-image/Dockerfile", import.meta.url),
  ).text();
  const downloadMount =
    /--mount=type=secret,id=github-download-token,env=([A-Z_]+),required=true/.exec(
      dockerfile,
    );
  expect(downloadMount).not.toBeNull();
  const tokenEnvironment = downloadMount?.[1];
  if (tokenEnvironment === undefined) {
    throw new Error("Tool downloads require a build-scoped secret environment");
  }
  expect(dockerfile).not.toMatch(
    new RegExp(String.raw`^(?:ENV|ARG)\s+${tokenEnvironment}\b`, "m"),
  );
});

test("requires a canonical Buildx image digest", () => {
  const digest = `sha256:${"a".repeat(64)}`;
  expect(builtImageDigest({ "containerimage.digest": digest })).toBe(digest);
  expect(() => builtImageDigest({ "containerimage.digest": "latest" })).toThrow(
    "canonical image digest",
  );
  expect(() => builtImageDigest({})).toThrow("canonical image digest");
});

test("fingerprints only the selected CI image source files", async () => {
  expect(
    await ciImageSourceFingerprint(ciImageDefinition("ci-playwright")),
  ).toMatch(/^[\da-f]{64}$/);
  const requested: string[] = [];
  expect(
    await ciImageSourceFingerprint(
      ciImageDefinition("ci-base"),
      async (path) => {
        requested.push(path);
        return new TextEncoder().encode(`contents:${path}`);
      },
    ),
  ).toMatch(/^[\da-f]{64}$/);
  expect(requested).toEqual(ciImageDefinition("ci-base").sourceFiles);
  await expect(
    ciImageSourceFingerprint(
      {
        ...ciImageDefinition("ci-playwright"),
        sourceFiles: ["ci/ci-playwright/missing"],
      },
      missingSource,
    ),
  ).rejects.toThrow("source file is missing");
});

test("publishes each windows-cross-compiler image from its stage for amd64", () => {
  const base = ciImageDefinition("windows-cross-compiler");
  const winui = ciImageDefinition("windows-cross-compiler-winui");
  expect(base.target).toBe("base");
  expect(winui.target).toBe("winui");
  for (const definition of [base, winui]) {
    expect(definition.platform).toBe("linux/amd64");
    expect(definition.dockerfile).toBe(
      "packages/windows-cross-compiler/Dockerfile",
    );
    expect(definition.digestFile).toBe(
      `packages/windows-cross-compiler/images/${definition.name}/DIGEST`,
    );
    expect(definition.sourceFiles).toContain(
      "packages/windows-cross-compiler/msbuild/WindowsCross.targets",
    );
    expect(definition.sourceFiles).toContain(
      "packages/windows-cross-compiler/wine-patches/0001-shcore-forward-PathIsNetworkPathW.patch",
    );
  }
  expect(ciImageBuildCommand(winui, "abc", "/tmp/metadata.json")).toEqual(
    expect.arrayContaining(["--target", "winui", "--platform", "linux/amd64"]),
  );
  expect(ciImageBuildCommand(base, "abc", "/tmp/metadata.json")).toEqual(
    expect.arrayContaining(["--target", "base", "--platform", "linux/amd64"]),
  );
});

test("self-tests read both image caches without pushing", () => {
  const definitions = [
    ciImageDefinition("windows-cross-compiler"),
    ciImageDefinition("windows-cross-compiler-winui"),
  ];
  const command = ciImageSelftestCommand(
    definitions,
    "selftest-report",
    "windows-cross-compiler-selftest",
  );
  expect(command).toEqual(
    expect.arrayContaining([
      "--target",
      "selftest-report",
      "type=local,dest=windows-cross-compiler-selftest",
      "type=registry,ref=docker.io/shepherdjerred/windows-cross-compiler:buildcache",
      "type=registry,ref=docker.io/shepherdjerred/windows-cross-compiler-winui:buildcache",
    ]),
  );
  expect(command).not.toContain("--push");
  expect(command.some((argument) => argument.startsWith("--cache-to"))).toBe(
    false,
  );
});

test("self-tests reject images from different Dockerfiles", () => {
  expect(() =>
    ciImageSelftestCommand(
      [
        ciImageDefinition("windows-cross-compiler"),
        ciImageDefinition("ci-base"),
      ],
      "selftest-report",
      "out",
    ),
  ).toThrow("does not share");
  expect(() => ciImageSelftestCommand([], "selftest-report", "out")).toThrow(
    "at least one image definition",
  );
});
