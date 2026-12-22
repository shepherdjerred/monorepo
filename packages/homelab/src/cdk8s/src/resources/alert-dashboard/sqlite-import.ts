import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, type Deployment, EnvValue, Volume } from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { ZfsNvmeVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import type { FirstPartyInitContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";

const LEGACY_DATA_PATH = "/data";
const LEGACY_SQLITE_PATH = `${LEGACY_DATA_PATH}/alert-dashboard.db`;
const LEGACY_TRACES_INDEX_PATH = `${LEGACY_DATA_PATH}/llm-traces-index.db`;

/** Builds one Prisma `migrate deploy` init container for a Hub database module. */
export function prismaMigrateContainer(options: {
  readonly image: string;
  readonly name: string;
  readonly packageDir: string;
  readonly env: Record<string, EnvValue>;
}): FirstPartyInitContainer {
  return {
    name: options.name,
    image: options.image,
    command: ["/bin/sh", "-c"],
    args: [
      `cd /app/packages/${options.packageDir} && bunx --no-install prisma migrate deploy`,
    ],
    resources: {
      cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
      memory: { request: Size.mebibytes(64), limit: Size.mebibytes(256) },
    },
    securityContext: restrictedContainer(1000),
    envVariables: { ...options.env, HOME: EnvValue.fromValue("/tmp") },
  };
}

/**
 * One-shot read-only SQLite -> PostgreSQL cutover importer and parity verifier.
 * Runs after `prisma-migrate` while the Recreate strategy holds the legacy PVC
 * quiescent. Exits early once PostgreSQL holds the verified cutover marker.
 */
export function sqliteImportContainer(
  image: string,
  hubEnv: Record<string, EnvValue>,
): FirstPartyInitContainer {
  return {
    name: "sqlite-import",
    image,
    command: ["/bin/sh", "-c"],
    args: [
      "cd /app/packages/alert-dashboard && bun src/infrastructure/migration/sqlite-import.ts",
    ],
    resources: {
      cpu: { request: Cpu.millis(100), limit: Cpu.millis(2000) },
      memory: { request: Size.mebibytes(256), limit: Size.gibibytes(2) },
    },
    securityContext: restrictedContainer(1000),
    envVariables: {
      ...hubEnv,
      LEGACY_SQLITE_PATH: EnvValue.fromValue(LEGACY_SQLITE_PATH),
      LEGACY_TRACES_INDEX_PATH: EnvValue.fromValue(LEGACY_TRACES_INDEX_PATH),
      HOME: EnvValue.fromValue("/tmp"),
    },
  };
}

/**
 * Retains the legacy SQLite PVC read-only for the one-shot cutover importer
 * during step 1; step 2 removes the PVC after live parity and Velero backup
 * verification pass.
 */
export function attachLegacySqliteVolume(
  chart: Chart,
  deployment: Deployment,
): void {
  const legacySqliteVolume = new ZfsNvmeVolume(chart, "alert-dashboard-data", {
    storage: Size.gibibytes(64),
  });
  const sqliteSourceVolume = Volume.fromPersistentVolumeClaim(
    chart,
    "alert-dashboard-data-volume",
    legacySqliteVolume.claim,
  );
  const sqliteImport = deployment.initContainers.find(
    (container) => container.name === "sqlite-import",
  );
  if (sqliteImport === undefined) {
    throw new Error(
      "Expected sqlite-import init container on alert-dashboard Deployment",
    );
  }
  sqliteImport.mount(LEGACY_DATA_PATH, sqliteSourceVolume, { readOnly: true });
}
