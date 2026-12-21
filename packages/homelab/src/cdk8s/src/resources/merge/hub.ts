import { Size, type Chart } from "cdk8s";
import { Cpu, EnvValue } from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { singleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import type { FirstPartyInitContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import { experimentsHubConfig } from "@shepherdjerred/homelab/cdk8s/src/resources/experiments/index.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { mergeWorkerAuth } from "./release.ts";
import type { MergeRelease } from "@shepherdjerred/ops-model/merge-release.ts";
import { producerTokens } from "./producers.ts";

export function hubMergeResources(chart: Chart, release: MergeRelease) {
  if (release.stage === "prepared") return { env: {}, init: [], egress: [] };
  if (!experimentsHubConfig.active)
    throw new Error("Merge requires Hub's operator identity observer");
  const database = singleAppDatabase(chart, {
    app: "merge",
    envPrefix: "MERGE_",
    provision: true,
    userFlags: [],
  });
  database.createClusterIngressPolicy(
    "merge-pg-netpol",
    { app: "alert-dashboard" },
    { name: "merge-pg-netpol" },
  );
  const migration: FirstPartyInitContainer = {
    name: "merge-migrate",
    image: firstPartyImageRecipe("alert-dashboard"),
    command: [
      "bun",
      "run",
      "--cwd",
      "/app/packages/alert-dashboard",
      "migrate:merge",
    ],
    resources: {
      cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
      memory: { request: Size.mebibytes(64), limit: Size.mebibytes(256) },
    },
    securityContext: restrictedContainer(1000),
    envVariables: { ...database.env, HOME: EnvValue.fromValue("/tmp") },
  };
  return {
    env: {
      ...database.env,
      ...mergeWorkerAuth(chart, release),
      ...producerTokens(chart, release),
    },
    init: [migration],
    egress: [database.egress],
  };
}
