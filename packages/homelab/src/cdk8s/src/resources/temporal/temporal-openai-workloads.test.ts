import { App, Chart } from "cdk8s";
import { Deployment, Secret } from "cdk8s-plus-31";
import { parseAllDocuments } from "yaml";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  findTemporalResource,
  synthesizeTemporalResources,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";
import { ContainerEnvSchema } from "@shepherdjerred/homelab/cdk8s/src/testing/container-env-schema.ts";
import { temporalWorkloadOpenAiEnv } from "./workers/openai-workload-env.ts";

const DeploymentSpec = z.object({
  template: z.object({
    spec: z.object({
      containers: z.tuple([z.object({ env: ContainerEnvSchema })]),
    }),
  }),
});

test("Temporal workers receive only their assigned workload credentials", () => {
  const resources = synthesizeTemporalResources(
    ".test-synth-temporal-openai-workloads",
  );
  const assignments = {
    infra: ["RENOVATE_ENRICHMENT", "HOMELAB_AUDIT"],
    repo: ["DEPS_SUMMARY", "LINK_ROT_REMEDIATION", "MAIN_VULN_REMEDIATION"],
    scout: ["SCOUT_QUEUE_WINDOWS", "SCOUT_SEASON_REFRESH"],
    promotion: ["REDDIT_OUTREACH", "STORM_PROMOTION"],
    "renovate-proposal": ["RENOVATE_PROPOSAL"],
    agent: ["AGENT_TASK"],
    "glitter-context": ["GLITTER_CONTEXT"],
    "discord-archive": [],
    billing: [],
  };
  for (const [role, workloads] of Object.entries(assignments)) {
    const { spec } = findTemporalResource(
      resources,
      "Deployment",
      `temporal-temporal-${role}-worker`,
    );
    const [container] = DeploymentSpec.parse(spec).template.spec.containers;
    const credentials = container.env.filter((entry) =>
      entry.name.startsWith("OPENAI_API_KEY_"),
    );
    expect(credentials, role).toEqual(
      workloads.map((workload) => {
        const name = `OPENAI_API_KEY_${workload}`;
        return {
          name,
          valueFrom: {
            secretKeyRef: {
              name: "temporal-temporal-worker-1p",
              key: workload === "AGENT_TASK" ? "OPENAI_API_KEY" : name,
            },
          },
        };
      }),
    );
    const federation = container.env.filter(
      (entry) =>
        entry.name.startsWith("ANTHROPIC_") &&
        entry.name !== "ANTHROPIC_ADMIN_API_KEY",
    );
    if (role === "scout") {
      expect(spec).toMatchObject({
        template: {
          spec: {
            serviceAccountName: "temporal-scout-worker",
            automountServiceAccountToken: false,
          },
        },
      });
      expect(federation).toEqual([
        ...[
          "ANTHROPIC_ORGANIZATION_ID",
          "ANTHROPIC_FEDERATION_RULE_ID",
          "ANTHROPIC_SERVICE_ACCOUNT_ID",
          "ANTHROPIC_WORKSPACE_ID",
        ].map((name) => ({
          name,
          valueFrom: {
            secretKeyRef: {
              name: "llm-anthropic-federation-temporal-scout-worker",
              key: name,
            },
          },
        })),
        {
          name: "ANTHROPIC_IDENTITY_TOKEN_FILE",
          value: "/var/run/secrets/anthropic.com/token",
        },
      ]);
    } else {
      expect(federation, role).toEqual([]);
    }
  }
  const identity = findTemporalResource(
    resources,
    "OnePasswordItem",
    "llm-anthropic-federation-temporal-scout-worker",
  );
  expect(identity.spec).toMatchObject({
    itemPath:
      "vaults/v64ocnykdqju4ui6j6pua56xw4/items/llm-anthropic-federation-temporal-scout-worker",
  });
});

test("cutting over Renovate enrichment and Reddit requires both dedicated fields", () => {
  const app = new App();
  const chart = new Chart(app, "test");
  const secret = Secret.fromSecretName(chart, "temporal", "temporal-worker");
  new Deployment(chart, "worker", {
    containers: [
      {
        image: "fixture",
        envVariables: temporalWorkloadOpenAiEnv(
          secret,
          ["renovate-enrichment", "reddit-outreach", "homelab-audit"],
          ["renovate-enrichment", "reddit-outreach"],
        ),
      },
    ],
  });
  const manifests = parseAllDocuments(app.synthYaml()).map(
    (doc) => doc.toJSON() as unknown,
  );
  const { spec } = z.object({ spec: DeploymentSpec }).parse(manifests[0]);
  const [container] = spec.template.spec.containers;
  expect(container.env).toEqual([
    {
      name: "OPENAI_API_KEY_RENOVATE_ENRICHMENT",
      valueFrom: {
        secretKeyRef: {
          name: "temporal-worker",
          key: "OPENAI_API_KEY_RENOVATE_ENRICHMENT",
        },
      },
    },
    {
      name: "OPENAI_API_KEY_REDDIT_OUTREACH",
      valueFrom: {
        secretKeyRef: {
          name: "temporal-worker",
          key: "OPENAI_API_KEY_REDDIT_OUTREACH",
        },
      },
    },
    {
      name: "OPENAI_API_KEY_HOMELAB_AUDIT",
      valueFrom: {
        secretKeyRef: { name: "temporal-worker", key: "OPENAI_API_KEY" },
      },
    },
  ]);
});
