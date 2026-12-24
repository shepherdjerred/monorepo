import path from "node:path";
import { fileURLToPath } from "node:url";
import { asRecord } from "../../../scripts/lib/json.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url)).replace(
  /[/\\]$/,
  "",
);

export type CiImageName =
  | "ci-base"
  | "ci-playwright"
  | "ci-image-refresh-verifier"
  | "windows-cross-compiler"
  | "windows-cross-compiler-winui";

export type CiImageDefinition = {
  readonly name: CiImageName;
  readonly repository: string;
  readonly dockerfile: string;
  readonly digestFile: string;
  readonly stateFile: string;
  readonly branch: string;
  readonly sourceFiles: readonly string[];
  /** Dockerfile stage to publish; the final stage when absent. */
  readonly target?: string;
  /** Build platform; the builder's native platform when absent. */
  readonly platform?: string;
  /** Public key is a tracked source input, not an ambient secret. */
  readonly imageRefreshPublicKeyFile?: string;
};

const WINDOWS_CROSS_COMPILER_ROOT = "packages/windows-cross-compiler";

/** Tracked files under a repository directory, in a stable order. */
function repositoryFiles(directory: string): readonly string[] {
  return [
    ...new Bun.Glob("**/*").scanSync({
      cwd: path.join(REPO_ROOT, directory),
      onlyFiles: true,
    }),
  ]
    .map((file) => `${directory}/${file.replaceAll("\\", "/")}`)
    .sort();
}

function windowsCrossCompilerSources(): readonly string[] {
  return [
    `${WINDOWS_CROSS_COMPILER_ROOT}/Dockerfile`,
    "ci/scripts/apt-snapshot.sh",
    ...repositoryFiles(`${WINDOWS_CROSS_COMPILER_ROOT}/bin`),
    ...repositoryFiles(`${WINDOWS_CROSS_COMPILER_ROOT}/msbuild`),
    ...repositoryFiles(`${WINDOWS_CROSS_COMPILER_ROOT}/wine-patches`),
  ];
}

export function ciImageDefinition(name: string): CiImageDefinition {
  switch (name) {
    case "ci-base":
      return {
        name,
        repository: "docker.io/shepherdjerred/ci-base",
        dockerfile: "ci/ci-image/Dockerfile",
        digestFile: "ci/ci-image/DIGEST",
        stateFile: "ci/ci-image/STATE.json",
        branch: "chore/ci-base-pin-pending",
        sourceFiles: [
          "ci/ci-image/Dockerfile",
          "ci/scripts/apt-https.sh",
          "ci/scripts/apt-snapshot.sh",
          "ci/scripts/swiftlint/pins.json",
          "ci/scripts/swiftlint/extract-source.py",
          "ci/scripts/swiftlint/producer.py",
          "ci/scripts/swiftlint/runtime-libraries.txt",
          "ci/scripts/swiftlint/runtime.sh",
          "ci/scripts/swiftlint/verify-capabilities.sh",
          "ci/scripts/swiftlint/verify-runtime-libraries.py",
          "ci/scripts/android-sdk.sh",
          "packages/swift-config/.swiftlint.base.yml",
          "packages/version-catalog/src/catalog.json",
          ".mise.toml",
          "mise.lock",
        ],
      };
    case "ci-playwright":
      return {
        name,
        repository: "docker.io/shepherdjerred/ci-playwright",
        dockerfile: "ci/ci-playwright/Dockerfile",
        digestFile: "ci/ci-playwright/DIGEST",
        stateFile: "ci/ci-playwright/STATE.json",
        branch: "chore/ci-playwright-pin-pending",
        sourceFiles: [
          "ci/ci-playwright/Dockerfile",
          "ci/scripts/apt-https.sh",
          "ci/scripts/apt-snapshot.sh",
          ".mise.toml",
          "mise.lock",
        ],
      };
    case "ci-image-refresh-verifier":
      return {
        name,
        repository: "docker.io/shepherdjerred/ci-base",
        dockerfile: "ci/ci-image/Dockerfile",
        digestFile: "ci/ci-image/image-refresh-verifier/DIGEST",
        stateFile: "ci/ci-image/image-refresh-verifier/STATE.json",
        branch: "chore/ci-image-refresh-verifier-pin-pending",
        sourceFiles: [
          ...ciImageDefinition("ci-base").sourceFiles,
          "ci/ci-image/image-refresh-verifier.mjs",
          "ci/ci-image/image-refresh-run.mjs",
          "ci/ci-image/image-refresh-run.sh",
          "ci/ci-image/IMAGE_REFRESH_PUBLIC_KEY.pem",
        ],
        target: "image-refresh-verifier",
        platform: "linux/amd64",
        imageRefreshPublicKeyFile: "ci/ci-image/IMAGE_REFRESH_PUBLIC_KEY.pem",
      };
    case "windows-cross-compiler":
    case "windows-cross-compiler-winui":
      return {
        name,
        repository: `docker.io/shepherdjerred/${name}`,
        dockerfile: `${WINDOWS_CROSS_COMPILER_ROOT}/Dockerfile`,
        digestFile: `${WINDOWS_CROSS_COMPILER_ROOT}/images/${name}/DIGEST`,
        stateFile: `${WINDOWS_CROSS_COMPILER_ROOT}/images/${name}/STATE.json`,
        branch: `chore/${name}-pin-pending`,
        sourceFiles: windowsCrossCompilerSources(),
        target: name === "windows-cross-compiler" ? "base" : "winui",
        platform: "linux/amd64",
      };
    default:
      throw new Error(`Unknown CI image ${name}`);
  }
}

export type CiImageCandidate = {
  readonly schema: "ci-image-candidate/v1";
  readonly image: CiImageName;
  readonly buildNumber: number;
  readonly sourceCommit: string;
  readonly sourceFingerprint: string;
  readonly digest: string;
};

/** Bind a candidate to the checkout, including maintenance's verified source. */
export function ciImageSourceCommit(
  env: Readonly<Record<string, string | undefined>>,
  checkoutHead: string,
): string {
  const maintenanceSource = env["CI_MAINTENANCE_SOURCE"];
  if (
    maintenanceSource !== undefined &&
    (env["CI_MAINTENANCE_KIND"] !== "ci-images" ||
      env["CI_PIPELINE_EVENT"] !== "manual")
  )
    throw new Error(
      "CI_MAINTENANCE_SOURCE requires a manual ci-images request",
    );
  const source = maintenanceSource ?? env["CI_COMMIT_SHA"];
  if (source === undefined || !/^[\da-f]{40}$/u.test(source))
    throw new Error("CI image source must be a full lowercase commit SHA");
  if (checkoutHead !== source)
    throw new Error("CI image source does not match the checked-out commit");
  return source;
}

export async function ciImageSourceFingerprint(
  definition: CiImageDefinition,
  readSource: (sourcePath: string) => Promise<Uint8Array | undefined> = async (
    sourcePath,
  ) => {
    const file = Bun.file(path.join(REPO_ROOT, sourcePath));
    return (await file.exists())
      ? new Uint8Array(await file.arrayBuffer())
      : undefined;
  },
): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const sourceFile of definition.sourceFiles) {
    const contents = await readSource(sourceFile);
    if (contents === undefined) {
      throw new Error(`CI image source file is missing: ${sourceFile}`);
    }
    hasher.update(sourceFile);
    hasher.update("\0");
    hasher.update(contents);
    hasher.update("\0");
  }
  return hasher.digest("hex");
}

export function builtImageDigest(metadata: unknown): string {
  const digest = asRecord(metadata)?.["containerimage.digest"];
  if (typeof digest !== "string" || !/^sha256:[\da-f]{64}$/.test(digest)) {
    throw new Error("Buildx metadata did not contain a canonical image digest");
  }
  return digest;
}

export function ciImageTags(
  image: string,
  sourceFingerprint: string,
): readonly string[] {
  return ["--tag", `${image}:candidate-${sourceFingerprint}`];
}

export const builderCreateCommand = [
  "docker",
  "buildx",
  "create",
  "--name",
  "ci",
  "--driver",
  "remote",
  "tcp://buildkitd-buildkitd-service.buildkitd.svc.cluster.local:1234",
] as const;

export function ciImageBuildCommand(
  definition: CiImageDefinition,
  sourceFingerprint: string,
  metadataFile: string,
): readonly string[] {
  const { repository: image, dockerfile, target, platform } = definition;
  return [
    "docker",
    "buildx",
    "build",
    "--builder",
    "ci",
    "--file",
    dockerfile,
    ...(target === undefined ? [] : ["--target", target]),
    ...(platform === undefined ? [] : ["--platform", platform]),
    ...(["ci-base", "ci-playwright", "ci-image-refresh-verifier"].includes(
      definition.name,
    )
      ? [
          "--secret",
          ["id=github-download-token", "env=GITHUB_DOWNLOAD_TOKEN"].join(","),
        ]
      : []),
    ...(definition.imageRefreshPublicKeyFile === undefined
      ? []
      : [
          "--secret",
          `id=image_refresh_public_key,src=${definition.imageRefreshPublicKeyFile}`,
          "--build-arg",
          `IMAGE_REFRESH_INPUT_FINGERPRINT=${sourceFingerprint}`,
        ]),
    "--cache-from",
    `type=registry,ref=${image}:${definition.imageRefreshPublicKeyFile === undefined ? "buildcache" : "image-refresh-verifier-buildcache"}`,
    "--cache-to",
    `type=registry,ref=${image}:${definition.imageRefreshPublicKeyFile === undefined ? "buildcache" : "image-refresh-verifier-buildcache"},mode=max,image-manifest=true`,
    "--metadata-file",
    metadataFile,
    ...ciImageTags(image, sourceFingerprint),
    "--push",
    ".",
  ];
}

/**
 * Solves a self-test report stage against the remote builder and exports the
 * report locally: the build fails if a check fails. Reads the published
 * images' build caches and never writes them or pushes an image.
 */
export function ciImageSelftestCommand(
  definitions: readonly CiImageDefinition[],
  target: string,
  outputDirectory: string,
): readonly string[] {
  const [first] = definitions;
  if (first === undefined) {
    throw new Error("A self-test needs at least one image definition");
  }
  const { dockerfile, platform } = first;
  for (const definition of definitions) {
    if (
      definition.dockerfile !== dockerfile ||
      definition.platform !== platform
    ) {
      throw new Error(
        `${definition.name} does not share ${first.name}'s Dockerfile and platform`,
      );
    }
  }
  return [
    "docker",
    "buildx",
    "build",
    "--builder",
    "ci",
    "--file",
    dockerfile,
    "--target",
    target,
    ...(platform === undefined ? [] : ["--platform", platform]),
    ...definitions.flatMap((definition) => [
      "--cache-from",
      `type=registry,ref=${definition.repository}:buildcache`,
    ]),
    "--output",
    `type=local,dest=${outputDirectory}`,
    ".",
  ];
}
