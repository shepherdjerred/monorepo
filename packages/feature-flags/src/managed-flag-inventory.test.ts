import { describe, expect, test } from "vitest";
import { flagDeploymentForSelector } from "./deployments.ts";
import { retiredFlagDeclarations } from "./retired-flag-declarations.ts";
import {
  ManagedFlagInventorySchema,
  managedFlagInventory,
  managedFlagNamespaces,
  managedBooleanDefault,
  materializeManagedNamespaceEnvironment,
} from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { classifyManagedBoolean } from "./rollout-state.ts";

test.each(["beta", "prod"])(
  "retires every economy control in %s while retaining standalone Dares",
  (environment) => {
    const flags = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      environment,
      "scout",
    );
    for (const key of [
      "betting_enabled",
      "betting_player_bet_outcome_dm_enabled",
      "betting_settlement_dm_enabled",
      "bucks_dares_enabled",
      "bucks_transfers_enabled",
      "scout-betting-parlay-ai-model",
    ]) {
      expect(flags.some((flag) => flag.key === key)).toBe(false);
      expect(retiredFlagDeclarations).toContainEqual({
        environment,
        namespace: "scout",
        key,
      });
    }
    expect(flags.some((flag) => flag.key === "dares_enabled")).toBe(true);
  },
);

test("every retiredFlagDeclarations entry targets an active deployment", () => {
  for (const declaration of retiredFlagDeclarations) {
    expect(
      flagDeploymentForSelector(declaration.namespace, declaration.environment),
    ).toBeDefined();
  }
});

test("retires unused alert-dashboard email flags in alert-dashboard/prod only", () => {
  const prodFlags = materializeManagedNamespaceEnvironment(
    managedFlagInventory,
    "prod",
    "alert-dashboard",
  );
  for (const key of [
    "alert-dashboard-email-from",
    "alert-dashboard-email-to",
  ]) {
    expect(prodFlags.some((flag) => flag.key === key)).toBe(false);
    expect(retiredFlagDeclarations).toContainEqual({
      environment: "prod",
      namespace: "alert-dashboard",
      key,
    });
    expect(retiredFlagDeclarations).not.toContainEqual({
      environment: "beta",
      namespace: "alert-dashboard",
      key,
    });
  }
});

test("prod-only namespaces carry no phantom beta overrides or exceptions", () => {
  const flagsByKey = new Map(
    managedFlagInventory.flags.map((flag) => [flag.key, flag]),
  );
  const betaOverrides =
    managedFlagInventory.environments.find((env) => env.key === "beta")
      ?.overrides ?? [];
  for (const override of betaOverrides) {
    const flag = flagsByKey.get(override.key);
    expect(flag).toBeDefined();
    if (flag === undefined) continue;
    expect(flagDeploymentForSelector(flag.namespace, "beta")).toBeDefined();
  }
  for (const flag of managedFlagInventory.flags) {
    if (flag.type !== "boolean") continue;
    if (flagDeploymentForSelector(flag.namespace, "beta") !== undefined) {
      continue;
    }
    const betaExceptions = (flag.defaultOffExceptions ?? []).filter(
      (exception) => exception.environment === "beta",
    );
    expect(betaExceptions).toEqual([]);
  }
});

test.each(["beta", "prod"])(
  "retires the removed Scout report action flag in %s",
  (environment) => {
    const key = "scout_support_report_action_enabled";
    const flags = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      environment,
      "scout",
    );
    expect(flags.some((flag) => flag.key === key)).toBe(false);
    expect(retiredFlagDeclarations).toContainEqual({
      environment,
      namespace: "scout",
      key,
    });
  },
);

test("retires The Storm companions and storm-brain conversation flags in prod", () => {
  for (const [namespace, key] of [
    ["the-storm", "the-storm-companions-enabled"],
    ["storm", "storm-brain-conversation-enabled"],
    ["storm", "storm-brain-conversation-model"],
  ] as const) {
    const flags = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      namespace,
    );
    expect(flags.some((flag) => flag.key === key)).toBe(false);
    expect(retiredFlagDeclarations).toContainEqual({
      environment: "prod",
      namespace,
      key,
    });
  }
});

function assertGloballyEnabledBooleanFlag(
  namespace: Parameters<typeof materializeManagedNamespaceEnvironment>[2],
  key: Parameters<typeof managedBooleanDefault>[0],
  expectedMeta?: Record<string, unknown>,
): void {
  for (const environment of ["beta", "prod"] as const) {
    const flag = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      environment,
      namespace,
    ).find((candidate) => candidate.key === key);
    if (flag?.type !== "boolean") {
      throw new Error(`${key} missing in ${environment}`);
    }
    expect(flag).toMatchObject({
      ...expectedMeta,
      type: "boolean",
      default: true,
      rollouts: [],
      rules: [],
      thresholdRollouts: [],
    });
    expect(classifyManagedBoolean(flag)).toBe("on");
    expect(managedBooleanDefault(key, environment)).toBe(true);
    expect(flag.defaultOffExceptions ?? []).toEqual([]);
  }
}

const streambotMusicFlags = [
  "streambot-music-catalog-enabled",
  "streambot-spotify-links-enabled",
  "streambot-playlists-enabled",
] as const;

test.each(streambotMusicFlags)(
  "enables Streambot music and playlists globally in beta and prod for %s",
  (key) => {
    assertGloballyEnabledBooleanFlag("streambot", key);
  },
);

const streambotEsportsFlags = [
  "streambot-lol-esports-enabled",
  "streambot-lol-autoplay-enabled",
];

test.each(streambotEsportsFlags)(
  "enables %s globally in streambot/prod without overridden base guild rollouts",
  (key) => {
    const base = managedFlagInventory.flags.find((flag) => flag.key === key);
    expect(base?.rollouts).toEqual([]);
    const prod = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      "streambot",
    ).find((flag) => flag.key === key);
    expect(prod).toMatchObject({
      type: "boolean",
      default: true,
      rollouts: [],
      rules: [],
      thresholdRollouts: [],
    });
  },
);

function inventory(overrides: unknown[] = []) {
  return {
    version: 3,
    namespaces: [
      {
        key: "test",
        name: "Test",
        description: "Test namespace.",
      },
    ],
    environments: [
      { key: "beta", overrides },
      { key: "prod", overrides: [] },
    ],
    flags: [
      {
        key: "example",
        owner: "test",
        namespace: "test",
        source: "test",
        purpose: "Exercise environment overrides.",
        type: "variant",
        default: "sol",
        rollouts: [],
        rules: [],
        thresholdRollouts: [],
      },
    ],
    exemptions: [],
  };
}

const fullOverride = {
  key: "example",
  type: "variant",
  default: "luna",
  rollouts: [],
  rules: [],
  thresholdRollouts: [],
};

function exploreModel(environment: string) {
  return materializeManagedNamespaceEnvironment(
    managedFlagInventory,
    environment,
    "scout",
  ).find((flag) => flag.key === "scout-explore-model")?.default;
}

function scoutPolicyFlag(environment: string, key: string) {
  const flag = materializeManagedNamespaceEnvironment(
    managedFlagInventory,
    environment,
    "scout",
  ).find((candidate) => candidate.key === key);
  if (flag === undefined) throw new Error(`Scout policy flag missing: ${key}`);
  return flag;
}

function verifySportsGlobalProd(): void {
  const sports = managedFlagInventory.flags.find(
    (flag) => flag.key === "streambot-sports-streaming-enabled",
  );
  if (sports === undefined) throw new Error("Streambot sports flag missing");
  expect(sports.default).toBe(true);
  expect(sports.rollouts).toEqual([]);
  const prod = materializeManagedNamespaceEnvironment(
    managedFlagInventory,
    "prod",
    "streambot",
  ).find((flag) => flag.key === "streambot-sports-streaming-enabled");
  expect(prod).toMatchObject({
    type: "boolean",
    default: true,
    rollouts: [],
    rules: [],
    thresholdRollouts: [],
  });
}

function verifyRwfEnabledInProd(key: string): void {
  const flag = materializeManagedNamespaceEnvironment(
    managedFlagInventory,
    "prod",
    "the-storm",
  ).find((candidate) => candidate.key === key);
  expect(flag).toMatchObject({ default: true, rollouts: [] });
}

describe("ManagedFlagInventorySchema", () => {
  test.each(["beta", "prod"])(
    "enables Riot account linking globally in %s with an enabled outage default",
    (environment) => {
      const flag = scoutPolicyFlag(environment, "riot_account_linking_enabled");
      if (flag.type !== "boolean") throw new Error("Expected a boolean flag");
      expect(flag).toMatchObject({
        default: true,
        rollouts: [],
        rules: [],
        thresholdRollouts: [],
      });
      expect(classifyManagedBoolean(flag)).toBe("on");
      expect(
        managedBooleanDefault("riot_account_linking_enabled", environment),
      ).toBe(true);
      expect(flag.defaultOffExceptions ?? []).toEqual([]);
    },
  );

  test(
    "enables Streambot sports globally in prod without overridden base guild rollouts",
    verifySportsGlobalProd,
  );

  test("enables Arcade globally in arcade/prod without redundant prod overrides", () => {
    const production = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      "arcade",
    );
    expect(production).toHaveLength(5);
    for (const flag of production) {
      expect(flag).toMatchObject({
        type: "boolean",
        default: true,
        rollouts: [],
        rules: [],
        thresholdRollouts: [],
      });
      const declared = managedFlagInventory.flags.find(
        ({ key }) => key === flag.key,
      );
      expect(declared).toMatchObject({
        default: true,
        rollouts: [],
      });
    }
  });

  test("uses Luna in both managed environments aligned with live Scout", () => {
    expect(exploreModel("beta")).toBe("gpt-6-luna");
    expect(exploreModel("prod")).toBe("gpt-6-luna");
    expect(() =>
      materializeManagedNamespaceEnvironment(
        managedFlagInventory,
        "default",
        "scout",
      ),
    ).toThrow(/unknown managed environment/);
    expect(managedFlagNamespaces).toEqual([
      "delivery",
      "media",
      "arcade",
      "tracker",
      "woodpecker",
      "scout",
      "streambot",
      "starlight-karma-bot",
      "temporal",
      "alert-dashboard",
      "the-storm",
      "storm",
      "golink",
      "feeds",
      "mail",
      "errors",
      "artifacts",
      "browser",
      "analytics",
      "experiments",
      "tasknotes",
      "test-engine",
      "orange",
      "charts",
      "antispam",
      "finance",
      "mailbox",
      "support",
    ]);
    expect(
      materializeManagedNamespaceEnvironment(
        managedFlagInventory,
        "prod",
        "scout",
      ).map((flag) => flag.key),
    ).toContain("scout-temporal-call-graph-tracing");
    expect(
      materializeManagedNamespaceEnvironment(
        managedFlagInventory,
        "prod",
        "temporal",
      ).map((flag) => flag.key),
    ).toContain("temporal-call-graph-tracing");
  });

  test("enables Dares only for the beta guild", () => {
    const betaFlag = scoutPolicyFlag("beta", "dares_enabled");
    expect(betaFlag.default).toBe(false);
    expect(betaFlag.rollouts).toEqual([
      expect.objectContaining({
        segmentKey: "scout-guild-1337623164146155593",
        result: true,
      }),
    ]);

    const prodFlag = scoutPolicyFlag("prod", "dares_enabled");
    expect(prodFlag.default).toBe(false);
    expect(prodFlag.rollouts).toEqual([]);
  });

  test("enables Explore confirmations while keeping unavailable Scout surfaces off in prod", () => {
    expect(scoutPolicyFlag("prod", "explore_creation_enabled")).toMatchObject({
      default: true,
      rollouts: [],
    });

    for (const key of [
      "hall_of_fame_enabled",
      "challenge_runs_enabled",
      "voice_assistant_enabled",
    ]) {
      expect(scoutPolicyFlag("prod", key)).toMatchObject({
        default: false,
        rollouts: [],
      });
    }
    expect(
      managedFlagInventory.flags.some(
        (flag) => flag.key === "mvp_votes_enabled",
      ),
    ).toBe(false);
  });
});

describe("Managed flag inventory validation", () => {
  test("enables Scout Client capture and recovery in beta and leaves production to an owner-first Flags rollout", () => {
    for (const key of [
      "scout_client_ingestion",
      "scout_client_result_recovery",
    ] as const) {
      const declared = managedFlagInventory.flags.find(
        (flag) => flag.key === key,
      );
      if (declared?.type !== "boolean") throw new Error(`${key} missing`);
      expect(declared.default).toBe(false);
      expect(scoutPolicyFlag("beta", key)).toMatchObject({
        default: true,
        rollouts: [],
        rules: [],
        thresholdRollouts: [],
      });
      // Production stays off in this declaration. Reconciliation never
      // overwrites live targeting, so the owner, owner's-server and everyone
      // steps are operator Flags changes taken on evidence.
      const production = scoutPolicyFlag("prod", key);
      if (production.type !== "boolean") throw new Error(`${key} type`);
      expect(production).toMatchObject({
        default: false,
        rollouts: [],
        rules: [],
        thresholdRollouts: [],
      });
      expect(classifyManagedBoolean(production)).toBe("off");
      expect(managedBooleanDefault(key, "prod")).toBe(false);
      expect(managedBooleanDefault(key, "beta")).toBe(true);
      expect(declared.defaultOffExceptions).toEqual([
        expect.objectContaining({
          environment: "prod",
          issue: "AI-553",
          reason: expect.stringContaining(
            "Production rollout gated on owner-first evidence (AI-553)",
          ),
          enableWhen: expect.stringMatching(
            /^1\. .*2\. .*3\. Owner only: .*4\. Owner's server, then everyone: /u,
          ),
        }),
      ]);
    }
  });

  test("accepts every released Scout Client build by default", () => {
    expect(
      materializeManagedNamespaceEnvironment(
        managedFlagInventory,
        "prod",
        "scout",
      ).find((flag) => flag.key === "scout-client-minimum-version"),
    ).toMatchObject({ type: "variant", default: "0.1.0", rollouts: [] });
  });

  test("keeps Scout evidence recovery on in beta and off in prod, apart from the client flag", () => {
    const key = "scout-evidence-recovery-enabled";
    expect(managedBooleanDefault(key, "beta")).toBe(true);
    expect(managedBooleanDefault(key, "prod")).toBe(false);
    expect(scoutPolicyFlag("prod", key)).toMatchObject({
      rollouts: [],
      rules: [],
      thresholdRollouts: [],
    });
    expect(
      managedFlagInventory.flags
        .find((flag) => flag.key === key)
        ?.defaultOffExceptions?.map((exception) => exception.environment),
    ).toEqual(["prod"]);
  });

  test("materializes a full-state environment override", () => {
    const parsed = ManagedFlagInventorySchema.parse(inventory([fullOverride]));
    expect(
      materializeManagedNamespaceEnvironment(parsed, "beta", "test")[0]
        ?.default,
    ).toBe("luna");
    expect(
      materializeManagedNamespaceEnvironment(parsed, "prod", "test")[0]
        ?.default,
    ).toBe("sol");
    expect(() =>
      materializeManagedNamespaceEnvironment(parsed, "prod", "unknown"),
    ).toThrow(/unknown managed namespace/);
  });

  test("rejects duplicate, unknown, and empty namespaces", () => {
    const duplicate = inventory();
    duplicate.namespaces.push({
      key: "test",
      name: "Duplicate",
      description: "Duplicate namespace.",
    });
    expect(ManagedFlagInventorySchema.safeParse(duplicate).success).toBe(false);

    const unknown = inventory();
    const unknownFlag = unknown.flags[0];
    if (unknownFlag === undefined) throw new Error("test inventory is empty");
    unknownFlag.namespace = "unknown";
    expect(ManagedFlagInventorySchema.safeParse(unknown).success).toBe(false);

    const empty = inventory();
    empty.namespaces.push({
      key: "empty",
      name: "Empty",
      description: "Empty namespace.",
    });
    expect(ManagedFlagInventorySchema.safeParse(empty).success).toBe(false);
  });

  test("rejects duplicate environments", () => {
    const value = inventory();
    value.environments[1] = { key: "beta", overrides: [] };
    expect(ManagedFlagInventorySchema.safeParse(value).success).toBe(false);
  });

  test("rejects unknown and duplicate override keys", () => {
    expect(
      ManagedFlagInventorySchema.safeParse(
        inventory([{ ...fullOverride, key: "unknown" }]),
      ).success,
    ).toBe(false);
    expect(
      ManagedFlagInventorySchema.safeParse(
        inventory([fullOverride, fullOverride]),
      ).success,
    ).toBe(false);
  });

  test("rejects type mismatches and partial behavioral overrides", () => {
    expect(
      ManagedFlagInventorySchema.safeParse(
        inventory([{ ...fullOverride, type: "boolean", default: true }]),
      ).success,
    ).toBe(false);
    expect(
      ManagedFlagInventorySchema.safeParse(
        inventory([{ key: "example", type: "variant", default: "luna" }]),
      ).success,
    ).toBe(false);
  });

  test("rejects empty variant keys before Flags seed validation", () => {
    const value = inventory();
    const flag = value.flags[0];
    if (flag === undefined) throw new Error("test inventory is empty");
    flag.default = "";
    expect(ManagedFlagInventorySchema.safeParse(value).success).toBe(false);
    expect(
      ManagedFlagInventorySchema.safeParse(
        inventory([{ ...fullOverride, default: "" }]),
      ).success,
    ).toBe(false);
  });

  test("rejects runtimeManaged on boolean flags and allows it on variant flags", () => {
    const valid = inventory();
    const variantFlag = valid.flags[0];
    if (variantFlag === undefined) throw new Error("test inventory is empty");
    Object.assign(variantFlag, { runtimeManaged: true });
    expect(ManagedFlagInventorySchema.safeParse(valid).success).toBe(true);

    const base = inventory();
    const invalid = {
      ...base,
      flags: [
        ...base.flags,
        {
          key: "bool-flag",
          owner: "test",
          namespace: "test",
          source: "test",
          purpose: "Reject runtimeManaged on booleans.",
          type: "boolean",
          default: true,
          rollouts: [],
          rules: [],
          thresholdRollouts: [],
          runtimeManaged: true,
        },
      ],
    };
    expect(ManagedFlagInventorySchema.safeParse(invalid).success).toBe(false);
  });

  test("generated flag keys match managed-flag-inventory.json", async () => {
    const { generateFlagTypesSource } =
      await import("../scripts/generate-flag-types.ts");
    const generatedOnDisk = await Bun.file(
      new URL("managed-flag-keys.generated.ts", import.meta.url),
    ).text();
    const expected = await generateFlagTypesSource();
    expect(generatedOnDisk).toBe(expected);
  });
});

describe("The Storm gameplay and IP enforcement rollout", () => {
  test("activates production gameplay features directly in prod-only the-storm catalog", () => {
    for (const [namespace, keys] of [
      [
        "the-storm",
        ["the-storm-merchant-enabled", "the-storm-beginners-luck-enabled"],
      ],
    ] as const) {
      const flags = materializeManagedNamespaceEnvironment(
        managedFlagInventory,
        "prod",
        namespace,
      );
      for (const key of keys) {
        expect(flags.find((flag) => flag.key === key)).toMatchObject({
          default: true,
        });
        expect(
          managedFlagInventory.flags.find((flag) => flag.key === key),
        ).toMatchObject({ default: true });
      }
    }
  });

  test("keeps explicit production decision for the-storm-ip-enforcement-enabled", () => {
    const key = "the-storm-ip-enforcement-enabled";
    const declared = managedFlagInventory.flags.find(
      (flag) => flag.key === key,
    );
    expect(declared).toMatchObject({ default: false, rollouts: [] });

    const prod = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      "the-storm",
    ).find((flag) => flag.key === key);
    expect(prod).toMatchObject({ default: false, rollouts: [] });
  });
});

describe("The Storm production gameplay rollout", () => {
  test.each([
    ["the-storm-staff-tools-enabled", "the-storm"],
    ["the-storm-identity-enabled", "the-storm"],
    ["the-storm-letters-enabled", "the-storm"],
    ["the-storm-snd-candidate-visits-enabled", "the-storm"],
    ["the-storm-snd-host-settings-enabled", "the-storm"],
    ["the-storm-rwf-recording-archive-enabled", "temporal"],
    ["storm-map-pictures-enabled", "temporal"],
    ["the-storm-grave-labels-enabled", "the-storm"],
    ["the-storm-game-announcements-enabled", "the-storm"],
    ["the-storm-seasonal-events-enabled", "the-storm"],
    ["the-storm-seasonal-presence-enabled", "the-storm"],
    ["the-storm-seasonal-announcements-enabled", "temporal"],
  ])("enables %s directly in its prod-only catalog", (key, namespace) => {
    expect(
      managedFlagInventory.flags.find((flag) => flag.key === key),
    ).toMatchObject({ default: true, rollouts: [] });

    const prod = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      namespace,
    ).find((flag) => flag.key === key);
    expect(prod).toMatchObject({ default: true, rollouts: [] });
  });
});

describe("Red Warfare Search and Destroy rollout", () => {
  test("retires all 15 legacy rwf/rwfbots alias keys and unused media flags in prod", () => {
    const stormFlags = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      "the-storm",
    );
    expect(
      stormFlags.filter(
        (flag) =>
          flag.key.startsWith("the-storm-rwf-") ||
          flag.key.startsWith("the-storm-rwfbots-"),
      ),
    ).toEqual([]);
    for (const key of [
      "the-storm-rwf-enabled",
      "the-storm-rwf-kits-enabled",
      "the-storm-rwf-killstreaks-enabled",
      "the-storm-rwf-candidate-visits-enabled",
      "the-storm-rwf-host-settings-enabled",
      "the-storm-rwf-match-flow-enabled",
      "the-storm-rwf-carry-over-enabled",
      "the-storm-rwf-death-feed-enabled",
      "the-storm-rwf-team-chat-enabled",
      "the-storm-rwf-spectator-tools-enabled",
      "the-storm-rwf-bomb-effects-enabled",
      "the-storm-rwf-stats-enabled",
      "the-storm-rwfbots-chat-enabled",
      "the-storm-rwfbots-learning-enabled",
      "the-storm-rwfbots-bonding-enabled",
    ]) {
      expect(retiredFlagDeclarations).toContainEqual({
        environment: "prod",
        namespace: "the-storm",
        key,
      });
    }
    const mediaFlags = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      "media",
    );
    for (const key of [
      "media-plex-event-hints-enabled",
      "media-shared-announcements-enabled",
      "media-shared-announcements-upgrades",
    ]) {
      expect(mediaFlags.some((flag) => flag.key === key)).toBe(false);
      expect(retiredFlagDeclarations).toContainEqual({
        environment: "prod",
        namespace: "media",
        key,
      });
    }
  });

  test("opens /snd join directly in prod-only the-storm catalog", () => {
    const key = "the-storm-snd-enabled";
    expect(
      managedFlagInventory.flags.find((flag) => flag.key === key),
    ).toMatchObject({
      namespace: "the-storm",
      type: "boolean",
      default: true,
      rollouts: [],
    });

    verifyRwfEnabledInProd(key);
  });

  test("lets bots talk directly in prod-only the-storm catalog", () => {
    const key = "the-storm-sndbots-chat-enabled";
    expect(
      managedFlagInventory.flags.find((flag) => flag.key === key),
    ).toMatchObject({
      namespace: "the-storm",
      source: "the-storm-sndbots-chat",
      type: "boolean",
      default: true,
      rollouts: [],
    });

    verifyRwfEnabledInProd(key);
  });

  test("keeps learned Trooper control off until its accepted bundle is shipped", () => {
    const key = "the-storm-sndbots-learning-enabled";
    expect(
      managedFlagInventory.flags.find((flag) => flag.key === key),
    ).toMatchObject({
      namespace: "the-storm",
      source: "the-storm-sndbots-learning",
      type: "boolean",
      default: false,
      rollouts: [],
    });
    for (const environment of ["beta", "prod"]) {
      const flag = materializeManagedNamespaceEnvironment(
        managedFlagInventory,
        environment,
        "the-storm",
      ).find((candidate) => candidate.key === key);
      expect(flag?.default).toBe(false);
      expect(flag?.rollouts).toEqual([]);
    }
  });

  test("enables bot-player bonding globally in beta and production", () => {
    assertGloballyEnabledBooleanFlag(
      "the-storm",
      "the-storm-sndbots-bonding-enabled",
      {
        owner: "the-storm",
        namespace: "the-storm",
        source: "the-storm-sndbots-bonding",
      },
    );
  });
});

describe("The Storm two-stage chat moderation rollout", () => {
  test.each(["beta", "prod"])(
    "enables async chat moderation globally in %s",
    (environment) => {
      const flag = materializeManagedNamespaceEnvironment(
        managedFlagInventory,
        environment,
        "the-storm",
      ).find(
        (candidate) =>
          candidate.key === "the-storm-async-chat-moderation-enabled",
      );
      if (flag?.type !== "boolean") throw new Error("Expected a boolean flag");
      expect(flag).toMatchObject({
        default: true,
        rollouts: [],
        rules: [],
        thresholdRollouts: [],
      });
      expect(classifyManagedBoolean(flag)).toBe("on");
      expect(
        managedBooleanDefault(
          "the-storm-async-chat-moderation-enabled",
          environment,
        ),
      ).toBe(true);
    },
  );
});

describe("Golink first-party rollout", () => {
  test.each([
    "golink-dynamic-aliases-enabled",
    "golink-writes-enabled",
    "golink-telemetry-enabled",
  ] as const)("enables %s globally in beta and prod", (key) => {
    assertGloballyEnabledBooleanFlag("golink", key, {
      owner: "golink",
      namespace: "golink",
      source: "golink",
    });
  });
});

describe("Hub alert email single-sender cutover", () => {
  test("enables alert-dashboard-email-enabled globally in beta and prod", () => {
    assertGloballyEnabledBooleanFlag(
      "alert-dashboard",
      "alert-dashboard-email-enabled",
      {
        owner: "alert-dashboard",
        namespace: "alert-dashboard",
        source: "alert-dashboard",
      },
    );
  });
});

describe("Temporal Renovate LLM delta enrichment rollout", () => {
  test("enables temporal-renovate-llm-delta-enabled globally in beta and prod", () => {
    assertGloballyEnabledBooleanFlag(
      "temporal",
      "temporal-renovate-llm-delta-enabled",
      {
        owner: "temporal",
        namespace: "temporal",
        source: "temporal",
      },
    );
  });
});

describe("Temporal weighted round-robin PR code review rollout", () => {
  test("enables temporal-code-review-enabled and configures default SWRR weights in beta and prod", () => {
    assertGloballyEnabledBooleanFlag(
      "temporal",
      "temporal-code-review-enabled",
      {
        owner: "temporal",
        namespace: "temporal",
        source: "code",
      },
    );

    for (const environment of ["beta", "prod"] as const) {
      const settings = materializeManagedNamespaceEnvironment(
        managedFlagInventory,
        environment,
        "temporal",
      ).find((candidate) => candidate.key === "temporal-code-review-settings");
      if (settings?.type !== "variant") {
        throw new Error(
          `temporal-code-review-settings missing in ${environment}`,
        );
      }
      expect(settings).toMatchObject({
        owner: "temporal",
        namespace: "temporal",
        source: "code",
        type: "variant",
        rollouts: [],
        rules: [],
        thresholdRollouts: [],
      });
      expect(JSON.parse(settings.default)).toEqual({
        weights: {
          coderabbit: 4,
          codex: 10,
          cubic: 2,
          codeant: 1,
          qodo: 1,
          greptile: 10,
        },
        quotaCooldownSeconds: 3600,
        timeoutCooldownSeconds: 900,
        requestRetrySeconds: 720,
        providerTimeoutSeconds: 1500,
      });
    }
  });
});

describe("Scheduled reports auto-remediation and quiet-clear digest rollout", () => {
  test("enables temporal-report-auto-remediation-enabled globally in beta and prod", () => {
    assertGloballyEnabledBooleanFlag(
      "temporal",
      "temporal-report-auto-remediation-enabled",
      {
        owner: "temporal",
        namespace: "temporal",
        source: "temporal",
      },
    );
  });

  test("enables alert-dashboard-daily-digest-quiet-clear globally in beta and prod", () => {
    assertGloballyEnabledBooleanFlag(
      "alert-dashboard",
      "alert-dashboard-daily-digest-quiet-clear",
      {
        owner: "alert-dashboard",
        namespace: "alert-dashboard",
        source: "alert-dashboard",
      },
    );
  });

  test("enables the Hub CI dashboard globally in beta and prod", () => {
    assertGloballyEnabledBooleanFlag(
      "alert-dashboard",
      "alert-dashboard-ci-jobs-enabled",
      {
        owner: "alert-dashboard",
        namespace: "alert-dashboard",
        source: "alert-dashboard",
      },
    );
  });

  test("hides the standalone Agents console globally in beta and prod", () => {
    assertGloballyEnabledBooleanFlag(
      "alert-dashboard",
      "alert-dashboard-agents-console-hidden",
      {
        owner: "alert-dashboard",
        namespace: "alert-dashboard",
        source: "alert-dashboard",
      },
    );
  });

  test("preserves temporal-daily-report-notifications-enabled prod override and beta exception", () => {
    expect(
      managedBooleanDefault(
        "temporal-daily-report-notifications-enabled",
        "prod",
      ),
    ).toBe(true);
    expect(
      managedBooleanDefault(
        "temporal-daily-report-notifications-enabled",
        "beta",
      ),
    ).toBe(false);
  });

  test("keeps SeaweedFS lifecycle enforcer base defaults fail-closed while prod deletes only allowlisted buckets", () => {
    const baseMode = managedFlagInventory.flags.find(
      (flag) => flag.key === "seaweedfs-lifecycle-enforcer-mode",
    );
    const baseBuckets = managedFlagInventory.flags.find(
      (flag) => flag.key === "seaweedfs-lifecycle-enforcer-buckets",
    );
    expect(baseMode?.default).toBe("report");
    expect(baseBuckets?.default).toBe("*");

    const prodFlags = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      "temporal",
    );
    expect(
      prodFlags.find((flag) => flag.key === "seaweedfs-lifecycle-enforcer-mode")
        ?.default,
    ).toBe("delete");
    expect(
      prodFlags.find(
        (flag) => flag.key === "seaweedfs-lifecycle-enforcer-buckets",
      )?.default,
    ).toBe(
      "ci-handoff,llm-archive,private-sjer-red,public-sjer-red,streambot-voice-captures,test-engine,scout-support-prod",
    );
  });
});

describe("Delivery artifact retention flags", () => {
  test("deletes only in prod, with bounded caps, and reports by default", () => {
    const prodFlags = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      "temporal",
    );
    expect(
      Object.fromEntries(
        prodFlags
          .filter((flag) => flag.key.startsWith("delivery-artifact-retention-"))
          .map((flag) => [flag.key, flag.default]),
      ),
    ).toEqual({
      "delivery-artifact-retention-mode": "delete",
      "delivery-artifact-retention-max-deletes": "1500",
      "delivery-artifact-retention-max-delete-bytes": "150000000000",
    });
    expect(
      managedFlagInventory.flags.find(
        (flag) => flag.key === "delivery-artifact-retention-mode",
      )?.default,
    ).toBe("report");
  });
});

describe("Autonomous Merge Train flags", () => {
  test("declares merge trains on, with the live settings, in alert-dashboard/prod", () => {
    const prodFlags = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      "alert-dashboard",
    );
    const enabled = prodFlags.find(
      (candidate) => candidate.key === "merge-train-enabled",
    );
    if (enabled?.type !== "boolean") {
      throw new Error("merge-train-enabled missing in alert-dashboard/prod");
    }
    expect(enabled).toMatchObject({
      owner: "alert-dashboard",
      namespace: "alert-dashboard",
      source: "merge",
      type: "boolean",
      default: true,
      rollouts: [],
      rules: [],
      thresholdRollouts: [],
    });
    expect(classifyManagedBoolean(enabled)).toBe("on");
    expect(managedBooleanDefault("merge-train-enabled", "prod")).toBe(true);
    expect(enabled.defaultOffExceptions).toBeUndefined();

    const settings = prodFlags.find(
      (candidate) => candidate.key === "merge-train-settings",
    );
    if (settings?.type !== "variant") {
      throw new Error("merge-train-settings missing in alert-dashboard/prod");
    }
    expect(settings).toMatchObject({
      owner: "alert-dashboard",
      namespace: "alert-dashboard",
      source: "merge",
      type: "variant",
      rollouts: [],
      rules: [],
      thresholdRollouts: [],
    });
    expect(JSON.parse(settings.default)).toEqual({
      coalesceWindowSeconds: 30,
      maxBatchSize: 25,
      maxPrsPerTrain: 25,
      speculativeOverlap: true,
      trainFirst: true,
    });

    for (const [key, source] of [
      ["merge-train-flake-retry-enabled", "merge"],
      ["agent-owner-wakeup-enabled", "agents"],
    ] as const) {
      const flag = prodFlags.find((candidate) => candidate.key === key);
      if (flag?.type !== "boolean") {
        throw new Error(`${key} missing in alert-dashboard/prod`);
      }
      expect(flag).toMatchObject({
        owner: "alert-dashboard",
        namespace: "alert-dashboard",
        source,
        type: "boolean",
        default: true,
      });
      expect(managedBooleanDefault(key, "prod")).toBe(true);
    }

    const woodpeckerProd = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      "woodpecker",
    );
    for (const key of [
      "woodpecker-merge-train-first-enabled",
      "woodpecker-merge-train-browser-gate-enabled",
      "woodpecker-merge-train-image-smoke-enabled",
    ] as const) {
      const flag = woodpeckerProd.find((candidate) => candidate.key === key);
      if (flag?.type !== "boolean") {
        throw new Error(`${key} missing in woodpecker/prod`);
      }
      expect(flag.default).toBe(true);
      expect(flag.defaultOffExceptions).toBeUndefined();
      expect(managedBooleanDefault(key, "prod")).toBe(true);
    }

    const temporalProd = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      "temporal",
    );
    const temporalWakeup = temporalProd.find(
      (candidate) => candidate.key === "temporal-owner-wakeup-enabled",
    );
    if (temporalWakeup?.type !== "boolean") {
      throw new Error("temporal-owner-wakeup-enabled missing in temporal/prod");
    }
    expect(temporalWakeup).toMatchObject({
      owner: "platform",
      namespace: "temporal",
      source: "agents",
      type: "boolean",
      default: true,
    });
  });
});

describe("Orange categorization rollout", () => {
  test.each([
    "orange-categorization-enabled",
    "orange-custom-categories-enabled",
    "orange-article-enrichment-enabled",
  ] as const)("enables %s globally in orange/prod", (key) => {
    const flag = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      "prod",
      "orange",
    ).find((candidate) => candidate.key === key);
    if (flag?.type !== "boolean") {
      throw new Error(`${key} missing in orange/prod`);
    }
    expect(flag).toMatchObject({
      owner: "orange",
      namespace: "orange",
      source: "code",
      type: "boolean",
      default: true,
      rollouts: [],
      rules: [],
      thresholdRollouts: [],
    });
    expect(classifyManagedBoolean(flag)).toBe("on");
    expect(managedBooleanDefault(key, "prod")).toBe(true);
    expect(flag.defaultOffExceptions ?? []).toEqual([]);
  });
});
