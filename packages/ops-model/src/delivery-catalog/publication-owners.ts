import {
  CATALOG_CORE,
  type CatalogCore,
  catalogOwnsService,
  firstPartyOwner,
} from "@shepherdjerred/ops-model/delivery-catalog/core.ts";

/**
 * Charts the Delivery catalog does not register. `apps` was the legacy root
 * release chart, which has no Delivery owner. `media-app` is staged by #6708
 * while `streambot/prod` detaches the Media workloads before #6742 registers
 * `media/prod` as its first-party catalog owner.
 */
const UNREGISTERED_CHARTS: ReadonlySet<string> = new Set(["apps", "media-app"]);

export type PublicationOwners = {
  /** The owner of a first-party chart's build, or undefined when the catalog does not register it. */
  chart: (name: string) => string | undefined;
  /** The owner of a first-party image's build. */
  image: (name: string) => string;
  /** Whether the image's owner admits new publications. */
  imageActive: (name: string) => boolean;
  /** Whether the catalog declares an active service with this id. */
  owns: (serviceId: string) => boolean;
};

/** Resolve CI build owners from the Delivery catalog's first-party declarations. */
export function publicationOwners(
  sources: { core?: CatalogCore } = {},
): PublicationOwners {
  const core = sources.core ?? CATALOG_CORE;
  return {
    chart(name) {
      if (UNREGISTERED_CHARTS.has(name)) return;
      const owner = firstPartyOwner(`chart:${name}`, core);
      if (owner === undefined)
        throw new Error(`Chart ${name} has no first-party catalog owner`);
      return owner.lifecycle === "active" ? owner.id : undefined;
    },
    image(name) {
      const owner = firstPartyOwner(`image:${name}`, core);
      if (owner === undefined)
        throw new Error(
          `Image shepherdjerred/${name} has no first-party catalog owner`,
        );
      return owner.id;
    },
    imageActive(name) {
      const owner = firstPartyOwner(`image:${name}`, core);
      if (owner === undefined)
        throw new Error(
          `Image shepherdjerred/${name} has no first-party catalog owner`,
        );
      return owner.lifecycle === "active";
    },
    owns: (serviceId) =>
      catalogOwnsService(serviceId, core) &&
      core.services.some(
        (service) => service.id === serviceId && service.lifecycle === "active",
      ),
  };
}
