import { DeliveryError } from "#domain/error.ts";
import { z } from "zod";
import {
  resolveManifest,
  type RegistryTransport,
} from "#infrastructure/artifact-stores/oci-registry.ts";

const Digest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const Index = z.object({
  schemaVersion: z.literal(2),
  mediaType: z.enum([
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
  ]),
  manifests: z
    .array(
      z.object({
        digest: Digest,
        platform: z
          .object({ architecture: z.string(), os: z.string() })
          .optional(),
      }),
    )
    .min(1),
});
const Single = z.object({
  schemaVersion: z.literal(2),
  mediaType: z.enum([
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
  ]),
  config: z.object({ digest: Digest }),
  layers: z.array(z.object({ digest: Digest })),
});

/** Resolve the request-specific tag independently, hashing the actual OCI manifest bytes. */
export function createImageRefreshDigestVerifier(
  requestId: string,
  credentials: { username: string; token: string },
  transport: RegistryTransport = fetch,
) {
  if (!/^[0-9a-f-]{36}$/u.test(requestId))
    throw new DeliveryError(
      "INVALID",
      "Invalid image refresh request identity",
    );
  if (
    credentials.username.length === 0 ||
    credentials.token.length === 0 ||
    credentials.username.includes(":")
  )
    throw new DeliveryError(
      "PAUSED",
      "Read-only image registry identity is unavailable",
    );
  return async (image: string, digest: string) => {
    if (
      !/^shepherdjerred\/[a-z0-9][a-z0-9-]*$/u.test(image) ||
      !/^sha256:[a-f0-9]{64}$/u.test(digest)
    )
      throw new DeliveryError("INVALID", "Invalid refresh image digest");
    const scopedTransport: RegistryTransport = async (input, init) => {
      const url = new URL(input);
      if (url.origin === "https://registry-1.docker.io")
        return transport(url, init);
      if (
        url.origin !== "https://auth.docker.io" ||
        url.pathname !== "/token" ||
        url.searchParams.getAll("scope").length !== 1 ||
        url.searchParams.get("scope") !== `repository:${image}:pull` ||
        url.searchParams.getAll("service").length !== 1 ||
        url.searchParams.get("service") !== "registry.docker.io" ||
        [...url.searchParams.keys()].some(
          (key) => key !== "scope" && key !== "service",
        )
      )
        throw new DeliveryError(
          "FORBIDDEN",
          "Registry requested an unapproved token scope",
        );
      const headers = new Headers(init?.headers);
      headers.set(
        "Authorization",
        `Basic ${Buffer.from(`${credentials.username}:${credentials.token}`).toString("base64")}`,
      );
      return transport(url, { ...init, headers, redirect: "error" });
    };
    const observed = await resolveManifest(
      { origin: "https://registry-1.docker.io", repository: image },
      `candidate-${requestId}`,
      scopedTransport,
    );
    if (observed.digest !== digest)
      throw new DeliveryError(
        "INVALID",
        "Registry candidate differs from image refresh receipt",
      );
    const raw: unknown = JSON.parse(new TextDecoder().decode(observed.bytes));
    const index = Index.safeParse(raw);
    if (index.success)
      return [
        ...new Set(
          index.data.manifests
            .filter(
              (entry) =>
                entry.platform?.architecture !== "unknown" &&
                entry.platform?.os !== "unknown",
            )
            .map((entry) => entry.digest),
        ),
      ];
    Single.parse(raw);
    return [];
  };
}
