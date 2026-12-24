import { App, Chart } from "cdk8s";
import { Secret, ServiceAccount } from "cdk8s-plus-31";
import { parseAllDocuments } from "yaml";
import { z } from "zod/v4";
import { describe, expect, it } from "vitest";
import { createTemporalPromotionWorker } from "./workers/promotion-worker.ts";
import { createTemporalAgentWorker } from "./workers/agent-worker.ts";
import { BROWSER_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { createBrowserNetworkPolicies } from "@shepherdjerred/homelab/cdk8s/src/resources/browser/network-policy.ts";
import promotionPolicy from "homelab/src/talos/seccomp/promotion-policy.json" with { type: "json" };

const SeccompProfileSchema = z.object({
  type: z.enum(["RuntimeDefault", "Localhost"]),
  localhostProfile: z.string().optional(),
});
const SecurityContextSchema = z.object({
  runAsUser: z.number(),
  runAsGroup: z.number(),
  runAsNonRoot: z.boolean(),
  privileged: z.boolean(),
  allowPrivilegeEscalation: z.boolean(),
  readOnlyRootFilesystem: z.boolean(),
  capabilities: z.object({
    add: z.array(z.string()),
    drop: z.array(z.string()),
  }),
  seccompProfile: SeccompProfileSchema.optional(),
});

const NetworkPolicySchema = z.object({
  kind: z.literal("NetworkPolicy"),
  metadata: z.object({ name: z.literal("temporal-promotion-worker-netpol") }),
  spec: z.object({ egress: z.array(z.unknown()) }),
});

const DeploymentSchema = z.object({
  kind: z.literal("Deployment"),
  metadata: z.object({ name: z.string() }),
  spec: z.object({
    template: z.object({
      spec: z.object({
        automountServiceAccountToken: z.boolean(),
        terminationGracePeriodSeconds: z.number(),
        serviceAccountName: z.string(),
        securityContext: z
          .object({
            fsGroup: z.number().optional(),
            seccompProfile: SeccompProfileSchema.optional(),
          })
          .optional(),
        volumes: z.array(z.looseObject({ name: z.string() })),
        containers: z.array(
          z.object({
            env: z.array(
              z.object({
                name: z.string(),
                value: z.string().optional(),
                valueFrom: z.unknown().optional(),
              }),
            ),
            name: z.string(),
            securityContext: SecurityContextSchema,
            volumeMounts: z.array(
              z.object({
                name: z.string(),
                mountPath: z.string(),
                readOnly: z.boolean().optional(),
              }),
            ),
          }),
        ),
        initContainers: z.array(
          z.object({
            name: z.string(),
            args: z.array(z.string()),
            securityContext: SecurityContextSchema,
            volumeMounts: z.array(
              z.object({ name: z.string(), mountPath: z.string() }),
            ),
          }),
        ),
      }),
    }),
  }),
});

describe("promotion worker sandbox isolation", () => {
  it("opts only the promotion main container into the installed profile and preserves both workers' isolation", () => {
    const app = new App();
    const chart = new Chart(app, "temporal", {
      namespace: "temporal",
      disableResourceNameHashes: true,
    });
    createTemporalPromotionWorker(chart, {
      serverServiceName: "temporal-server",
      temporalSecret: Secret.fromSecretName(
        chart,
        "test-secret",
        "temporal-worker",
      ),
    });
    createTemporalAgentWorker(chart, {
      serviceAccount: new ServiceAccount(
        chart,
        "normal-agent-test-service-account",
        {
          metadata: { name: "temporal-agent-worker" },
        },
      ),
      envVariables: {},
    });
    const deployments = parseAllDocuments(app.synthYaml()).flatMap(
      (document) => {
        const parsed = DeploymentSchema.safeParse(document.toJSON());
        return parsed.success ? [parsed.data] : [];
      },
    );
    expect(deployments).toHaveLength(2);
    for (const role of ["promotion", "agent"] as const) {
      const deployment = deployments.find(
        (candidate) =>
          candidate.metadata.name === `temporal-temporal-${role}-worker`,
      );
      if (deployment === undefined)
        throw new Error(`Missing ${role} deployment`);
      const pod = deployment.spec.template.spec;
      expect(pod.terminationGracePeriodSeconds).toBe(
        { promotion: 1080, agent: 30 }[role],
      );
      expect(pod.containers).toHaveLength(1);
      expect(pod.initContainers).toHaveLength(1);
      const main = pod.containers[0];
      const firewall = pod.initContainers[0];
      if (main === undefined || firewall === undefined)
        throw new Error(`Missing ${role} containers`);
      expect(main.name).toBe(`temporal-${role}-worker`);
      expect(main.securityContext.seccompProfile).toEqual(
        role === "promotion"
          ? {
              type: "Localhost",
              localhostProfile: `profiles/${promotionPolicy.selected}`,
            }
          : { type: "RuntimeDefault" },
      );
      expect(pod.securityContext?.seccompProfile).toBeUndefined();
      expect(pod.securityContext?.fsGroup).toBeUndefined();
      expect(firewall.securityContext.seccompProfile).toEqual({
        type: "RuntimeDefault",
      });
      expect(main.securityContext).toMatchObject({
        runAsUser: 0,
        runAsGroup: 1000,
        runAsNonRoot: false,
        privileged: false,
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: false,
        capabilities: {
          add: ["CHOWN", "DAC_OVERRIDE", "KILL", "SETGID", "SETUID"],
          drop: ["ALL"],
        },
      });
      expect(
        main.securityContext.capabilities.add.map(
          (capability) => `CAP_${capability}`,
        ),
      ).toEqual(
        promotionPolicy.profiles.find(
          (profile) => profile.profileName === promotionPolicy.selected,
        )?.capabilities,
      );
      expect(firewall).toMatchObject({
        name: "install-provider-firewall",
        securityContext: {
          runAsUser: 0,
          runAsGroup: 0,
          runAsNonRoot: false,
          privileged: false,
          allowPrivilegeEscalation: false,
          readOnlyRootFilesystem: true,
          capabilities: { add: ["NET_ADMIN"], drop: ["ALL"] },
        },
      });
      const rules = firewall.args.join("\n");
      expect(main.volumeMounts).toContainEqual({
        name: "agent-tmp",
        mountPath: "/tmp",
      });
      expect(
        pod.volumes.filter((volume) => volume.name === "agent-tmp"),
      ).toEqual([{ name: "agent-tmp", emptyDir: {} }]);
      expect(firewall.volumeMounts).toEqual(
        role === "promotion"
          ? [
              { name: "firewall-run", mountPath: "/run" },
              { name: "agent-tmp", mountPath: "/tmp" },
            ]
          : [{ name: "firewall-run", mountPath: "/run" }],
      );
      if (role === "promotion") {
        expect(rules).toContain("[ ! -d /tmp ] || [ -L /tmp ]");
        expect(rules).toContain("\"$(stat -c '%u' /tmp)\" != 0");
        expect(rules).toContain("chmod 1777 /tmp");
        expect(rules).toContain("\"$(stat -c '%u:%a' /tmp)\" != 0:1777");
        expect(rules.indexOf("chmod 1777 /tmp")).toBeLessThan(
          rules.indexOf("for firewall in iptables ip6tables"),
        );
        expect(rules).not.toContain("chown");
      } else {
        expect(rules).toMatch(/^set -eu\nfor firewall in iptables ip6tables/u);
        expect(rules).not.toContain("chmod");
        expect(rules).not.toContain("stat -c");
      }
      for (const rule of [
        "--uid-owner 1001",
        "for firewall in iptables ip6tables",
        "for port in 7233 8080",
        "temporal.tailnet-1a49.ts.net",
        "temporal-ui.tailnet-1a49.ts.net",
        "*:*) firewall=ip6tables",
        '-d "$address" --dport 443',
        "--reject-with tcp-reset",
      ])
        expect(rules).toContain(rule);
      expect(pod.serviceAccountName).toBe(`temporal-${role}-worker`);
      expect(pod.automountServiceAccountToken).toBe(false);
      expect(
        pod.volumes.filter(
          (volume) => volume.name === "provider-hidden-service-account",
        ),
      ).toEqual([
        {
          name: "provider-hidden-service-account",
          projected: {
            defaultMode: 384,
            sources: [
              {
                serviceAccountToken: { path: "token", expirationSeconds: 3600 },
              },
              {
                configMap: {
                  name: "kube-root-ca.crt",
                  items: [{ key: "ca.crt", path: "ca.crt" }],
                },
              },
              {
                downwardAPI: {
                  items: [
                    {
                      path: "namespace",
                      fieldRef: {
                        apiVersion: "v1",
                        fieldPath: "metadata.namespace",
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      ]);
      expect(
        main.volumeMounts.filter(
          (mount) => mount.name === "provider-hidden-service-account",
        ),
      ).toEqual([
        {
          name: "provider-hidden-service-account",
          mountPath: "/var/run/secrets/kubernetes.io/serviceaccount",
          readOnly: true,
        },
      ]);
    }
  });
});

describe("promotion worker browser access", () => {
  it("opens the same port on both sides and no longer reaches PinchTab", () => {
    const app = new App();
    const chart = new Chart(app, "temporal", { namespace: "temporal" });
    createTemporalPromotionWorker(chart, {
      serverServiceName: "temporal-server",
      temporalSecret: Secret.fromSecretName(
        chart,
        "test-secret",
        "temporal-worker",
      ),
    });
    const egress = parseAllDocuments(app.synthYaml())
      .map((document) => NetworkPolicySchema.safeParse(document.toJSON()))
      .find((parsed) => parsed.success)?.data?.spec.egress;
    expect(egress).toContainEqual({
      to: [BROWSER_ENDPOINT.peer()],
      ports: [{ port: BROWSER_ENDPOINT.port, protocol: "TCP" }],
    });
    expect(JSON.stringify(egress)).not.toContain("pinchtab");

    const rules = createBrowserNetworkPolicies().flatMap(
      (policy) => policy.ingress ?? [],
    );
    const admitted = rules.filter((rule) =>
      JSON.stringify(rule.from).includes('"component":"promotion-worker"'),
    );
    expect(admitted).toHaveLength(1);
    expect(admitted[0]?.ports).toEqual([BROWSER_ENDPOINT.tcp()]);
  });
});

describe("promotion worker authority", () => {
  it("keeps publication credentials in the parent role and retains provider isolation", () => {
    const app = new App();
    const chart = new Chart(app, "temporal", { namespace: "temporal" });
    createTemporalPromotionWorker(chart, {
      serverServiceName: "temporal-server",
      temporalSecret: Secret.fromSecretName(
        chart,
        "test-secret",
        "temporal-worker",
      ),
    });
    const deployment = parseAllDocuments(app.synthYaml())
      .map((document) => DeploymentSchema.safeParse(document.toJSON()))
      .find((parsed) => parsed.success);
    if (deployment?.success !== true)
      throw new Error("Promotion Deployment missing");
    const pod = deployment.data.spec.template.spec;
    const container = pod.containers[0];
    if (container === undefined) throw new Error("Promotion container missing");
    const names = container.env.map((variable) => variable.name);
    expect(container.env).toContainEqual({
      name: "ANTI_CAPTCHA_API_KEY",
      valueFrom: {
        secretKeyRef: {
          name: "temporal-promotion-anti-captcha",
          key: "credential",
        },
      },
    });
    expect(container.env).toContainEqual({
      name: "BROWSER_INTERNAL_URL",
      value: BROWSER_ENDPOINT.url,
    });
    expect(container.env).toContainEqual({
      name: "BROWSER_TOKEN_TEMPORAL",
      valueFrom: {
        secretKeyRef: {
          name: "temporal-promotion-browser-token",
          key: "BROWSER_TOKEN_TEMPORAL",
        },
      },
    });
    expect(names.filter((name) => name.startsWith("PINCHTAB"))).toEqual([]);
    expect(container.env).toContainEqual({
      name: "STORM_PROMOTION_LOGINS",
      valueFrom: {
        secretKeyRef: {
          name: "temporal-promotion-credentials",
          key: "STORM_PROMOTION_LOGINS",
        },
      },
    });
    expect(names).toContain("OPS_INGEST_TOKEN");
    expect(container.env).toContainEqual({
      name: "PROMOTION_DISCORD_SOCKET",
      value: "/tmp/storm-promotion-discord/daemon.sock",
    });
    expect(names).not.toContain("MAIL_API_TOKEN");
    expect(names).not.toContain("GH_TOKEN");
    expect(names).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(container.env).toContainEqual({
      name: "TEMPORAL_WORKER_ROLE",
      value: "promotion",
    });
    expect(pod.automountServiceAccountToken).toBe(false);
    expect(container.securityContext).toMatchObject({
      runAsUser: 0,
      allowPrivilegeEscalation: false,
    });
    expect(pod.initContainers[0]?.args.join(" ")).toContain("--uid-owner 1001");
    const service = parseAllDocuments(app.synthYaml())
      .map((document) => document.toJSON() as unknown)
      .find(
        (value) =>
          z
            .object({
              kind: z.literal("Service"),
              metadata: z.object({ name: z.literal("promotion-status") }),
            })
            .safeParse(value).success,
      );
    expect(service).toMatchObject({
      spec: {
        selector: { component: "promotion-worker" },
        ports: [{ port: 7343 }],
      },
    });
  });
});
