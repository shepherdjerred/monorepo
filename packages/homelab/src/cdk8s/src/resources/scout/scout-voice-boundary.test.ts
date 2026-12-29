import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  findResource,
  scoutResources,
} from "@shepherdjerred/homelab/cdk8s/src/scout-test-resources.ts";

const EnvEntrySchema = z
  .object({
    name: z.string(),
    value: z.string().optional(),
    valueFrom: z.unknown().optional(),
  })
  .loose();

const DeploymentSpecSchema = z.object({
  template: z.object({
    spec: z.object({
      containers: z.array(
        z.object({
          env: z.array(EnvEntrySchema),
          volumeMounts: z.array(
            z.object({ name: z.string(), mountPath: z.string() }).loose(),
          ),
        }),
      ),
      volumes: z.array(
        z
          .object({
            name: z.string(),
            secret: z
              .object({
                secretName: z.string(),
                optional: z.boolean().optional(),
                items: z
                  .array(
                    z.object({ key: z.string(), path: z.string() }).loose(),
                  )
                  .optional(),
              })
              .optional(),
          })
          .loose(),
      ),
    }),
  }),
});

const VOICE_ENV_NAMES = [
  "VOICE_OPENAI_API_KEY",
  "VOICE_OPENAI_API_KEY_FILE",
  "VOICE_ASSETS_DIR",
  "VOICE_KWS_RUNTIME",
] as const;

const VOICE_RTP_EGRESS = {
  to: [
    {
      ipBlock: {
        cidr: "0.0.0.0/0",
        except: [
          "10.0.0.0/8",
          "172.16.0.0/12",
          "192.168.0.0/16",
          "100.64.0.0/10",
        ],
      },
    },
  ],
  ports: [
    { port: 19_294, endPort: 19_344, protocol: "UDP" },
    { port: 50_000, endPort: 65_535, protocol: "UDP" },
  ],
};

/** Hosted voice belongs to the dedicated gateway. */
function voiceWorkloadName(stage: "beta" | "prod"): string {
  return `scout-${stage}-scout-gateway`;
}

function voiceEgressPolicyName(): string {
  return "scout-gateway-netpol";
}

function egressRules(stage: "beta" | "prod"): unknown[] {
  const policy = findResource(
    scoutResources(stage),
    "NetworkPolicy",
    voiceEgressPolicyName(),
  );
  return z.object({ egress: z.array(z.unknown()) }).parse(policy.spec).egress;
}

function deploymentNamed(stage: "beta" | "prod", name: string) {
  return DeploymentSpecSchema.parse(
    findResource(scoutResources(stage), "Deployment", name).spec,
  );
}

function containerOf(
  deployment: z.infer<typeof DeploymentSpecSchema>,
  label: string,
) {
  const container = deployment.template.spec.containers[0];
  if (container === undefined) {
    throw new Error(`Expected a ${label} container`);
  }
  return container;
}

function backendDeployment(stage: "beta" | "prod") {
  return deploymentNamed(stage, `scout-${stage}-scout-backend`);
}

function voiceDeployment(stage: "beta" | "prod") {
  return deploymentNamed(stage, voiceWorkloadName(stage));
}

function voiceEnv(stage: "beta" | "prod") {
  return containerOf(voiceDeployment(stage), voiceWorkloadName(stage)).env;
}

describe("Hey Scout voice deployment boundary", () => {
  test("both stages place the shard on their gateway", () => {
    expect(voiceWorkloadName("beta")).toBe("scout-beta-scout-gateway");
    expect(voiceEgressPolicyName()).toBe("scout-gateway-netpol");

    expect(voiceWorkloadName("prod")).toBe("scout-prod-scout-gateway");
    expect(voiceEgressPolicyName()).toBe("scout-gateway-netpol");
  });

  test("beta carries the voice bootstrap surface without direct OpenAI keys", () => {
    const env = voiceEnv("beta");
    expect(env).toEqual(
      expect.arrayContaining([
        // Must match the Dockerfile's voice-models stage target; a mismatch
        // means the lazy load fails and `/scout join` reports it.
        expect.objectContaining({
          name: "VOICE_ASSETS_DIR",
          value: "/opt/scout/voice",
        }),
        expect.objectContaining({ name: "VOICE_KWS_RUNTIME", value: "auto" }),
      ]),
    );
  });

  // Activation belongs to the `voice_assistant_enabled` feature flag. A resurrected
  // env gate would silently take authority back from it.
  test("no environment sets an activation env gate", () => {
    for (const stage of ["beta", "prod"] as const) {
      expect(
        voiceEnv(stage).some(
          (entry) => entry.name === "VOICE_ASSISTANT_ENABLED",
        ),
      ).toBe(false);
    }
  });

  test("no Scout workload mounts legacy direct OpenAI keys or scout-openai", () => {
    for (const stage of ["beta", "prod"] as const) {
      const resources = scoutResources(stage);
      expect(
        resources.some(
          (resource) =>
            resource.kind === "OnePasswordItem" &&
            resource.metadata.name === "scout-openai",
        ),
      ).toBe(false);
      const deployments = resources.filter(
        (resource) => resource.kind === "Deployment",
      );
      expect(deployments.length).toBeGreaterThan(2);
      for (const resource of deployments) {
        const text = JSON.stringify(resource.spec);
        expect(text).not.toContain("scout-openai");
        expect(text).not.toContain("VOICE_OPENAI_API_KEY");
        expect(text).not.toContain('"OPENAI_API_KEY"');
      }
      const backendContainer = containerOf(
        backendDeployment(stage),
        `scout-${stage}-scout-backend`,
      );
      for (const name of ["VOICE_ASSETS_DIR", "VOICE_KWS_RUNTIME"]) {
        expect(backendContainer.env.some((entry) => entry.name === name)).toBe(
          false,
        );
      }
    }
  });

  test("the production gateway sets no voice variable", () => {
    const names = new Set(voiceEnv("prod").map((entry) => entry.name));
    for (const name of VOICE_ENV_NAMES) {
      expect(names.has(name)).toBe(false);
    }
  });

  // A blocked media path is invisible: the voice websocket rides TCP/443 and
  // connects fine, so `/scout join` succeeds and then simply carries no audio.
  // That failure mode reads as a broken wake word, so assert the egress rule
  // rather than rediscovering it in a live session.
  test("beta egress permits Discord voice RTP over UDP", () => {
    expect(egressRules("beta")).toEqual(
      expect.arrayContaining([VOICE_RTP_EGRESS]),
    );
  });

  test("production gets no UDP egress beyond DNS", () => {
    expect(egressRules("prod")).not.toEqual(
      expect.arrayContaining([VOICE_RTP_EGRESS]),
    );
  });
});
