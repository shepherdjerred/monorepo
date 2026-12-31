import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { App, Chart, Testing } from "cdk8s";
import { z } from "zod";
import { parse as parseYaml } from "yaml";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import {
  THE_STORM_PAPER_VERSION,
  createMinecraftTsmcApp,
  minecraftChartRepository,
} from "./minecraft-tsmc.ts";
import { siteAnalyticsConfiguration } from "@shepherdjerred/homelab/cdk8s/src/misc/analytics.ts";
import { tsmcSupportItems } from "@shepherdjerred/homelab/cdk8s/src/misc/minecraft/tsmc-support-credentials.ts";

// minecraft-tsmc runs docker.io/shepherdjerred/the-storm-server, built from
// packages/the-storm/server. These tests keep the chart values and that image
// consistent: the chart's VERSION env overrides the image's, and the image's
// itzg base must be the same pin the catalog tracks.

// Repo root: this file lives at packages/homelab/src/cdk8s/src/resources/argo-applications/games/.
const repoRoot = fileURLToPath(
  new URL("../../../../../../../../", import.meta.url),
);
const serverDir = `${repoRoot}packages/the-storm/server`;

const ManifestSchema = z.object({
  paper: z.object({ version: z.string(), file: z.string() }),
});

const HelmValues = z.record(z.string(), z.unknown());
const HelmSource = z.object({
  helm: z.object({
    valuesObject: HelmValues,
    parameters: z
      .array(z.object({ name: z.string(), value: z.string() }))
      .optional(),
  }),
});
const OpItemSchema = z
  .object({
    kind: z.literal("OnePasswordItem"),
    metadata: z.object({ name: z.string() }).loose(),
    spec: z.object({ itemPath: z.string() }).loose(),
  })
  .loose();

test("TSMC chart mirror is coupled to its exact reviewed ownership cutover", () => {
  expect(minecraftChartRepository({})).toBe(
    "https://itzg.github.io/minecraft-server-charts/",
  );
  expect(minecraftChartRepository({ "minecraft-tsmc": "minecraft/tsmc" })).toBe(
    "https://charts.tailnet-1a49.ts.net",
  );
  expect(() =>
    minecraftChartRepository({ "minecraft-tsmc": "arcade/prod" }),
  ).toThrow("reviewed Delivery environment");
});

async function dockerfile(): Promise<string> {
  return Bun.file(`${serverDir}/Dockerfile`).text();
}

function envValue(text: string, name: string): string {
  const match = new RegExp(String.raw`\b${name}=(\S+)`).exec(text);
  if (match?.[1] === undefined) {
    throw new Error(`Dockerfile does not set ${name}`);
  }
  return match[1];
}

function tsmcHelm() {
  const application = createMinecraftTsmcApp(Testing.chart()).toJson();
  return z.object({ spec: z.object({ source: HelmSource }) }).parse(application)
    .spec.source.helm;
}

function tsmcValues(): Record<string, unknown> {
  return tsmcHelm().valuesObject;
}

test("The Storm stays continuously available as the default router backend", () => {
  expect(tsmcValues()["replicaCount"]).toBe(1);
  expect(tsmcValues()["serviceAnnotations"]).toMatchObject({
    "mc-router.itzg.me/defaultServer": "true",
    "mc-router.itzg.me/autoScaleDown": "false",
  });
  // The pinned router treats named and default discovery as mutually exclusive.
  expect(tsmcValues()["serviceAnnotations"]).not.toHaveProperty(
    "mc-router.itzg.me/externalServerName",
  );
});

test("Storm analytics uses the shared in-cluster capture bootstrap and production stage", () => {
  const env = z.record(z.string(), z.unknown()).parse(tsmcValues()["extraEnv"]);
  const analytics = siteAnalyticsConfiguration("ts-mc");
  expect(env["ANALYTICS_INGEST_URL"]).toBe(
    "http://analytics-ingest.analytics.svc.cluster.local:7461",
  );
  expect(env["ANALYTICS_INGEST_URL"]).toBe(analytics.internalIngestUrl);
  expect(env["ANALYTICS_WRITE_TOKEN"] === analytics.projectToken).toBe(true);
  expect(env["FLAGS_URL"]).toBe("http://flags.flags.svc.cluster.local:7361");
  expect(env["FLAGS_DEPLOYMENT"]).toBe("minecraft/tsmc");
});

function synthTsmc(): unknown[] {
  const app = new App();
  const chart = new Chart(app, "test", { disableResourceNameHashes: true });
  createMinecraftTsmcApp(chart);
  return Testing.synth(chart);
}

function expectOwnItem(secretName: string, itemId: string): void {
  const items = synthTsmc()
    .map((manifest) => OpItemSchema.safeParse(manifest))
    .flatMap((result) => (result.success ? [result.data] : []));
  const item = items.find(({ metadata }) => metadata.name === secretName);
  expect(item?.spec.itemPath).toBe(
    `vaults/v64ocnykdqju4ui6j6pua56xw4/items/${itemId}`,
  );
  expect(
    items.filter(({ spec }) => spec.itemPath.endsWith(`/items/${itemId}`)),
  ).toHaveLength(1);
}

test("Paper mounts exact TSMC Support credentials and leaves import to the operator", () => {
  const env = z.record(z.string(), z.unknown()).parse(tsmcValues()["extraEnv"]);
  const scopes = [
    ["intake", "TSMC_SUPPORT_INTAKE_TOKEN"],
    ["staff", "TSMC_SUPPORT_STAFF_TOKEN"],
    ["erase", "TSMC_SUPPORT_ERASE_TOKEN"],
  ] as const;
  expect(env["TSMC_SUPPORT_ORIGIN"]).toBe(
    "http://support.support.svc.cluster.local:7486",
  );
  for (const [role, name] of scopes) {
    const secret = `minecraft-tsmc-support-${role}`;
    expect(env[name]).toEqual({
      valueFrom: { secretKeyRef: { name: secret, key: "password" } },
    });
    expectOwnItem(secret, tsmcSupportItems[role]);
  }
  expect(
    Object.keys(env)
      .filter((name) => name.startsWith("TSMC_SUPPORT_"))
      .toSorted(),
  ).toEqual([
    "TSMC_SUPPORT_ERASE_TOKEN",
    "TSMC_SUPPORT_INTAKE_TOKEN",
    "TSMC_SUPPORT_ORIGIN",
    "TSMC_SUPPORT_STAFF_TOKEN",
  ]);
  expect(JSON.stringify(synthTsmc())).not.toContain(tsmcSupportItems.import);
});

function bedrockExtraPort(
  protocol: "TCP" | "UDP",
  port: number,
  nodePort: number,
  name: string,
) {
  return {
    service: {
      enabled: true,
      type: "NodePort",
      port,
      nodePort,
      externalTrafficPolicy: "Local",
    },
    protocol,
    containerPort: port,
    name,
    ingress: { enabled: false },
  };
}

function embeddedBedrockPort(protocol: "TCP" | "UDP", name: string) {
  return {
    service: { enabled: true, embedded: true, port: 19_132 },
    protocol,
    containerPort: 19_132,
    name,
    ingress: { enabled: false },
  };
}

function expectBedrockPorts(): void {
  const server = z
    .record(z.string(), z.unknown())
    .parse(tsmcValues()["minecraftServer"]);
  const ports = z
    .array(z.record(z.string(), z.unknown()))
    .parse(server["extraPorts"]);
  expect(ports).toEqual(
    expect.arrayContaining([
      embeddedBedrockPort("UDP", "bedrock"),
      embeddedBedrockPort("TCP", "nether-signal"),
      bedrockExtraPort("UDP", 19_133, 30_005, "bedrock-webrtc"),
    ]),
  );
  for (const port of ports) {
    const service = z.record(z.string(), z.unknown()).parse(port["service"]);
    expect(service["nodePort"]).not.toBe(30_004);
  }
  expect(tsmcValues()["extraDeploy"]).toContainEqual({
    apiVersion: "v1",
    kind: "Service",
    metadata: expect.objectContaining({
      name: "minecraft-tsmc-bedrock",
      namespace: "minecraft-tsmc",
    }),
    spec: {
      type: "NodePort",
      externalTrafficPolicy: "Local",
      selector: { app: "minecraft-tsmc" },
      ports: [
        {
          name: "bedrock",
          port: 19_132,
          targetPort: "bedrock",
          nodePort: 30_004,
          protocol: "UDP",
        },
        {
          name: "nether-signal",
          port: 19_132,
          targetPort: "nether-signal",
          nodePort: 30_004,
          protocol: "TCP",
        },
      ],
    },
  });
  // The itzg chart copies each name onto a Service port and a container
  // port. Kubernetes rejects a port name longer than 15 characters.
  for (const port of ports) {
    const name = z.string().parse(port["name"]);
    expect(name.length, name).toBeLessThanOrEqual(15);
  }
}

function expectSecretEnv(
  envName: string,
  secretName: string,
  key: string,
): void {
  const extraEnv = z
    .record(z.string(), z.unknown())
    .parse(tsmcValues()["extraEnv"]);
  expect(extraEnv[envName]).toEqual({
    valueFrom: { secretKeyRef: { name: secretName, key } },
  });
}

describe("minecraft-tsmc LiveMap", () => {
  test("keeps one render claim, left out of backups", () => {
    expect(JSON.stringify(tsmcValues())).not.toContain(
      "minecraft-tsmc-bluemap",
    );
    expect(tsmcValues()["extraDeploy"]).toContainEqual(
      expect.objectContaining({
        kind: "PersistentVolumeClaim",
        metadata: {
          name: "minecraft-tsmc-livemap",
          namespace: "minecraft-tsmc",
          labels: {
            "velero.io/backup": "disabled",
            "velero.io/exclude-from-backup": "true",
          },
        },
        spec: {
          storageClassName: "zfs-ssd-lz4",
          accessModes: ["ReadWriteOnce"],
          resources: { requests: { storage: "128Gi" } },
        },
      }),
    );
    expect(tsmcValues()["persistence"]).toMatchObject({
      dataDir: { Size: "128Gi", enabled: true },
    });
    expect(tsmcValues()["extraPodSpec"]).toMatchObject({
      automountServiceAccountToken: "false",
    });
  });

  test("only binds the canonical LiveMap hostname to Kubernetes", () => {
    expect(synthTsmc()).toContainEqual(
      expect.objectContaining({
        kind: "Service",
        metadata: expect.objectContaining({
          name: "minecraft-tsmc-livemap",
        }),
        spec: {
          selector: { app: "minecraft-tsmc" },
          ports: [
            { name: "livemap", protocol: "TCP", port: 8100, targetPort: 8100 },
          ],
        },
      }),
    );
    const bindings = synthTsmc()
      .map((manifest) =>
        z
          .object({
            kind: z.literal("TunnelBinding"),
            subjects: z.array(
              z
                .object({
                  spec: z.object({ fqdn: z.string() }).loose(),
                })
                .loose(),
            ),
          })
          .loose()
          .safeParse(manifest),
      )
      .filter((result) => result.success)
      .flatMap((result) => result.data.subjects.map(({ spec }) => spec.fqdn));

    expect(
      bindings.filter((hostname) => hostname.endsWith(".ts-mc.net")),
    ).toContain("livemap.ts-mc.net");
    expect(bindings).not.toContain("bluemap.ts-mc.net");
  });
});

describe("minecraft-tsmc runs The Storm's image", () => {
  test("projects the brain bearer token into the game namespace", () => {
    const manifests = synthTsmc();
    const item = manifests
      .map((manifest) => OpItemSchema.safeParse(manifest))
      .find(
        (result) =>
          result.success &&
          result.data.metadata.name === "minecraft-tsmc-storm-brain",
      )?.data;
    expect(item?.spec.itemPath).toMatch(/\/items\/storm-brain$/u);

    const values = tsmcValues();
    const extraEnv = z
      .record(z.string(), z.unknown())
      .parse(values["extraEnv"]);
    expect(extraEnv["CFG_PROXY_PROTOCOL"]).toBe("true");
    expect(values["livenessProbe"]).toMatchObject({
      command: ["mc-monitor", "status", "--use-proxy", "--timeout", "2s"],
      timeoutSeconds: 5,
    });
    expect(values["readinessProbe"]).toMatchObject({
      command: ["mc-monitor", "status", "--use-proxy", "--timeout", "2s"],
      timeoutSeconds: 5,
    });
    expect(extraEnv["STORM_BRAIN_BEARER_TOKEN"]).toEqual({
      valueFrom: {
        secretKeyRef: {
          name: "minecraft-tsmc-storm-brain",
          key: "STORM_BRAIN_BEARER_TOKEN",
        },
      },
    });
    expect(extraEnv["STORM_STATS_INGEST_URL"]).toBe(
      "http://storm-stats.storm-stats.svc.cluster.local:7422/api/v1/ingest",
    );
    expect(extraEnv["STORM_STATS_INGEST_TOKEN"]).toEqual({
      valueFrom: {
        secretKeyRef: {
          name: "minecraft-tsmc-storm-stats",
          key: "STORM_STATS_INGEST_TOKEN",
        },
      },
    });
  });

  test("uses PROXY-aware health probes for the PROXY-enabled Paper server", () => {
    const values = tsmcValues();
    expect(values["startupProbe"]).toEqual({
      enabled: true,
      command: ["mc-monitor", "status", "--use-proxy", "--timeout", "750ms"],
      periodSeconds: 10,
      failureThreshold: 90,
    });
    const command = ["mc-monitor", "status", "--use-proxy", "--timeout", "2s"];
    expect(values["livenessProbe"]).toMatchObject({
      command,
    });
    expect(values["readinessProbe"]).toMatchObject({
      command,
    });
  });

  test("requires Delivery to preserve both higher-precedence tag inputs", () => {
    expect(tsmcValues()["image"]).toEqual({
      repository: "docker.io/shepherdjerred/the-storm-server",
      pullSecret: "dockerhub-pull-minecraft-tsmc",
    });
    expect(tsmcHelm().parameters).toBeUndefined();
  });

  test("leaves plugins and config delivery to the image", () => {
    const values = tsmcValues();
    const server = z
      .record(z.string(), z.unknown())
      .parse(values["minecraftServer"]);
    expect(server["pluginUrls"]).toBeUndefined();
    expect(values["initContainers"]).toBeUndefined();
    expect(values["extraVolumes"]).toEqual([
      {
        volumes: [
          {
            name: "livemap",
            persistentVolumeClaim: { claimName: "minecraft-tsmc-livemap" },
          },
        ],
        volumeMounts: [{ name: "livemap", mountPath: "/data/livemap" }],
      },
    ]);
    expect(server["type"]).toBe("PAPER");
    expect(server["version"]).toBe(THE_STORM_PAPER_VERSION);
  });

  test("exposes Bedrock RakNet, signaling, and NetherNet gameplay", () => {
    expectBedrockPorts();
  });
});

async function readPluginsManifest() {
  return z
    .object({
      plugins: z.array(
        z.object({
          name: z.string(),
          version: z.string(),
          url: z.string().min(1),
          sha256: z.string(),
          file: z.string(),
        }),
      ),
    })
    .parse(await Bun.file(`${serverDir}/plugins.json`).json());
}

describe("minecraft-tsmc image configuration", () => {
  test("bakes the verified Geyser and Floodgate builds", async () => {
    const manifest = await readPluginsManifest();
    expect(
      manifest.plugins.filter(
        ({ name }) => name === "Geyser-Spigot" || name === "floodgate",
      ),
    ).toEqual([
      {
        name: "floodgate",
        version: "2.2.5 build 141",
        url: "https://download.geysermc.org/v2/projects/floodgate/versions/2.2.5/builds/141/downloads/spigot",
        sha256:
          "21570aff9ce17d6983928e8552777760e1ede5050026b04c686b0ae112e6fd7e",
        file: "Floodgate-2.2.5-b141.jar",
      },
      {
        name: "Geyser-Spigot",
        version: "2.12.2 build 1352",
        url: "https://download.geysermc.org/v2/projects/geyser/versions/2.12.2/builds/1352/downloads/spigot",
        sha256:
          "8f680aa87cd4fb4e8f8369584e32709610b0351cda5d094d71ec9f05a0c77829",
        file: "Geyser-Spigot-2.12.2-b1352.jar",
      },
    ]);
  });

  test("provides the Bedrock listener and Floodgate auth before the first boot", async () => {
    const geyser = z
      .object({
        bedrock: z.object({
          address: z.string(),
          port: z.number(),
          "clone-remote-port": z.boolean(),
          transport: z.string(),
          "webrtc-port": z.number(),
          signaling: z.object({
            mode: z.string(),
            "advertise-addresses": z.array(z.string()),
            "stun-discovery": z.boolean(),
          }),
        }),
        java: z.object({ "auth-type": z.string() }),
        advanced: z.object({
          bedrock: z.object({ "broadcast-port": z.number() }),
        }),
      })
      .parse(
        parseYaml(
          await Bun.file(
            `${serverDir}/owned/plugins/Geyser-Spigot/config.yml`,
          ).text(),
        ),
      );
    expect(geyser.bedrock).toMatchObject({
      address: "0.0.0.0",
      port: 19_132,
      "clone-remote-port": false,
      transport: "both",
      "webrtc-port": 19_133,
      signaling: {
        mode: "builtin",
        "advertise-addresses": ["ipv4.ddns.sjer.red:19133"],
        "stun-discovery": false,
      },
    });
    expect(geyser.java["auth-type"]).toBe("floodgate");
    expect(geyser.advanced.bedrock["broadcast-port"]).toBe(19_132);
    expect(await dockerfile()).toContain(
      "COPY server/owned/plugins/ /plugins/",
    );
  });

  test("turns vanilla spawn protection off", () => {
    // The towns module protects spawn with admin regions; vanilla spawn
    // protection would stop non-ops using the windmill Storm Shards altar.
    const server = z
      .record(z.string(), z.unknown())
      .parse(tsmcValues()["minecraftServer"]);
    expect(server["spawnProtection"]).toBe(0);
  });

  test("synchronizes the operator list with the empty OPS setting", () => {
    const extraEnv = z
      .record(z.string(), z.unknown())
      .parse(tsmcValues()["extraEnv"]);
    expect(extraEnv["OPS"]).toBe("");
    expect(extraEnv["EXISTING_OPS_FILE"]).toBe("SYNCHRONIZE");
    expect(tsmcValues()["minecraftServer"]).toMatchObject({ ops: "" });
  });

  test("retires PVC-only jars alongside the enabled towns protection", async () => {
    const text = await dockerfile();
    expect(text).toMatch(/^\s*REMOVE_OLD_MODS_EXCLUDE=$/mu);
    const config = z
      .object({ modules: z.object({ towns: z.literal(true) }) })
      .parse(
        parseYaml(
          await Bun.file(
            `${serverDir}/owned/plugins/TheStorm/config.yml`,
          ).text(),
        ),
      );
    expect(config.modules.towns).toBe(true);
    expect(tsmcValues()["minecraftServer"]).toMatchObject({
      removeOldMods: true,
    });
  });

  test("builds the image on the catalog's itzg/minecraft-server pin", async () => {
    const text = await dockerfile();
    const bases = [
      ...text.matchAll(/^FROM itzg\/minecraft-server:(\S+)/gmu),
    ].map((match) => match[1]);
    expect(bases.length).toBeGreaterThan(0);
    for (const base of bases) {
      expect(base).toBe(versions["itzg/minecraft-server"]);
    }
  });

  test("builds TheStorm.jar with .mise.toml's Gradle and Java major", async () => {
    const mise = await Bun.file(`${repoRoot}.mise.toml`).text();
    const gradle = /^gradle = "([^"]+)"$/mu.exec(mise)?.[1];
    const javaMajor = /^java = "corretto-(\d+)\./mu.exec(mise)?.[1];
    expect(gradle).toBeDefined();
    expect(javaMajor).toBeDefined();
    expect(await dockerfile()).toMatch(
      new RegExp(
        String.raw`^FROM gradle:${String(gradle).replaceAll(".", String.raw`\.`)}-jdk${String(javaMajor)}-corretto@sha256:[a-f\d]{64} AS plugin$`,
        "mu",
      ),
    );
  });

  test("sets VERSION and the Paper jar the chart and manifest agree on", async () => {
    const text = await dockerfile();
    const manifest = ManifestSchema.parse(
      await Bun.file(`${serverDir}/plugins.json`).json(),
    );
    expect(envValue(text, "VERSION")).toBe(THE_STORM_PAPER_VERSION);
    expect(
      manifest.paper.version.startsWith(`${THE_STORM_PAPER_VERSION}-`),
    ).toBe(true);
    expect(envValue(text, "PAPER_CUSTOM_JAR")).toBe(
      `/opt/paper/${manifest.paper.file}`,
    );
    expect(envValue(text, "CFG_COREPROTECT_DONATION_KEY")).toBe('""');
  });
});

describe("minecraft-tsmc MCBridge", () => {
  test("wires MCBridge to the storm-brain token on a port-forward-only port", () => {
    const values = tsmcValues();
    const extraEnv = z
      .record(z.string(), z.unknown())
      .parse(values["extraEnv"]);
    expect(extraEnv["MC_BRIDGE_TOKEN"]).toEqual({
      valueFrom: {
        secretKeyRef: {
          name: "minecraft-tsmc-storm-brain",
          key: "MC_BRIDGE_TOKEN",
        },
      },
    });
    expect(extraEnv["MC_BRIDGE_BIND"]).toBe("0.0.0.0");
    const server = z
      .record(z.string(), z.unknown())
      .parse(values["minecraftServer"]);
    const ports = z
      .array(z.record(z.string(), z.unknown()))
      .parse(server["extraPorts"]);
    expect(ports).toContainEqual({
      service: { enabled: false, port: 25_580 },
      protocol: "TCP",
      containerPort: 25_580,
      name: "bridge",
      ingress: { enabled: false },
    });
  });
});

describe("minecraft-tsmc CoreProtect", () => {
  test("projects the donation key from its own item", () => {
    expectOwnItem("minecraft-tsmc-coreprotect", "the-storm-coreprotect");
    expectSecretEnv(
      "CFG_COREPROTECT_DONATION_KEY",
      "minecraft-tsmc-coreprotect",
      "COREPROTECT_DONATION_KEY",
    );
  });
});

describe("minecraft-tsmc Search and Destroy recordings", () => {
  test("projects the rwf recording salt from its own item", () => {
    expectOwnItem("minecraft-tsmc-rwf-recording", "the-storm-rwf-recording");
    expectSecretEnv(
      "RWF_RECORDING_SALT",
      "minecraft-tsmc-rwf-recording",
      "RWF_RECORDING_SALT",
    );
  });
});

describe("minecraft-tsmc game metrics", () => {
  test("binds the plugin exporter to the embedded metrics port", () => {
    const values = tsmcValues();
    const extraEnv = z
      .record(z.string(), z.unknown())
      .parse(values["extraEnv"]);
    expect(extraEnv["THESTORM_METRICS_BIND"]).toBe("0.0.0.0:9225");
    const server = z
      .record(z.string(), z.unknown())
      .parse(values["minecraftServer"]);
    expect(
      z.array(z.record(z.string(), z.unknown())).parse(server["extraPorts"]),
    ).toContainEqual({
      service: { enabled: true, embedded: true, port: 9225 },
      protocol: "TCP",
      containerPort: 9225,
      name: "metrics",
      ingress: { enabled: false },
    });
  });

  test("renders the ServiceMonitor and scrape policy beside the Application", () => {
    const kinds = synthTsmc()
      .map((manifest) =>
        z
          .object({
            kind: z.string(),
            metadata: z.object({ name: z.string() }).loose(),
          })
          .loose()
          .parse(manifest),
      )
      .map(({ kind, metadata }) => `${kind}/${metadata.name}`);
    expect(kinds).toEqual(
      expect.arrayContaining([
        "ServiceMonitor/minecraft-tsmc-service-monitor",
        "NetworkPolicy/minecraft-tsmc-metrics",
      ]),
    );
  });
});

describe("minecraft-tsmc Simple Voice Chat", () => {
  test("exposes voicechat UDP 24454 on NodePort 30006 with Local traffic policy", () => {
    const server = z
      .record(z.string(), z.unknown())
      .parse(tsmcValues()["minecraftServer"]);
    const ports = z
      .array(z.record(z.string(), z.unknown()))
      .parse(server["extraPorts"]);
    expect(ports).toContainEqual({
      service: {
        enabled: true,
        type: "NodePort",
        port: 24_454,
        nodePort: 30_006,
        externalTrafficPolicy: "Local",
      },
      protocol: "UDP",
      containerPort: 24_454,
      name: "voicechat",
      ingress: { enabled: false },
    });
  });

  test("bakes the pinned Simple Voice Chat plugin build", async () => {
    const manifest = await readPluginsManifest();
    expect(manifest.plugins.find(({ name }) => name === "voicechat")).toEqual({
      name: "voicechat",
      version: "2.6.28",
      url: "https://cdn.modrinth.com/data/9eGKb6K1/versions/D1HSyonS/voicechat-bukkit-2.6.28.jar",
      sha256:
        "0765ea4edcd45e244fd2aa2f96d5ccaebb29494903e7186f39ea300d575718bc",
      file: "voicechat-bukkit-2.6.28.jar",
    });
  });

  test("ships the repository-owned voicechat-server.properties settings", async () => {
    const text = await Bun.file(
      `${serverDir}/owned/plugins/voicechat/voicechat-server.properties`,
    ).text();
    const properties = Object.fromEntries(
      text
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith("#"))
        .map((line) => {
          const separator = line.indexOf("=");
          return [line.slice(0, separator), line.slice(separator + 1)];
        }),
    );
    expect(properties).toMatchObject({
      port: "24454",
      voice_host: "mc.ts-mc.net",
      enable_groups: "true",
      force_voice_chat: "false",
      allow_recording: "false",
    });
  });
});
