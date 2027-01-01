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

test.each([
  ["ci-base", "../../ci-image/Dockerfile"],
  ["ci-playwright", "../../ci-playwright/Dockerfile"],
])(
  "fingerprints every explicit source copied or mounted into %s",
  async (name, dockerfile) => {
    const source = await Bun.file(new URL(dockerfile, import.meta.url)).text();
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

/** Repository files a COPY or ADD reads; none when it copies from a stage. */
function copiedFiles(words: readonly string[]): readonly string[] {
  return words.some((word) => word.startsWith("--from="))
    ? []
    : words.filter((word) => !word.startsWith("--")).slice(0, -1);
}

/** The repository file a `--mount=type=bind` option reads, if it is one. */
function boundFiles(word: string): readonly string[] {
  if (!word.startsWith("--mount=")) return [];
  const mount = new Map(
    word
      .slice("--mount=".length)
      .split(",")
      .map((option) => {
        const [key = "", value = ""] = option.split("=");
        return [key, value] as const;
      }),
  );
  if (mount.get("type") !== "bind" || mount.has("from")) return [];
  const source = mount.get("source") ?? mount.get("src");
  if (source === undefined) throw new Error(`Whole-context mount: ${word}`);
  return [source];
}

/** Repository files the stages up to and including `finalStage` read. */
function stageInputs(dockerfile: string, finalStage: string): string[] {
  const instructions = dockerfile
    .replaceAll(/^\s*#.*\n/gmu, "")
    .replaceAll("\\\n", " ")
    .split("\n");
  const last = instructions.findIndex(
    (line) => line.startsWith("FROM ") && line.endsWith(` AS ${finalStage}`),
  );
  if (last === -1) throw new Error(`No ${finalStage} stage`);
  const next = instructions.findIndex(
    (line, index) => index > last && line.startsWith("FROM "),
  );
  const inputs = instructions
    .slice(0, next === -1 ? undefined : next)
    .flatMap((line) => {
      const [instruction = "", ...words] = line.trim().split(/\s+/u);
      return ["COPY", "ADD"].includes(instruction)
        ? copiedFiles(words)
        : words.flatMap((word) => boundFiles(word));
    });
  return [...new Set(inputs)].sort();
}

test("the SwiftLint bootstrap sends every file its Dockerfile stages read", async () => {
  const root = new URL("../../../", import.meta.url);
  const definition = ciImageDefinition("ci-base");
  const read = async (file: string) => Bun.file(new URL(file, root)).text();
  const inputs = stageInputs(
    await read(definition.dockerfile),
    "swiftlint-export",
  );
  const list = /^for swiftlint_input in \\\n([\s\S]*?); do$/mu.exec(
    await read("ci/scripts/swiftlint/bootstrap.sh"),
  )?.[1];
  const sent = (list ?? "").split(/[\s\\]+/u).filter((file) => file !== "");
  expect(inputs).toContain("ci/scripts/apt-snapshot.sh");
  expect(sent.toSorted()).toEqual([definition.dockerfile, ...inputs].sort());
  // The same files decide when a new image is built.
  expect(definition.sourceFiles).toEqual(expect.arrayContaining(sent));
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

test.each([
  ["ci-base", "../../ci-image/Dockerfile"],
  ["ci-playwright", "../../ci-playwright/Dockerfile"],
])(
  "%s Dockerfile defines a deterministic smoke stage before final",
  async (_name, dockerfile) => {
    const source = await Bun.file(new URL(dockerfile, import.meta.url)).text();
    const smokeMatch = /^FROM base AS smoke$/mu.exec(source);
    const finalMatch = /^FROM base AS final$/mu.exec(source);
    expect(smokeMatch).not.toBeNull();
    expect(finalMatch).not.toBeNull();
    expect(smokeMatch?.index ?? -1).toBeLessThan(finalMatch?.index ?? -1);
  },
);
