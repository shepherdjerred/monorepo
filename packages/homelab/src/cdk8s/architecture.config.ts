import { defineArchitecture } from "@shepherdjerred/architecture";

export default defineArchitecture({
  boundaries: [
    {
      name: "versions-is-leaf",
      comment:
        "The version catalog loader is a leaf data module and must not depend on release policies, primitives, resource builders, charts, or verification layers.",
      from: "versions",
      to: [
        "release-configuration",
        "backup-policy",
        "cdk8s-types",
        "misc",
        "application-release-policy",
        "dockerhub-pull-secrets",
        "resources",
        "cdk8s-charts",
        "catalog",
        "fleet-policy",
        "platform-model",
        "testing",
      ],
    },
    {
      name: "release-configuration-is-leaf",
      comment:
        "Bootstrap release and transition configuration is a pure leaf module independent of versions, primitives, resource builders, charts, and verification layers.",
      from: "release-configuration",
      to: [
        "versions",
        "backup-policy",
        "cdk8s-types",
        "misc",
        "application-release-policy",
        "dockerhub-pull-secrets",
        "resources",
        "cdk8s-charts",
        "catalog",
        "fleet-policy",
        "platform-model",
        "testing",
      ],
    },
    {
      name: "backup-policy-is-leaf",
      comment:
        "PVC backup policy definitions stay a pure leaf layer below primitives, resource builders, charts, and verification layers.",
      from: "backup-policy",
      to: [
        "versions",
        "release-configuration",
        "cdk8s-types",
        "misc",
        "application-release-policy",
        "dockerhub-pull-secrets",
        "resources",
        "cdk8s-charts",
        "catalog",
        "fleet-policy",
        "platform-model",
        "testing",
      ],
      tests: "exempt",
    },
    {
      name: "cdk8s-types-is-leaf",
      comment:
        "Custom CRD type definitions stay a pure leaf layer below all other modules.",
      from: "cdk8s-types",
      to: [
        "versions",
        "release-configuration",
        "backup-policy",
        "misc",
        "application-release-policy",
        "dockerhub-pull-secrets",
        "resources",
        "cdk8s-charts",
        "catalog",
        "fleet-policy",
        "platform-model",
        "testing",
      ],
    },
    {
      name: "misc-stays-below-resources",
      comment:
        "Shared Kubernetes and CDK8s primitives stay below release policies, workload resource builders, charts, and verification layers.",
      from: "misc",
      to: [
        "application-release-policy",
        "dockerhub-pull-secrets",
        "resources",
        "cdk8s-charts",
        "catalog",
        "fleet-policy",
        "platform-model",
        "testing",
      ],
      tests: "exempt",
    },
    {
      name: "application-release-policy-stays-below-resources",
      comment:
        "Application release policy depends only on release configuration and shared primitives, staying below resource builders, charts, and verification layers.",
      from: "application-release-policy",
      to: [
        "dockerhub-pull-secrets",
        "resources",
        "cdk8s-charts",
        "catalog",
        "fleet-policy",
        "platform-model",
        "testing",
      ],
      tests: "exempt",
    },
    {
      name: "dockerhub-pull-secrets-stays-below-resources",
      comment:
        "Docker Hub pull-secret helpers depend only on shared primitives, staying below release policy, resource builders, charts, and verification layers.",
      from: "dockerhub-pull-secrets",
      to: [
        "application-release-policy",
        "resources",
        "cdk8s-charts",
        "catalog",
        "fleet-policy",
        "platform-model",
        "testing",
      ],
      tests: "exempt",
    },
    {
      name: "resources-stays-below-charts",
      comment:
        "Workload and platform resource builders stay below top-level chart composition and verification layers.",
      from: "resources",
      to: [
        "cdk8s-charts",
        "catalog",
        "fleet-policy",
        "platform-model",
        "testing",
      ],
      tests: "exempt",
    },
    {
      name: "cdk8s-charts-stays-below-verification",
      comment:
        "Chart composition modules stay independent of catalog extraction, fleet policy, platform model verification, and test harnesses.",
      from: "cdk8s-charts",
      to: ["catalog", "fleet-policy", "platform-model", "testing"],
      tests: "exempt",
    },
    {
      name: "catalog-stays-isolated-from-charts-and-policies",
      comment:
        "Service catalog extraction derives from resource metadata and release policy without depending on chart composition, fleet policy, platform model, or test harnesses.",
      from: "catalog",
      to: ["cdk8s-charts", "fleet-policy", "platform-model", "testing"],
    },
    {
      name: "fleet-policy-stays-isolated-from-builders-and-models",
      comment:
        "Fleet policy checks inspect synthesized manifests and shared primitives without depending on resource builders, charts, catalog extraction, or platform model.",
      from: "fleet-policy",
      to: ["resources", "cdk8s-charts", "catalog", "platform-model"],
    },
    {
      name: "platform-model-stays-isolated-from-builders-and-policies",
      comment:
        "Cross-plane platform model checks inspect synthesized manifests without depending on backup policy, CRD types, primitives, resource builders, charts, catalog, or fleet policy.",
      from: "platform-model",
      to: [
        "backup-policy",
        "cdk8s-types",
        "misc",
        "resources",
        "cdk8s-charts",
        "catalog",
        "fleet-policy",
      ],
      tests: "exempt",
    },
    {
      name: "testing-does-not-depend-on-verification-layers",
      comment:
        "Shared test and synthesis harnesses stay below catalog, fleet policy, and platform model verification layers.",
      from: "testing",
      to: ["catalog", "fleet-policy", "platform-model"],
    },
  ],
  owners: [
    {
      name: "app-is-an-entry-point",
      comment:
        "The CDK8s synthesis entry point. Importing it from inside the package would execute synthesis side effects or close a cycle.",
      module: "app",
    },
    {
      name: "setup-charts-is-for-app-and-testing",
      comment:
        "Top-level chart assembly root. Only src/app.ts, synthesis test harnesses, and tests may import it.",
      module: "setup-charts",
      allowedFrom: ["app", "testing"],
      tests: "exempt",
    },
    {
      name: "version-map-is-for-versions",
      comment:
        "Generated version map schema. Only src/versions.ts and tests may import it directly.",
      module: "version-map",
      allowedFrom: ["versions"],
      tests: "exempt",
    },
    {
      name: "ordinary-delivery-image-bindings-is-for-setup-charts",
      comment:
        "Final synthesis pass that binds first-party images. Only src/setup-charts.ts and tests may invoke it.",
      module: "ordinary-delivery-image-bindings",
      allowedFrom: ["setup-charts"],
      tests: "exempt",
    },
    {
      name: "scout-release-budgets-is-for-scout",
      comment:
        "Scout probe and sync timeout budgets belong only to resources/scout and tests.",
      module: "scout-release-budgets",
      allowedFrom: ["resources/scout"],
      tests: "exempt",
    },
    {
      name: "temporal-release-budgets-is-for-temporal",
      comment:
        "Temporal schema migration budgets belong only to resources/temporal and tests.",
      module: "temporal-release-budgets",
      allowedFrom: ["resources/temporal"],
      tests: "exempt",
    },
    {
      name: "argocd-application-readiness-is-an-entry-point",
      comment:
        "ArgoCD readiness evaluator invoked by release scripts and tests. Production synthesis modules must not import it.",
      module: "argocd-application-readiness",
      tests: "exempt",
    },
    {
      name: "github-tag-archive-is-an-entry-point",
      comment:
        "GitHub tag archive helper invoked by scripts and tests. Production synthesis modules must not import it.",
      module: "github-tag-archive",
      tests: "exempt",
    },
    {
      name: "testing-is-for-verification-and-tests",
      comment:
        "Synthesis and manifest test harnesses. Production synthesis modules must not ship them; only verification layers and tests may import them.",
      module: "testing",
      allowedFrom: [
        "fleet-policy",
        "platform-model",
        "temporal-test-resources",
      ],
      tests: "exempt",
    },
    {
      name: "scout-test-resources-is-for-testing",
      comment:
        "Scout chart test fixture builder. Only src/testing and tests may import it.",
      module: "scout-test-resources",
      allowedFrom: ["testing"],
      tests: "exempt",
    },
    {
      name: "temporal-test-resources-is-for-tests",
      comment:
        "Temporal chart test fixture builder. Production synthesis modules must not import it.",
      module: "temporal-test-resources",
      tests: "exempt",
    },
    {
      name: "argocd-script-support-is-for-tests",
      comment:
        "ArgoCD script test harness. Production synthesis modules must not import it.",
      module: "argocd-script-support",
      tests: "exempt",
    },
  ],
});
