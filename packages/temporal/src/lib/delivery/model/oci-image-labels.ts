import { createHash } from "node:crypto";
import { z } from "zod";
import type { DeploymentDetail } from "@shepherdjerred/delivery/contract";
import {
  boundedBody,
  registryLocation,
  resolveManifest,
  type RegistryLocation,
  type RegistryTransport,
} from "@shepherdjerred/delivery/oci-registry";
import { dockerHubTokenHeaders } from "#lib/dockerhub-registry-auth.ts";

type ImageArtifact = DeploymentDetail["versionSet"]["components"][string];
export type ImageLabelReader = (
  artifact: ImageArtifact,
) => Promise<Record<string, string>>;
const MAX_CONFIG_BYTES = 4 * 1024 * 1024;

async function frozenManifest(
  location: RegistryLocation,
  digest: string,
  transport: RegistryTransport,
): Promise<Uint8Array> {
  const resolved = await resolveManifest(location, digest, transport);
  if (resolved.digest !== digest)
    throw new Error(
      "OCI manifest bytes differ from the frozen image selection",
    );
  return resolved.bytes;
}

const ManifestConfigSchema = z.looseObject({
  config: z.object({ digest: z.string().regex(/^sha256:[a-f0-9]{64}$/u) }),
});
const ManifestIndexSchema = z.looseObject({
  manifests: z.array(
    z.looseObject({
      digest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
      platform: z
        .looseObject({
          os: z.string().optional(),
          architecture: z.string().optional(),
        })
        .optional(),
    }),
  ),
});
const OciConfigBlobSchema = z.looseObject({
  config: z
    .looseObject({
      Labels: z.record(z.string(), z.string()).nullable().optional(),
    })
    .optional(),
});

function parseWwwAuthenticateParams(header: string): Map<string, string> {
  const params = new Map<string, string>();
  for (const match of header.matchAll(/(\w+)="([^"]*)"/gu)) {
    const key = match[1];
    const value = match[2];
    if (key !== undefined && value !== undefined) params.set(key, value);
  }
  return params;
}

async function fetchRegistryConfigBlob(
  origin: string,
  repository: string,
  digest: string,
  transport: RegistryTransport,
): Promise<Uint8Array> {
  const url = `${origin}/v2/${repository}/blobs/${encodeURIComponent(digest)}`;
  let response = await transport(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 401) {
    const header = response.headers.get("www-authenticate") ?? "";
    await response.body?.cancel();
    const values = parseWwwAuthenticateParams(header);
    const realm = z.url().parse(values.get("realm"));
    const tokenUrl = new URL(realm);
    if (tokenUrl.protocol !== "https:")
      throw new Error("Registry token realm must be an HTTPS endpoint");
    const service = values.get("service");
    if (service !== undefined) tokenUrl.searchParams.set("service", service);
    tokenUrl.searchParams.set(
      "scope",
      values.get("scope") ?? `repository:${repository}:pull`,
    );
    const tokenRes = await transport(tokenUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    const tokenBytes = await boundedBody(tokenRes, 65_536, "Registry token");
    const tokenJson = z
      .object({
        token: z.string().optional(),
        access_token: z.string().optional(),
      })
      .parse(JSON.parse(new TextDecoder().decode(tokenBytes)));
    const token = z
      .string()
      .min(1)
      .parse(tokenJson.token ?? tokenJson.access_token);
    response = await transport(url, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "follow",
      signal: AbortSignal.timeout(30_000),
    });
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(
      `OCI config blob read returned HTTP ${String(response.status)}`,
    );
  }
  return await boundedBody(response, MAX_CONFIG_BYTES, "OCI config blob");
}

function imageRegistry(uri: string): RegistryLocation {
  const slash = uri.indexOf("/");
  if (slash <= 0) throw new Error(`Invalid image artifact URI ${uri}`);
  return registryLocation(
    `https://${uri.slice(0, slash)}`,
    uri.slice(slash + 1),
  );
}

export async function readOciImageLabels(
  artifact: ImageArtifact,
  transport: RegistryTransport = fetch,
): Promise<Record<string, string>> {
  const location = imageRegistry(artifact.uri);
  let bytes = await frozenManifest(location, artifact.digest, transport);
  let parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
  const index = ManifestIndexSchema.safeParse(parsed);
  if (index.success) {
    const amd64 =
      index.data.manifests.find(
        (entry) =>
          entry.platform?.os === "linux" &&
          entry.platform.architecture === "amd64",
      ) ?? index.data.manifests[0];
    if (amd64 === undefined)
      throw new Error(
        `Image index ${artifact.uri}@${artifact.digest} is empty`,
      );
    bytes = await frozenManifest(location, amd64.digest, transport);
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  }
  const configDigest = ManifestConfigSchema.parse(parsed).config.digest;
  const configBytes = await fetchRegistryConfigBlob(
    location.origin,
    location.repository,
    configDigest,
    transport,
  );
  if (
    `sha256:${createHash("sha256").update(configBytes).digest("hex")}` !==
    configDigest
  )
    throw new Error("OCI config bytes differ from the frozen manifest");
  const blob = OciConfigBlobSchema.parse(
    JSON.parse(new TextDecoder().decode(configBytes)),
  );
  return blob.config?.Labels ?? {};
}

/** Use the Delivery worker's read-only Docker Hub credential on the scoped token request. */
export function readDeliveryImageLabels(
  artifact: ImageArtifact,
  transport: RegistryTransport = fetch,
): Promise<Record<string, string>> {
  const { origin, repository } = imageRegistry(artifact.uri);
  return readOciImageLabels(artifact, (url, init) => {
    const authorization = dockerHubTokenHeaders(
      `${origin}/v2/${repository}`,
      new URL(url),
    )["Authorization"];
    if (authorization === undefined) return transport(url, init);
    const headers = new Headers(init?.headers);
    headers.set("Authorization", authorization);
    return transport(url, { ...init, headers, redirect: "error" });
  });
}
