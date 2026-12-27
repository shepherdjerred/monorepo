import { createHash } from "node:crypto";
import { z } from "zod";
import {
  registryLocation,
  resolveManifest,
  type RegistryTransport,
} from "@shepherdjerred/delivery/oci-registry";

const CHARTS_BOOTSTRAP_OCI_LOCATION = registryLocation(
  "https://registry-1.docker.io",
  "shepherdjerred/charts-bootstrap",
);
const HELM_CHART_CONFIG_MEDIA_TYPE = "application/vnd.cncf.helm.config.v1+json";

/**
 * Rollout gate for `charts-bootstrap` OCI publication: enabled now that
 * `woodpecker/prod` grants `DOCKERHUB_PUBLISH` on `helm-push` and
 * `tofu-dockerhub/prod` manages public `shepherdjerred/charts-bootstrap`,
 * allowing `charts` to self-bootstrap from Docker Hub OCI before retiring
 * `chartmuseum`.
 */
export const CHARTS_BOOTSTRAP_OCI_ENABLED = true;

const OciHelmManifestSchema = z.looseObject({
  config: z.looseObject({ mediaType: z.literal(HELM_CHART_CONFIG_MEDIA_TYPE) }),
  layers: z.array(
    z.looseObject({
      digest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
    }),
  ),
});

function verifyOciChartManifest(
  manifestBytes: Uint8Array,
  expectedArchiveDigest: string,
): void {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch {
    throw new Error("OCI charts-bootstrap manifest is not valid JSON");
  }
  const parsed = OciHelmManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("OCI charts-bootstrap manifest is not a valid Helm chart");
  }
  if (
    !parsed.data.layers.some((layer) => layer.digest === expectedArchiveDigest)
  ) {
    throw new Error(
      `OCI charts-bootstrap manifest layers do not contain expected producer archive digest ${expectedArchiveDigest}`,
    );
  }
}

function isMissingOciManifestError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /^Registry manifest resolution unavailable \((?:401|404)\)$/u.test(
      error.message,
    )
  );
}

async function computeArchiveDigest(archivePath: string): Promise<string> {
  return `sha256:${createHash("sha256")
    .update(new Uint8Array(await Bun.file(archivePath).arrayBuffer()))
    .digest("hex")}`;
}

export async function publishOciBootstrapChart(options: {
  readonly archivePath: string;
  readonly version: string;
  readonly runCommand: (command: readonly string[]) => Promise<void>;
  readonly transport?: RegistryTransport;
  readonly expectedArchiveDigest?: string;
}): Promise<string> {
  const {
    archivePath,
    version,
    runCommand,
    transport = fetch,
    expectedArchiveDigest,
  } = options;
  const archiveDigest =
    expectedArchiveDigest ?? (await computeArchiveDigest(archivePath));
  const ociUser = Bun.env["DOCKERHUB_USERNAME"]?.trim();
  const ociToken = Bun.env["DOCKERHUB_PUBLISH_TOKEN"]?.trim();
  if (
    ociUser !== undefined &&
    ociUser !== "" &&
    ociToken !== undefined &&
    ociToken !== ""
  ) {
    const login = Bun.spawn(
      [
        "helm",
        "registry",
        "login",
        "registry-1.docker.io",
        "--username",
        ociUser,
        "--password-stdin",
      ],
      {
        stdin: new Blob([ociToken]),
        env: { ...Bun.env, OP_SERVICE_ACCOUNT_TOKEN: undefined },
        stdout: "inherit",
        stderr: "inherit",
        windowsHide: true,
      },
    );
    const loginExit = await login.exited;
    if (loginExit !== 0) {
      throw new Error(
        `helm registry login registry-1.docker.io failed (${String(loginExit)})`,
      );
    }
  }
  await runCommand([
    "helm",
    "push",
    archivePath,
    "oci://registry-1.docker.io/shepherdjerred",
  ]);
  const resolved = await resolveManifest(
    CHARTS_BOOTSTRAP_OCI_LOCATION,
    version,
    transport,
  );
  verifyOciChartManifest(resolved.bytes, archiveDigest);
  return resolved.digest;
}

/**
 * Ensure `charts-bootstrap@version` exists in Docker Hub OCI on a same-producer
 * retry and return its OCI manifest digest: reuse an existing OCI manifest
 * whose Helm chart layer matches the verified producer tarball digest, or push
 * the tarball if an earlier attempt stopped between HTTP upload and OCI push.
 */
export async function ensureOciBootstrapChart(options: {
  readonly archivePath: string;
  readonly archiveDigest: string;
  readonly version: string;
  readonly runCommand: (command: readonly string[]) => Promise<void>;
  readonly transport?: RegistryTransport;
}): Promise<string> {
  const transport = options.transport ?? fetch;
  try {
    const existing = await resolveManifest(
      CHARTS_BOOTSTRAP_OCI_LOCATION,
      options.version,
      transport,
    );
    verifyOciChartManifest(existing.bytes, options.archiveDigest);
    return existing.digest;
  } catch (error) {
    if (!isMissingOciManifestError(error)) {
      throw error;
    }
  }
  return publishOciBootstrapChart({
    archivePath: options.archivePath,
    version: options.version,
    runCommand: options.runCommand,
    transport,
    expectedArchiveDigest: options.archiveDigest,
  });
}

export type EnsureOciBootstrapFn = (archive: {
  readonly archivePath: string;
  readonly archiveDigest: string;
  readonly version: string;
}) => Promise<string>;

export type RetainProducerOptions =
  | string
  | {
      readonly version: string;
      readonly ensureOciBootstrap?: EnsureOciBootstrapFn;
    };

export async function resolveRetainedProducerDigest(
  name: string,
  archive: { readonly digest: string; readonly archivePath?: string },
  version: string,
  ensureOciBootstrap?: EnsureOciBootstrapFn,
): Promise<string> {
  if (name !== "charts-bootstrap" || ensureOciBootstrap === undefined) {
    return archive.digest;
  }
  if (archive.archivePath === undefined) {
    throw new Error(
      "Retained same-producer charts-bootstrap requires its verified archive path",
    );
  }
  return ensureOciBootstrap({
    archivePath: archive.archivePath,
    archiveDigest: archive.digest,
    version,
  });
}

export async function appendRetainedProducerCharts<
  Base extends {
    readonly version: string;
    readonly digest: string;
    readonly fingerprint: string;
    readonly archivePath?: string;
  },
>(
  charts: {
    name: string;
    revision: string;
    digest: string;
    contentFingerprint: string;
  }[],
  bases: ReadonlyMap<string, Base>,
  skippedNames: readonly { readonly name: string }[],
  options: RetainProducerOptions,
): Promise<void> {
  const { version, ensureOciBootstrap } =
    typeof options === "string" ? { version: options } : options;
  for (const skipped of skippedNames) {
    const archive = bases.get(skipped.name);
    if (archive?.version !== version) continue;
    charts.push({
      name: skipped.name,
      revision: version,
      digest: await resolveRetainedProducerDigest(
        skipped.name,
        archive,
        version,
        ensureOciBootstrap,
      ),
      contentFingerprint: archive.fingerprint,
    });
  }
}

export async function publishedChartReceiptDigest(options: {
  readonly name: string;
  readonly archivePath: string;
  readonly archiveDigest: string;
  readonly version: string;
  readonly runCommand: (command: readonly string[]) => Promise<void>;
  readonly ociEnabled?: boolean;
}): Promise<string> {
  const { ociEnabled = CHARTS_BOOTSTRAP_OCI_ENABLED } = options;
  if (!ociEnabled || options.name !== "charts-bootstrap") {
    return options.archiveDigest;
  }
  return publishOciBootstrapChart({
    archivePath: options.archivePath,
    version: options.version,
    runCommand: options.runCommand,
    transport: fetch,
    expectedArchiveDigest: options.archiveDigest,
  });
}

export function chartsBootstrapRetainOptions(
  version: string,
  runCommand: (command: readonly string[]) => Promise<void>,
  ociEnabled = CHARTS_BOOTSTRAP_OCI_ENABLED,
): RetainProducerOptions {
  if (!ociEnabled) return { version };
  return {
    version,
    ensureOciBootstrap: ({ archivePath, archiveDigest }) =>
      ensureOciBootstrapChart({
        archivePath,
        archiveDigest,
        version,
        runCommand,
      }),
  };
}

const FIRST_PARTY_CHARTS_ORIGIN = "https://charts.tailnet-1a49.ts.net";

export function isRetainableChartOrigin(
  name: string,
  uri: string,
  expectedOrigin: string,
  ociBootstrapEnabled = CHARTS_BOOTSTRAP_OCI_ENABLED,
): boolean {
  if (expectedOrigin !== FIRST_PARTY_CHARTS_ORIGIN) return true;
  const requiredPrefix =
    name === "charts-bootstrap" && ociBootstrapEnabled
      ? "oci://registry-1.docker.io/shepherdjerred/charts-bootstrap"
      : `${expectedOrigin}/charts/${name}-`;
  return uri.startsWith(requiredPrefix);
}

export async function pushChartArchive(options: {
  readonly chart: string;
  readonly archive: string;
  readonly username: string;
  readonly password: string;
  readonly primaryApi: string;
  readonly transport?: typeof fetch;
}): Promise<void> {
  const transport = options.transport ?? fetch;
  const authHeader = `Basic ${btoa(`${options.username}:${options.password}`)}`;
  const response = await transport(options.primaryApi, {
    method: "POST",
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/octet-stream",
    },
    body: Bun.file(options.archive),
  });
  if (!response.ok) {
    const bodyText = await response.text();
    const body = bodyText.slice(0, 1024);
    throw new Error(
      `${options.chart}: chart push failed (HTTP ${response.status.toString()}): ${body}`,
    );
  }
  console.log(`${options.chart}: pushed (HTTP ${response.status.toString()})`);
}
