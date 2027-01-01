import { App, Chart } from "cdk8s";
import { describe, expect, it } from "vitest";
import {
  NVME_STORAGE_CLASS,
  NVME_STORAGE_CLASS_LZ4,
} from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import { createGrafanaPostgreSQLDatabase } from "./grafana-db.ts";
import { createScoutPostgreSQLDatabase } from "./scout-db.ts";
import {
  createSingleAppPostgreSQL,
  GRANDFATHERED_ZFS_SSD_POSTGRES_APPS,
} from "@shepherdjerred/homelab/cdk8s/src/misc/postgres/single-app-postgresql.ts";
import { createTemporalPostgreSQLDatabase } from "./temporal-db.ts";
import { createWoodpeckerPostgreSQLDatabase } from "./woodpecker-db.ts";
import { ZFS_WAL_PARAMETERS } from "@shepherdjerred/homelab/cdk8s/src/misc/postgres/zfs-wal-parameters.ts";

function clusterOf(create: (chart: Chart) => unknown) {
  const chart = new Chart(new App(), "postgres", { namespace: "test" });
  create(chart);
  return chart.toJson().find((object) => object.kind === "postgresql");
}

function parametersOf(create: (chart: Chart) => unknown): unknown {
  return clusterOf(create)?.spec?.postgresql?.parameters;
}

describe("ZFS WAL settings on every Zalando cluster", () => {
  it.each([
    [
      "single-app",
      (chart: Chart) =>
        createSingleAppPostgreSQL(chart, { app: "example", userFlags: [] }),
      "4GB",
    ],
    ["temporal", createTemporalPostgreSQLDatabase, "8GB"],
    [
      "scout",
      (chart: Chart) => createScoutPostgreSQLDatabase(chart, "prod"),
      "4GB",
    ],
    ["woodpecker", createWoodpeckerPostgreSQLDatabase, "4GB"],
    ["grafana", createGrafanaPostgreSQLDatabase, "4GB"],
  ] as const)("%s applies the shared set", (_name, create, maxWalSize) => {
    expect(parametersOf(create)).toMatchObject({
      ...ZFS_WAL_PARAMETERS,
      full_page_writes: "off",
      wal_init_zero: "off",
      wal_recycle: "off",
      wal_compression: "lz4",
      checkpoint_timeout: "15min",
      max_wal_size: maxWalSize,
    });
  });

  it("gives temporal-postgresql 1GB shared_buffers and 3Gi memory headroom", () => {
    const cluster = clusterOf(createTemporalPostgreSQLDatabase);
    expect(cluster?.spec?.postgresql?.parameters).toMatchObject({
      shared_buffers: "1GB",
      effective_cache_size: "3GB",
    });
    expect(cluster?.spec?.resources).toMatchObject({
      requests: { memory: "1536Mi" },
      limits: { memory: "3Gi" },
    });
  });

  it("defaults single-app and Scout PostgreSQL memory limits to 1Gi while preserving overrides", () => {
    const defaultSingleApp = clusterOf((chart) =>
      createSingleAppPostgreSQL(chart, { app: "example", userFlags: [] }),
    );
    expect(defaultSingleApp?.spec?.resources).toEqual({
      requests: { cpu: "50m", memory: "256Mi" },
      limits: { cpu: "500m", memory: "1Gi" },
    });

    const overriddenSingleApp = clusterOf((chart) =>
      createSingleAppPostgreSQL(chart, {
        app: "heavy",
        userFlags: [],
        resources: { limits: { memory: "2Gi" } },
      }),
    );
    expect(overriddenSingleApp?.spec?.resources).toMatchObject({
      limits: { cpu: "500m", memory: "2Gi" },
    });

    for (const stage of ["beta", "prod"] as const) {
      const scoutCluster = clusterOf((chart) =>
        createScoutPostgreSQLDatabase(chart, stage),
      );
      expect(scoutCluster?.spec?.resources, stage).toEqual({
        requests: { cpu: "50m", memory: "288Mi" },
        limits: { cpu: "500m", memory: "1Gi" },
      });
    }
  });
});

describe("single-app PostgreSQL volume size", () => {
  it.each([
    ["the 32Gi default", {}, "32Gi"],
    ["a larger size for one app", { volumeSize: "96Gi" }, "96Gi"],
  ] as const)("renders %s", (_name, options, size) => {
    const cluster = clusterOf((chart) =>
      createSingleAppPostgreSQL(chart, {
        app: "example",
        userFlags: [],
        ...options,
      }),
    );
    expect(cluster?.spec?.volume?.size).toBe(size);
  });
});

describe("single-app PostgreSQL storageClass", () => {
  it.each(["flags", "new-service"])(
    "provisions %s on compressed zfs-ssd-lz4 by default",
    (app) => {
      const cluster = clusterOf((chart) =>
        createSingleAppPostgreSQL(chart, { app, userFlags: [] }),
      );
      expect(cluster?.spec?.volume?.storageClass).toBe(NVME_STORAGE_CLASS_LZ4);
    },
  );

  it.each([...GRANDFATHERED_ZFS_SSD_POSTGRES_APPS])(
    "preserves immutable zfs-ssd storageClass for live cluster %s",
    (app) => {
      const cluster = clusterOf((chart) =>
        createSingleAppPostgreSQL(chart, { app, userFlags: [] }),
      );
      expect(cluster?.spec?.volume?.storageClass).toBe(NVME_STORAGE_CLASS);
    },
  );
});
