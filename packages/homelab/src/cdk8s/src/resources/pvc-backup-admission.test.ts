import { App, Chart } from "cdk8s";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { PVC_BACKUP_POLICY } from "@shepherdjerred/homelab/cdk8s/src/backup-policy/pvc-backup-policy.ts";
import {
  EPHEMERAL_CI_WORKSPACE_STORAGE_CLASSES,
  createPvcBackupAdmissionPolicies,
} from "./pvc-backup-admission.ts";
import { createWoodpeckerAgent } from "./woodpecker/agent.ts";
import { renderAdmissionPolicies } from "./woodpecker/admission-policy-test-support.ts";
import { createWorkspaceRoutePolicy } from "./woodpecker/workspace-route.ts";

const ValidatingPolicySchema = z.object({
  kind: z.literal("ValidatingAdmissionPolicy"),
  metadata: z.object({
    name: z.literal("pvc-backup-policy.sjer.red"),
  }),
  spec: z.object({
    variables: z.array(
      z.object({
        name: z.string(),
        expression: z.string(),
      }),
    ),
    validations: z.array(
      z.object({
        expression: z.string(),
        message: z.string(),
        reason: z.string(),
      }),
    ),
  }),
});

const EXPECTED_EXPLICIT_LABELS_EXPRESSION =
  "has(object.metadata.labels) && 'velero.io/backup' in object.metadata.labels && 'velero.io/exclude-from-backup' in object.metadata.labels && ((object.metadata.labels['velero.io/backup'] == 'enabled' && object.metadata.labels['velero.io/exclude-from-backup'] == 'false') || (object.metadata.labels['velero.io/backup'] == 'disabled' && object.metadata.labels['velero.io/exclude-from-backup'] == 'true'))";

function synthValidatingPolicy() {
  const app = new App();
  createPvcBackupAdmissionPolicies(new Chart(app, "pvc-backup-admission"));
  const policy = parseAllDocuments(app.synthYaml())
    .map((document) => ValidatingPolicySchema.safeParse(document.toJS()))
    .find((parsed) => parsed.success);
  if (policy?.success !== true) {
    throw new Error("pvc-backup-policy.sjer.red was not synthesized");
  }
  return policy.data;
}

type SimulatedPvc = {
  namespace: string;
  name: string;
  storageClassName?: string;
  labels?: Record<string, string>;
};

function hasEnabledBackupPair(
  labels: Record<string, string> | undefined,
): boolean {
  return (
    labels?.["velero.io/backup"] === "enabled" &&
    labels["velero.io/exclude-from-backup"] === "false"
  );
}

function hasDisabledBackupPair(
  labels: Record<string, string> | undefined,
): boolean {
  return (
    labels?.["velero.io/backup"] === "disabled" &&
    labels["velero.io/exclude-from-backup"] === "true"
  );
}

const ciWorkspaceClasses: ReadonlySet<string> = new Set(
  EPHEMERAL_CI_WORKSPACE_STORAGE_CLASSES,
);

function isEphemeralClassExcluded(pvc: SimulatedPvc): boolean {
  const isCiWorkspace =
    pvc.namespace === "woodpecker-ci" &&
    pvc.storageClassName !== undefined &&
    ciWorkspaceClasses.has(pvc.storageClassName);
  const isMcCapture =
    pvc.namespace === "minecraft-tsmc" &&
    pvc.name.startsWith("mc-capture-") &&
    pvc.storageClassName === "mc-capture";
  return isCiWorkspace || isMcCapture;
}

function evaluateAdmission(pvc: SimulatedPvc): {
  allowed: boolean;
  failedReasons: string[];
} {
  const policyEntry = PVC_BACKUP_POLICY.find(
    (entry) => entry.namespace === pvc.namespace && entry.name === pvc.name,
  );
  const included = policyEntry?.backup === "enabled";
  const excluded =
    policyEntry?.backup === "disabled" || isEphemeralClassExcluded(pvc);
  const enabledPair = hasEnabledBackupPair(pvc.labels);
  const disabledPair = hasDisabledBackupPair(pvc.labels);
  const explicitLabels = enabledPair || disabledPair;

  const failedReasons: string[] = [];
  if (!excluded && pvc.namespace === "media-restore-68b9fb7f")
    failedReasons.push("outside-restore");
  if (!(included || excluded || explicitLabels)) {
    failedReasons.push("unclassified");
  }
  if (included && !enabledPair) {
    failedReasons.push("included-mismatch");
  }
  if (excluded && !disabledPair) {
    failedReasons.push("excluded-mismatch");
  }
  return { allowed: failedReasons.length === 0, failedReasons };
}

describe("PVC backup admission policy (AI-494)", () => {
  it("limits the restore namespace to classified copies while permitting explicit Velero label pairs elsewhere", () => {
    const policy = synthValidatingPolicy();
    expect(policy.spec.variables).toContainEqual({
      name: "explicitLabels",
      expression: EXPECTED_EXPLICIT_LABELS_EXPRESSION,
    });
    expect(policy.spec.validations).toEqual([
      {
        expression:
          "object.metadata.namespace != 'media-restore-68b9fb7f' || variables.excluded",
        message:
          "Only classified Media recovery copies are permitted in the restore namespace",
        reason: "Forbidden",
      },
      {
        expression:
          "variables.included || variables.excluded || variables.explicitLabels",
        message:
          "PVC is absent from the explicit backup policy; classify it before creation or update",
        reason: "Forbidden",
      },
      {
        expression:
          "!variables.included || (object.metadata.labels['velero.io/backup'] == 'enabled' && object.metadata.labels['velero.io/exclude-from-backup'] == 'false')",
        message: "Included PVC must have the enabled Velero backup label pair",
        reason: "Invalid",
      },
      {
        expression:
          "!variables.excluded || (object.metadata.labels['velero.io/backup'] == 'disabled' && object.metadata.labels['velero.io/exclude-from-backup'] == 'true')",
        message: "Excluded PVC must have the disabled Velero backup label pair",
        reason: "Invalid",
      },
    ]);
  });

  it.each([
    "plex-pvc",
    "qbittorrent-pvc",
    "streambot-state-pvc",
    "plex-tv-hdd-pvc",
  ])("denies the unrelated %s even if it has valid Velero labels", (name) => {
    expect(
      evaluateAdmission({
        namespace: "media-restore-68b9fb7f",
        name,
        labels: {
          "velero.io/backup": "enabled",
          "velero.io/exclude-from-backup": "false",
        },
      }),
    ).toEqual({ allowed: false, failedReasons: ["outside-restore"] });
  });

  it("admits a newly introduced PVC before cluster-admission syncs when it carries a valid explicit Velero label pair", () => {
    expect(
      evaluateAdmission({
        namespace: "woodpecker-ci",
        name: "woodpecker-mise-installs-new",
        labels: {
          "velero.io/backup": "enabled",
          "velero.io/exclude-from-backup": "false",
        },
      }),
    ).toEqual({ allowed: true, failedReasons: [] });

    expect(
      evaluateAdmission({
        namespace: "woodpecker-ci",
        name: "woodpecker-mise-installs-new",
        labels: {
          "velero.io/backup": "disabled",
          "velero.io/exclude-from-backup": "true",
        },
      }),
    ).toEqual({ allowed: true, failedReasons: [] });
  });

  const unlistedDeniedCases: {
    caseName: string;
    labels?: Record<string, string>;
  }[] = [
    { caseName: "missing metadata.labels" },
    { caseName: "empty labels", labels: {} },
    {
      caseName: "missing exclude-from-backup",
      labels: { "velero.io/backup": "enabled" },
    },
    {
      caseName: "missing backup",
      labels: { "velero.io/exclude-from-backup": "true" },
    },
    {
      caseName: "contradictory enabled + true",
      labels: {
        "velero.io/backup": "enabled",
        "velero.io/exclude-from-backup": "true",
      },
    },
    {
      caseName: "contradictory disabled + false",
      labels: {
        "velero.io/backup": "disabled",
        "velero.io/exclude-from-backup": "false",
      },
    },
    {
      caseName: "invalid enum values",
      labels: {
        "velero.io/backup": "true",
        "velero.io/exclude-from-backup": "disabled",
      },
    },
  ];

  it.each(unlistedDeniedCases)(
    "denies an unlisted PVC with $caseName",
    ({ labels }) => {
      const decision = evaluateAdmission({
        namespace: "unlisted-ns",
        name: "unlisted-claim",
        ...(labels === undefined ? {} : { labels }),
      });
      expect(decision).toEqual({
        allowed: false,
        failedReasons: ["unclassified"],
      });
    },
  );

  it("denies allowlisted PVCs whose explicit labels contradict their catalog disposition", () => {
    const includedEntry = PVC_BACKUP_POLICY.find(
      (entry) => entry.backup === "enabled",
    );
    const excludedEntry = PVC_BACKUP_POLICY.find(
      (entry) => entry.backup === "disabled",
    );
    if (includedEntry === undefined || excludedEntry === undefined) {
      throw new Error("Expected both enabled and disabled PVC policy entries");
    }

    expect(
      evaluateAdmission({
        namespace: includedEntry.namespace,
        name: includedEntry.name,
        labels: {
          "velero.io/backup": "disabled",
          "velero.io/exclude-from-backup": "true",
        },
      }),
    ).toEqual({
      allowed: false,
      failedReasons: ["included-mismatch"],
    });

    expect(
      evaluateAdmission({
        namespace: excludedEntry.namespace,
        name: excludedEntry.name,
        labels: {
          "velero.io/backup": "enabled",
          "velero.io/exclude-from-backup": "false",
        },
      }),
    ).toEqual({
      allowed: false,
      failedReasons: ["excluded-mismatch"],
    });
  });
});

const AgentDeploymentSchema = z.object({
  kind: z.literal("Deployment"),
  spec: z.object({
    template: z.object({
      spec: z.object({
        containers: z.array(
          z
            .object({
              env: z.array(z.object({ name: z.string() }).loose()).optional(),
            })
            .loose(),
        ),
      }),
    }),
  }),
});

/** Every storage class a rendered Woodpecker agent creates workspace claims on. */
function agentWorkspaceClasses(): string[] {
  const chart = new Chart(new App(), "woodpecker", {
    disableResourceNameHashes: true,
  });
  createWoodpeckerAgent(chart);
  return chart.toJson().flatMap((object) => {
    const parsed = AgentDeploymentSchema.safeParse(object);
    if (!parsed.success) return [];
    return parsed.data.spec.template.spec.containers.flatMap((container) =>
      (container.env ?? []).flatMap((entry) => {
        const value = z
          .object({
            name: z.literal("WOODPECKER_BACKEND_K8S_STORAGE_CLASS"),
            value: z.string(),
          })
          .safeParse(entry);
        return value.success ? [value.data.value] : [];
      }),
    );
  });
}

/** Every class the rendered workspace route matches a claim on or moves it to. */
function routedWorkspaceClasses(): string[] {
  const cel = JSON.stringify(
    renderAdmissionPolicies(createWorkspaceRoutePolicy),
  );
  return [
    ...cel.matchAll(/storageClassName == '([^']+)'/gu),
    ...cel.matchAll(/path: '\/spec\/storageClassName', value: '([^']+)'/gu),
  ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

describe("Woodpecker workspace claims", () => {
  it("classifies a Woodpecker-named claim on every class an agent or the workspace route uses as disposable", () => {
    const agentClasses = agentWorkspaceClasses();
    const routedClasses = routedWorkspaceClasses();
    expect(agentClasses).toContain("ci-workspace");
    expect(routedClasses).toEqual(
      expect.arrayContaining(["ci-workspace-ram", "ci-workspace"]),
    );
    const policy = synthValidatingPolicy();
    const excluded = policy.spec.variables.find(
      (variable) => variable.name === "excluded",
    )?.expression;
    for (const storageClass of new Set([...agentClasses, ...routedClasses])) {
      expect(EPHEMERAL_CI_WORKSPACE_STORAGE_CLASSES).toContain(storageClass);
      expect(excluded).toContain(`"${storageClass}"`);
      // Before the excluded mutation labels it, and after.
      const claim = {
        namespace: "woodpecker-ci",
        name: "wp-01kbxyz7ram0000000000000-0-default",
        storageClassName: storageClass,
      };
      expect(evaluateAdmission(claim)).toEqual({
        allowed: false,
        failedReasons: ["excluded-mismatch"],
      });
      expect(
        evaluateAdmission({
          ...claim,
          labels: {
            "velero.io/backup": "disabled",
            "velero.io/exclude-from-backup": "true",
          },
        }),
      ).toEqual({ allowed: true, failedReasons: [] });
    }
    expect(excluded).toContain(
      `object.metadata.namespace == 'woodpecker-ci' && has(object.spec.storageClassName) && object.spec.storageClassName in ["ci-workspace", "ci-workspace-ram"]`,
    );
  });

  it("does not exempt a workspace class outside the CI namespace", () => {
    expect(
      evaluateAdmission({
        namespace: "default",
        name: "wp-01kbxyz7ram0000000000000-0-default",
        storageClassName: "ci-workspace-ram",
      }),
    ).toEqual({ allowed: false, failedReasons: ["unclassified"] });
  });
});
