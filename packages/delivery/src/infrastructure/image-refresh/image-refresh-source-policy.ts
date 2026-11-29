import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import services from "@shepherdjerred/ops-model/services.json" with { type: "json" };
import catalog from "@shepherdjerred/ops-model/catalog-document.json" with { type: "json" };
import targets from "@shepherdjerred/ops-model/image-targets.json" with { type: "json" };
import {
  APPLICATION_IMAGE_TARGETS,
  INFRASTRUCTURE_IMAGE_TARGETS,
} from "@shepherdjerred/ops-model/image-targets.ts";
import {
  publicationOwners,
  type OwnerRegistry,
} from "@shepherdjerred/ops-model/delivery-catalog/publication-owners.ts";
import { DeliveryError } from "#domain/error.ts";
import { boundedBody } from "#infrastructure/artifact-stores/oci-registry.ts";

/** Compare the running policy to the exact reviewed source before using its ownership rules. */
export function createImageRefreshSourcePolicy(options: {
  githubToken: string | undefined;
  registry: () => Promise<OwnerRegistry>;
  fetch?: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>;
}) {
  return async (revision: string) => {
    if (!/^[a-f0-9]{40}$/u.test(revision))
      throw new DeliveryError("INVALID", "Invalid source revision");
    if (options.githubToken === undefined)
      throw new DeliveryError(
        "PAUSED",
        "GitHub source verification credentials are not configured",
      );
    const documents = [
      ["packages/ops-model/src/image-targets.json", targets],
      ["packages/ops-model/services.json", services],
      ["packages/ops-model/catalog-document.json", catalog],
    ] as const;
    for (const [path, expected] of documents) {
      let response: Response;
      try {
        response = await (options.fetch ?? fetch)(
          `https://api.github.com/repos/shepherdjerred/monorepo/contents/${path}?ref=${revision}`,
          {
            headers: {
              Authorization: `Bearer ${options.githubToken}`,
              Accept: "application/vnd.github.raw+json",
            },
            redirect: "error",
            signal: AbortSignal.timeout(30_000),
          },
        );
      } catch {
        throw new DeliveryError("PAUSED", "Reviewed source policy unavailable");
      }
      if (!response.ok)
        throw new DeliveryError(
          "PAUSED",
          `Reviewed source policy unavailable (${String(response.status)})`,
        );
      let actual: unknown;
      try {
        actual = JSON.parse(
          new TextDecoder().decode(
            await boundedBody(response, 1024 * 1024, "Reviewed source policy"),
          ),
        ) as unknown;
      } catch {
        throw new DeliveryError(
          "PAUSED",
          "Reviewed source policy is invalid or exceeds the limit",
        );
      }
      if (!isDeepStrictEqual(actual, expected))
        throw new DeliveryError(
          "PAUSED",
          `Running image policy differs from reviewed source: ${path}`,
        );
    }
    const registry = z.enum(["v1", "v2"]).parse(await options.registry());
    return {
      targets: [...APPLICATION_IMAGE_TARGETS, ...INFRASTRUCTURE_IMAGE_TARGETS],
      owners: publicationOwners(registry),
    };
  };
}
