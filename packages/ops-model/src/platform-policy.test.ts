import { expect, test } from "vitest";
import { parseCatalog, SERVICE_CATALOG, ServiceIndex } from "./catalog.ts";
import { CATALOG_CORE } from "./delivery-catalog/core.ts";
import { catalogEnvironmentOf } from "./delivery-catalog/migration.ts";
import {
  PLATFORM_POLICY,
  TOFU_STACK_POLICIES,
  TofuStackSchema,
  tofuStackPolicy,
} from "./platform-policy.ts";

test("root selection uses canonical chart owners and excludes upstream, inactive and delegated targets", () => {
  const charts = new ServiceIndex(
    parseCatalog({ ...SERVICE_CATALOG, deliveryDelegations: {} }),
  ).rootReleaseCharts();
  expect(charts).toContainEqual({ name: "apps", serviceId: "gitops" });
  expect(charts).toContainEqual({
    name: "storm-account",
    serviceId: "storm-account",
  });
  expect(charts).toContainEqual({ name: "temporal", serviceId: "temporal" });
  for (const name of [
    "minecraft",
    "minecraft-tsmc",
    "delivery",
    "storm-forum-beta",
    "argocd",
  ])
    expect(charts.map((chart) => chart.name)).not.toContain(name);
  expect(new Set(charts.map((chart) => chart.name)).size).toBe(charts.length);
  const delegated = new ServiceIndex(
    parseCatalog({
      ...SERVICE_CATALOG,
      deliveryDelegations: { arcade: "arcade/prod" },
    }),
  ).rootReleaseCharts();
  expect(delegated).toEqual(charts.filter((chart) => chart.name !== "arcade"));
  const activated = new ServiceIndex().rootReleaseCharts();
  const delegations = Object.entries(SERVICE_CATALOG.deliveryDelegations ?? {});
  expect(delegations.length).toBeGreaterThan(0);
  const activeEnvironments = new Set(
    CATALOG_CORE.environments
      .filter((environment) => environment.lifecycle !== "retired")
      .map((environment) => environment.id),
  );
  const registeredArgoApps = new Set(
    SERVICE_CATALOG.services.flatMap((service) => service.argoApps),
  );
  for (const [application, environmentId] of delegations) {
    expect(registeredArgoApps.has(application), application).toBe(true);
    expect(
      activeEnvironments.has(catalogEnvironmentOf(environmentId)),
      `${application} -> ${environmentId}`,
    ).toBe(true);
  }
  expect(SERVICE_CATALOG.deliveryDelegations).toMatchObject({
    "storm-account": "storm-account/prod",
  });
  for (const name of Object.keys(SERVICE_CATALOG.deliveryDelegations ?? {}))
    expect(activated.map((chart) => chart.name)).not.toContain(name);
});

test("a root exclusion must name inventory owned by its service", () => {
  expect(() =>
    parseCatalog({
      services: [
        {
          id: "test",
          title: "test",
          kind: "platform",
          namespaces: [],
          argoApps: [],
          rootReleaseExclusions: { unknown: "upstream" },
        },
      ],
    }),
  ).toThrow(/must belong to service/u);
});

test("platform modes and dependency order preserve existing release controls", () => {
  expect(Object.keys(TOFU_STACK_POLICIES).sort()).toEqual(
    [...TofuStackSchema.options].sort(),
  );
  expect(
    Object.entries(TOFU_STACK_POLICIES)
      .filter(([, policy]) => policy.mode === "automatic")
      .map(([stack]) => stack)
      .sort(),
  ).toEqual([
    "arr",
    "cloudflare",
    "dockerhub",
    "github",
    "seaweedfs",
    "tailscale",
  ]);
  expect(
    Object.entries(TOFU_STACK_POLICIES)
      .filter(([, policy]) => policy.mode === "reviewed-plan")
      .map(([stack]) => stack)
      .sort(),
  ).toEqual([
    "anthropic",
    "anthropic-federation",
    "cloudflare-tokens",
    "discord",
    "openai",
  ]);
  expect(PLATFORM_POLICY.rootPrerequisites).toEqual([
    "tofu:seaweedfs",
    "tofu:tailscale",
    "tofu:arr",
  ]);
  expect(tofuStackPolicy("tailscale").prerequisites).toEqual([
    "tofu:seaweedfs",
  ]);
  expect(tofuStackPolicy("arr").prerequisites).toEqual(["tofu:tailscale"]);
  expect(tofuStackPolicy("cloudflare").prerequisites).toEqual(["root"]);
  expect(TofuStackSchema.safeParse("tailscale-delivery").success).toBe(false);
  expect(tofuStackPolicy("application-secrets").mode).toBe("validate-only");
  expect(TofuStackSchema.safeParse("unknown").success).toBe(false);
});
