import { expect, test } from "vitest";
import {
  CATALOG_CORE,
  type CatalogCore,
} from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import { publicationOwners } from "@shepherdjerred/ops-model/delivery-catalog/publication-owners.ts";

test("separates media application chart and image ownership from streambot", () => {
  const owners = publicationOwners();
  expect(owners.image("media")).toBe("media");
  expect(owners.chart("media-app")).toBe("media");
  expect(owners.image("streambot")).toBe("streambot");
  expect(owners.chart("media")).toBe("streambot");
});

test("names the catalog's first-party owners and does not register apps", () => {
  const owners = publicationOwners();
  expect(owners.chart("woodpecker")).toBe("woodpecker");
  expect(owners.chart("velero-companion")).toBe("velero");
  expect(owners.chart("storm-forum-beta")).toBe("storm-forum");
  expect(owners.chart("apps")).toBeUndefined();
  expect(owners.image("woodpecker-config-extension")).toBe("woodpecker");
  expect(owners.owns("sjer-red")).toBe(true);
  expect(owners.owns("tofu-cloudflare")).toBe(true);
  expect(owners.imageActive("arcade")).toBe(true);
  expect(owners.chart("arcade")).toBe("arcade");
  expect(owners.owns("arcade")).toBe(true);
  expect(() => owners.chart("not-a-chart")).toThrow(
    "first-party catalog owner",
  );
});

test("keeps a retired service's builds unregistered and its images inactive", () => {
  const core: CatalogCore = {
    ...CATALOG_CORE,
    services: CATALOG_CORE.services.map((service) =>
      service.id === "arcade"
        ? { ...service, lifecycle: "retired" as const }
        : service,
    ),
  };
  const owners = publicationOwners({ core });
  expect(owners.image("arcade")).toBe("arcade");
  expect(owners.imageActive("arcade")).toBe(false);
  expect(owners.chart("arcade")).toBeUndefined();
  expect(owners.owns("arcade")).toBe(false);
});
