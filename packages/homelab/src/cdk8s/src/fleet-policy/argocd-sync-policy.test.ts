import { beforeAll, describe, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { REPOSITORY_CHART_URLS } from "homelab/src/application-release-contract.ts";
import { setupCharts } from "@shepherdjerred/homelab/cdk8s/src/setup-charts.ts";

/**
 * Canonical ArgoCD Application `syncPolicy` profiles across the fleet.
 *
 * Every rendered Application falls into one of four classes:
 * - Operator-run data-layer Applications (`delivery-data`, `temporal-data`):
 *   must render no `syncPolicy` so Velero restores are never raced by auto-sync.
 * - First-party repository-chart Applications: Delivery / `release-root` owns
 *   sync, so `application-release-policy` forces `automated: { enabled: false }`
 *   (never `selfHeal: true`) and every app declares `CreateNamespace=true`.
 * - Upstream Helm Applications: ArgoCD reconciles upstream charts directly, so
 *   every app declares `CreateNamespace=true` and `automated: { enabled: true, selfHeal: true }`
 *   (preserving optional `prune: true`), with a bidirectional shrinking allowlist
 *   only for Wave 5 / in-flight coordinated namespaces.
 * - Git/Kustomize Applications (`cloudflare-operator`): `automated.enabled === true`;
 *   its Kustomize manifests create `cloudflare-operator-system` themselves.
 */

const AutomatedSyncPolicySchema = z.strictObject({
  enabled: z.boolean().optional(),
  prune: z.boolean().optional(),
  selfHeal: z.boolean().optional(),
  allowEmpty: z.boolean().optional(),
});

const RenderedApplicationSchema = z.looseObject({
  apiVersion: z.literal("argoproj.io/v1alpha1"),
  kind: z.literal("Application"),
  metadata: z.looseObject({
    name: z.string(),
  }),
  spec: z.looseObject({
    destination: z.looseObject({
      namespace: z.string(),
    }),
    source: z.looseObject({
      repoURL: z.string(),
      chart: z.string().optional(),
      path: z.string().optional(),
    }),
    syncPolicy: z
      .strictObject({
        automated: AutomatedSyncPolicySchema.optional(),
        syncOptions: z.array(z.string()).optional(),
      })
      .optional(),
  }),
});

type RenderedApplication = z.infer<typeof RenderedApplicationSchema>;

/** Operator-run data-layer Applications that must never carry `syncPolicy`. */
const OPERATOR_RUN_DATA_APPLICATIONS: ReadonlySet<string> = new Set([
  "delivery-data",
  "temporal-data",
]);

/**
 * Upstream Helm Applications whose `selfHeal: true` rollout is intentionally
 * deferred to isolated PRs (Wave 5 edge/GitOps namespaces and in-flight FM-901).
 * Checked bidirectionally: remove an entry as soon as its PR enables `selfHeal`.
 */
const UPSTREAM_HELM_SELF_HEAL_DEFERRED: ReadonlySet<string> = new Set([
  "argocd",
  "kueue",
  "tailscale",
]);

/** Git/Kustomize Applications whose own manifests create their namespace. */
const KUSTOMIZE_SELF_NAMESPACE_APPLICATIONS: ReadonlySet<string> = new Set([
  "cloudflare-operator",
]);

let applications: RenderedApplication[];

beforeAll(async () => {
  const app = new App({ outdir: ".test-synth-argocd-sync-policy" });
  await setupCharts(app);
  app.synthYaml();
  applications = app.charts
    .flatMap((chart) => z.array(z.unknown()).parse(chart.toJson()))
    .map((manifest) => RenderedApplicationSchema.safeParse(manifest))
    .filter((result) => result.success)
    .map((result) => result.data)
    .sort((left, right) =>
      left.metadata.name.localeCompare(right.metadata.name),
    );
});

function isRepositoryChart(application: RenderedApplication): boolean {
  const { chart, repoURL } = application.spec.source;
  return chart !== undefined && REPOSITORY_CHART_URLS.has(repoURL);
}

function isUpstreamHelm(application: RenderedApplication): boolean {
  const { chart, repoURL } = application.spec.source;
  return chart !== undefined && !REPOSITORY_CHART_URLS.has(repoURL);
}

describe("ArgoCD Application syncPolicy profiles", () => {
  test("never renders an empty automated: {} object", () => {
    const empty = applications
      .filter((application) => {
        const automated = application.spec.syncPolicy?.automated;
        return automated !== undefined && Object.keys(automated).length === 0;
      })
      .map((application) => application.metadata.name);
    expect(empty).toEqual([]);
  });

  test("operator-run data-layer Applications omit syncPolicy", () => {
    const found = applications.filter((application) =>
      OPERATOR_RUN_DATA_APPLICATIONS.has(application.metadata.name),
    );
    expect(
      found.map((application) => application.metadata.name).sort(),
    ).toEqual([...OPERATOR_RUN_DATA_APPLICATIONS].sort());
    const withSyncPolicy = found
      .filter((application) => application.spec.syncPolicy !== undefined)
      .map((application) => application.metadata.name);
    expect(withSyncPolicy).toEqual([]);
  });

  test("first-party repository-chart Applications stay Delivery-managed without selfHeal and set CreateNamespace=true", () => {
    const firstParty = applications.filter(
      (application) =>
        isRepositoryChart(application) &&
        !OPERATOR_RUN_DATA_APPLICATIONS.has(application.metadata.name),
    );
    expect(firstParty.length).toBeGreaterThan(0);

    const badAutomated = firstParty
      .filter((application) => {
        const automated = application.spec.syncPolicy?.automated;
        return (
          automated?.enabled !== false ||
          automated.selfHeal !== undefined ||
          automated.prune !== undefined
        );
      })
      .map(
        (application) =>
          `${application.metadata.name}: ${JSON.stringify(application.spec.syncPolicy?.automated)}`,
      );
    expect(badAutomated).toEqual([]);

    const missingCreateNamespace = firstParty
      .filter(
        (application) =>
          !(application.spec.syncPolicy?.syncOptions ?? []).includes(
            "CreateNamespace=true",
          ),
      )
      .map((application) => application.metadata.name);
    expect(missingCreateNamespace).toEqual([]);
  });

  test("upstream Helm Applications standardize CreateNamespace=true and selfHeal: true", () => {
    const upstreamHelm = applications.filter((application) =>
      isUpstreamHelm(application),
    );
    expect(upstreamHelm.length).toBeGreaterThan(0);

    const missingCreateNamespace = upstreamHelm
      .filter(
        (application) =>
          !(application.spec.syncPolicy?.syncOptions ?? []).includes(
            "CreateNamespace=true",
          ),
      )
      .map((application) => application.metadata.name);
    expect(missingCreateNamespace).toEqual([]);

    const disabledAutomated = upstreamHelm
      .filter(
        (application) =>
          application.spec.syncPolicy?.automated?.enabled !== true,
      )
      .map((application) => application.metadata.name);
    expect(disabledAutomated).toEqual([]);

    const missingSelfHeal = upstreamHelm
      .filter(
        (application) =>
          application.spec.syncPolicy?.automated?.selfHeal !== true,
      )
      .map((application) => application.metadata.name);

    const unexpectedMissing = missingSelfHeal.filter(
      (name) => !UPSTREAM_HELM_SELF_HEAL_DEFERRED.has(name),
    );
    const staleDeferred = [...UPSTREAM_HELM_SELF_HEAL_DEFERRED]
      .filter((name) => !missingSelfHeal.includes(name))
      .sort();

    expect(unexpectedMissing).toEqual([]);
    expect(staleDeferred).toEqual([]);
  });

  test("Git/Kustomize Applications keep automated sync enabled", () => {
    const gitKustomize = applications.filter(
      (application) =>
        application.spec.source.chart === undefined &&
        application.spec.source.path !== undefined,
    );
    expect(
      gitKustomize.map((application) => application.metadata.name).sort(),
    ).toEqual([...KUSTOMIZE_SELF_NAMESPACE_APPLICATIONS].sort());
    const disabled = gitKustomize
      .filter(
        (application) =>
          application.spec.syncPolicy?.automated?.enabled !== true,
      )
      .map((application) => application.metadata.name);
    expect(disabled).toEqual([]);
  });
});
