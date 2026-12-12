import { describe, expect, test } from "vitest";
import { App } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { createPinchtabChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/pinchtab.ts";
import { createMediaChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/media/media.ts";

const NamespaceSchema = z.object({
  kind: z.literal("Namespace"),
  metadata: z.object({
    name: z.string(),
    labels: z.record(z.string(), z.string()),
  }),
});

const ConfigMapSchema = z.object({
  kind: z.literal("ConfigMap"),
  metadata: z.object({ name: z.literal("pinchtab-config") }),
  data: z.object({ "config.json": z.string() }),
});

const BrowserConfigSchema = z.object({
  server: z.object({ bind: z.string(), port: z.string() }),
  security: z.looseObject({
    allowedDomains: z.array(z.string()),
    allowEvaluate: z.boolean(),
    allowCookies: z.boolean(),
    allowDownload: z.boolean(),
    allowUpload: z.boolean(),
    allowClipboard: z.boolean(),
    allowMacro: z.boolean(),
    allowScreencast: z.boolean(),
    allowStateExport: z.boolean(),
    allowNetworkIntercept: z.boolean(),
    allowFileScheme: z.boolean(),
    trustedResolveCIDRs: z.array(z.string()),
    trustedProxyCIDRs: z.array(z.string()),
    attach: z.object({
      enabled: z.boolean(),
      forwardProxyAuth: z.boolean(),
    }),
    idpi: z.object({
      enabled: z.boolean(),
      strictMode: z.boolean(),
      scanContent: z.boolean(),
      wrapContent: z.boolean(),
    }),
  }),
});

const DeploymentSchema = z.object({
  kind: z.literal("Deployment"),
  spec: z.object({
    template: z.object({
      metadata: z.object({
        annotations: z.record(z.string(), z.string()),
      }),
      spec: z.object({
        automountServiceAccountToken: z.boolean(),
        containers: z.array(
          z.object({
            name: z.string(),
            livenessProbe: z.object({
              exec: z.object({ command: z.array(z.string()) }),
            }),
            readinessProbe: z.object({
              exec: z.object({ command: z.array(z.string()) }),
            }),
          }),
        ),
        initContainers: z.array(
          z.object({
            name: z.string(),
            args: z.array(z.string()),
            securityContext: z.record(z.string(), z.unknown()),
          }),
        ),
      }),
    }),
  }),
});

const SelectorSchema = z.object({
  matchLabels: z.record(z.string(), z.string()),
});

const NetworkPolicySchema = z.object({
  kind: z.literal("NetworkPolicy"),
  metadata: z.object({ name: z.string() }),
  spec: z.object({
    ingress: z
      .array(
        z.object({
          from: z.array(
            z.object({
              namespaceSelector: SelectorSchema.optional(),
              podSelector: SelectorSchema.optional(),
            }),
          ),
          ports: z.array(z.object({ port: z.number(), protocol: z.string() })),
        }),
      )
      .optional(),
    egress: z
      .array(
        z.object({
          ports: z
            .array(z.object({ port: z.number(), protocol: z.string() }))
            .optional(),
        }),
      )
      .optional(),
  }),
});

function resources(): unknown[] {
  const app = new App({ outdir: ".test-synth-pinchtab-boundary" });
  createPinchtabChart(app);
  return parseAllDocuments(app.synthYaml()).map((document) =>
    document.toJSON(),
  );
}

describe("PinchTab network boundary", () => {
  test("allows browsing, eval and media response inspection while keeping other capabilities closed", () => {
    const configMap = resources().flatMap((resource) => {
      const parsed = ConfigMapSchema.safeParse(resource);
      return parsed.success ? [parsed.data] : [];
    })[0];
    if (configMap == null) {
      throw new Error("PinchTab configuration must be synthesized");
    }
    const config = BrowserConfigSchema.parse(
      JSON.parse(configMap.data["config.json"]),
    );
    expect(config.server).toEqual({ bind: "0.0.0.0", port: "9867" });
    expect(config.security.allowedDomains).toEqual(["*"]);
    const enabledCapabilities = Object.entries(config.security)
      .filter(([name, value]) => name.startsWith("allow") && value === true)
      .map(([name]) => name);
    expect(enabledCapabilities).toEqual([
      "allowEvaluate",
      "allowNetworkIntercept",
    ]);
    expect(config.security.trustedResolveCIDRs).toEqual([]);
    expect(config.security.trustedProxyCIDRs).toEqual([]);
    expect(config.security.attach).toEqual({
      enabled: false,
      forwardProxyAuth: false,
    });
    expect(config.security.idpi).toEqual({
      enabled: true,
      strictMode: true,
      scanContent: true,
      wrapContent: true,
    });
    expect(JSON.parse(configMap.data["config.json"])).not.toHaveProperty(
      "server.token",
    );
    const browser = z
      .object({ extensionPaths: z.array(z.string()) })
      .parse(
        z
          .object({ browser: z.unknown() })
          .parse(JSON.parse(configMap.data["config.json"])).browser,
      );
    expect(browser).toEqual({
      extensionPaths: [
        "/opt/pinchtab-extensions/ublock-origin-lite",
        "/opt/pinchtab-extensions/anticaptcha/anticaptcha-plugin",
      ],
    });
  });

  test("admits only the explicit NET_ADMIN firewall init container", () => {
    const synthesized = resources();
    const namespace = synthesized.flatMap((resource) => {
      const parsed = NamespaceSchema.safeParse(resource);
      return parsed.success && parsed.data.metadata.name === "pinchtab"
        ? [parsed.data]
        : [];
    })[0];
    const deployment = synthesized.flatMap((resource) => {
      const parsed = DeploymentSchema.safeParse(resource);
      return parsed.success ? [parsed.data] : [];
    })[0];
    if (namespace == null || deployment == null) {
      throw new Error("PinchTab namespace and Deployment must be synthesized");
    }
    expect(namespace.metadata.labels).toMatchObject({
      "pod-security.kubernetes.io/enforce": "privileged",
      "pod-security.kubernetes.io/audit": "restricted",
      "pod-security.kubernetes.io/warn": "restricted",
    });
    expect(
      deployment.spec.template.metadata.annotations[
        "ci.sjer.red/pod-security-enforcement"
      ],
    ).toBe("privileged");
    expect(deployment.spec.template.spec.automountServiceAccountToken).toBe(
      false,
    );
    const firewall = deployment.spec.template.spec.initContainers[0];
    if (firewall == null) {
      throw new Error("PinchTab firewall init container must be synthesized");
    }
    expect(firewall.securityContext).toMatchObject({
      runAsUser: 0,
      allowPrivilegeEscalation: false,
      capabilities: { add: ["NET_ADMIN"], drop: ["ALL"] },
    });
    const rules = firewall.args.join("\n");
    expect(rules).toContain("iptables -P OUTPUT DROP");
    expect(rules).toContain("100.64.0.0/10");
    expect(rules).toContain("fc00::/7");
    expect(rules).toContain("--dport 443 -j ACCEPT");
    const extensions = deployment.spec.template.spec.initContainers[1];
    if (extensions == null) {
      throw new Error("PinchTab extension init container must be synthesized");
    }
    expect(extensions.name).toBe("install-extensions");
    expect(extensions.securityContext).not.toMatchObject({
      capabilities: { add: ["NET_ADMIN"] },
    });
    expect(extensions.args.join("\n")).toContain("install-extensions.py");
  });

  test("documents HTTPS-only public egress", () => {
    const policy = resources().flatMap((resource) => {
      const parsed = NetworkPolicySchema.safeParse(resource);
      return parsed.success &&
        parsed.data.metadata.name === "pinchtab-egress-netpol"
        ? [parsed.data]
        : [];
    })[0];
    if (policy == null) {
      throw new Error("PinchTab egress NetworkPolicy must be synthesized");
    }
    const ports = (policy.spec.egress ?? []).flatMap(
      (entry) => entry.ports ?? [],
    );
    expect(ports).toContainEqual({ port: 443, protocol: "TCP" });
    expect(ports).not.toContainEqual({ port: 80, protocol: "TCP" });
  });

  test("admits Streambot only from its media namespace pod on PinchTab's API port", () => {
    const policy = resources().flatMap((resource) => {
      const parsed = NetworkPolicySchema.safeParse(resource);
      return parsed.success &&
        parsed.data.metadata.name === "pinchtab-ingress-netpol"
        ? [parsed.data]
        : [];
    })[0];
    if (policy == null) {
      throw new Error("PinchTab ingress NetworkPolicy must be synthesized");
    }
    const streambotRules = (policy.spec.ingress ?? []).filter((rule) =>
      rule.from.some(
        (peer) => peer.podSelector?.matchLabels["app"] === "streambot",
      ),
    );
    expect(streambotRules).toHaveLength(1);
    expect(streambotRules[0]?.from).toContainEqual({
      namespaceSelector: {
        matchLabels: { "kubernetes.io/metadata.name": "media" },
      },
      podSelector: { matchLabels: { app: "streambot" } },
    });
    expect(streambotRules[0]?.ports).toEqual([{ port: 9867, protocol: "TCP" }]);
  });

  test("the Streambot ingress selector matches its actual pod template", async () => {
    const policy = resources().flatMap((resource) => {
      const parsed = NetworkPolicySchema.safeParse(resource);
      return parsed.success &&
        parsed.data.metadata.name === "pinchtab-ingress-netpol"
        ? [parsed.data]
        : [];
    })[0];
    const selector = policy?.spec.ingress
      ?.flatMap((rule) => rule.from)
      .find((peer) => peer.podSelector?.matchLabels["app"] === "streambot")
      ?.podSelector?.matchLabels;
    const media = new App({ outdir: ".test-synth-pinchtab-streambot-peer" });
    await createMediaChart(media);
    const StreambotDeploymentSchema = z.object({
      kind: z.literal("Deployment"),
      metadata: z.object({ name: z.literal("media-streambot") }),
      spec: z.object({
        template: z.object({
          metadata: z.object({ labels: z.record(z.string(), z.string()) }),
        }),
      }),
    });
    const deployment = parseAllDocuments(media.synthYaml()).flatMap(
      (document) => {
        const parsed = StreambotDeploymentSchema.safeParse(document.toJSON());
        return parsed.success ? [parsed.data] : [];
      },
    )[0];
    if (selector === undefined || deployment === undefined) {
      throw new Error("Streambot policy peer and pod template must exist");
    }
    expect(selector).toEqual({ app: "streambot" });
    expect(deployment.spec.template.metadata.labels).toMatchObject(selector);
  });

  test("keeps the API available while liveness recovers Chrome", () => {
    const deployment = resources().flatMap((resource) => {
      const parsed = DeploymentSchema.safeParse(resource);
      return parsed.success ? [parsed.data] : [];
    })[0];
    const pinchtab = deployment?.spec.template.spec.containers[0];
    if (pinchtab == null) {
      throw new Error("PinchTab container must be synthesized");
    }
    expect(pinchtab.livenessProbe.exec.command.join(" ")).toContain(
      "/instances",
    );
    expect(pinchtab.readinessProbe.exec.command.join(" ")).toContain("/health");
  });
});
