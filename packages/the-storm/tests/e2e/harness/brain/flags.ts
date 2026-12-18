import { z } from "zod";

export const ProdDeploymentSchema = z.enum([
  "minecraft/tsmc",
  "the-storm/prod",
]);

export function isCredentiallessFlagsRequest(request: Request): boolean {
  return request.headers.get("authorization") === null;
}

/** Enable the server-scoped Stargate flag only in disposable acceptance servers. */
export function stargatesEvaluation(
  body: unknown,
  request: Request,
): Response | undefined {
  const evaluation = z
    .strictObject({
      deployment: ProdDeploymentSchema,
      key: z.literal("the-storm-stargates-enabled"),
      context: z.strictObject({ server: z.literal("the-storm-server") }),
    })
    .safeParse(body);
  return evaluation.success && isCredentiallessFlagsRequest(request)
    ? Response.json({ enabled: true })
    : undefined;
}

/** Per-player expansion flags in the disposable Flags double. */
export function expansionEvaluation(
  body: unknown,
  request: Request,
  flags: { screeningEnabled: boolean; clientSurfacesEnabled: boolean },
): Response | undefined {
  const expansion = z
    .strictObject({
      deployment: ProdDeploymentSchema,
      key: z.enum([
        "the-storm-staff-tools-enabled",
        "the-storm-identity-enabled",
        "the-storm-letters-enabled",
        "the-storm-ip-enforcement-enabled",
        "the-storm-analytics-enabled",
        "the-storm-content-safety-enabled",
        "the-storm-async-chat-moderation-enabled",
        "the-storm-anticheat-corrections-enabled",
        "the-storm-game-announcements-enabled",
        "the-storm-grave-labels-enabled",
        "the-storm-client-surfaces-enabled",
        "the-storm-seasonal-events-enabled",
        "the-storm-seasonal-presence-enabled",
      ]),
      context: z.strictObject({ user: z.uuid() }),
    })
    .safeParse(body);
  return expansion.success && isCredentiallessFlagsRequest(request)
    ? Response.json({
        enabled:
          ![
            "the-storm-ip-enforcement-enabled",
            "the-storm-anticheat-corrections-enabled",
          ].includes(expansion.data.key) &&
          (flags.screeningEnabled ||
            expansion.data.key !== "the-storm-content-safety-enabled") &&
          (flags.clientSurfacesEnabled ||
            expansion.data.key !== "the-storm-client-surfaces-enabled"),
      })
    : undefined;
}

const rwfFeatureCanonicalMap = {
  "the-storm-rwf-match-flow-enabled": "the-storm-snd-match-flow-enabled",
  "the-storm-rwf-carry-over-enabled": "the-storm-snd-carry-over-enabled",
  "the-storm-rwf-death-feed-enabled": "the-storm-snd-death-feed-enabled",
  "the-storm-rwf-team-chat-enabled": "the-storm-snd-team-chat-enabled",
  "the-storm-rwf-spectator-tools-enabled":
    "the-storm-snd-spectator-tools-enabled",
  "the-storm-rwf-bomb-effects-enabled": "the-storm-snd-bomb-effects-enabled",
  "the-storm-rwf-stats-enabled": "the-storm-snd-stats-enabled",
  "the-storm-rwf-host-settings-enabled": "the-storm-snd-host-settings-enabled",
  "the-storm-rwf-candidate-visits-enabled":
    "the-storm-snd-candidate-visits-enabled",
  "the-storm-snd-match-flow-enabled": "the-storm-snd-match-flow-enabled",
  "the-storm-snd-carry-over-enabled": "the-storm-snd-carry-over-enabled",
  "the-storm-snd-death-feed-enabled": "the-storm-snd-death-feed-enabled",
  "the-storm-snd-team-chat-enabled": "the-storm-snd-team-chat-enabled",
  "the-storm-snd-spectator-tools-enabled":
    "the-storm-snd-spectator-tools-enabled",
  "the-storm-snd-bomb-effects-enabled": "the-storm-snd-bomb-effects-enabled",
  "the-storm-snd-stats-enabled": "the-storm-snd-stats-enabled",
  "the-storm-snd-host-settings-enabled": "the-storm-snd-host-settings-enabled",
  "the-storm-snd-candidate-visits-enabled":
    "the-storm-snd-candidate-visits-enabled",
  "the-storm-rwf-restart-enabled": "the-storm-snd-restart-enabled",
  "the-storm-rwf-bot-cheats-enabled": "the-storm-snd-bot-cheats-enabled",
  "the-storm-snd-restart-enabled": "the-storm-snd-restart-enabled",
  "the-storm-snd-bot-cheats-enabled": "the-storm-snd-bot-cheats-enabled",
} as const;

export type CanonicalRwfFeature =
  (typeof rwfFeatureCanonicalMap)[keyof typeof rwfFeatureCanonicalMap];

/** The managed Red Warfare match feature flags, server-wide. */
export const rwfFeatureFlags = [
  "the-storm-snd-match-flow-enabled",
  "the-storm-snd-carry-over-enabled",
  "the-storm-snd-death-feed-enabled",
  "the-storm-snd-team-chat-enabled",
  "the-storm-snd-spectator-tools-enabled",
  "the-storm-snd-bomb-effects-enabled",
  "the-storm-snd-stats-enabled",
  "the-storm-snd-host-settings-enabled",
  "the-storm-snd-candidate-visits-enabled",
  "the-storm-snd-restart-enabled",
  "the-storm-snd-bot-cheats-enabled",
] as const;

export type RwfFeature = (typeof rwfFeatureFlags)[number];

const RwfFeatureFlagInputSchema = z.strictObject({
  deployment: ProdDeploymentSchema,
  key: z.enum([
    "the-storm-rwf-match-flow-enabled",
    "the-storm-rwf-carry-over-enabled",
    "the-storm-rwf-death-feed-enabled",
    "the-storm-rwf-team-chat-enabled",
    "the-storm-rwf-spectator-tools-enabled",
    "the-storm-rwf-bomb-effects-enabled",
    "the-storm-rwf-stats-enabled",
    "the-storm-rwf-host-settings-enabled",
    "the-storm-rwf-candidate-visits-enabled",
    "the-storm-snd-match-flow-enabled",
    "the-storm-snd-carry-over-enabled",
    "the-storm-snd-death-feed-enabled",
    "the-storm-snd-team-chat-enabled",
    "the-storm-snd-spectator-tools-enabled",
    "the-storm-snd-bomb-effects-enabled",
    "the-storm-snd-stats-enabled",
    "the-storm-snd-host-settings-enabled",
    "the-storm-snd-candidate-visits-enabled",
    "the-storm-rwf-restart-enabled",
    "the-storm-rwf-bot-cheats-enabled",
    "the-storm-snd-restart-enabled",
    "the-storm-snd-bot-cheats-enabled",
  ]),
  context: z.strictObject({ world: z.string().min(1) }),
});

/** Evaluates Search and Destroy and bot flags (both legacy rwf and canonical snd keys). */
export function sndEvaluation(
  body: unknown,
  request: Request,
  world: string,
  state: {
    readonly rwfDenied: ReadonlySet<string>;
    readonly rwfFeatures: ReadonlySet<CanonicalRwfFeature>;
    readonly rwfKits: ReadonlySet<string>;
    readonly rwfKillstreaks: ReadonlySet<string>;
  },
): Response | undefined {
  if (!isCredentiallessFlagsRequest(request)) return undefined;
  const botWorld = z
    .strictObject({
      deployment: ProdDeploymentSchema,
      key: z.enum([
        "the-storm-rwfbots-chat-enabled",
        "the-storm-sndbots-chat-enabled",
        "the-storm-rwfbots-bonding-enabled",
        "the-storm-sndbots-bonding-enabled",
      ]),
      context: z.strictObject({ world: z.literal(world) }),
    })
    .safeParse(body);
  if (botWorld.success) return Response.json({ enabled: true });

  const botLearning = z
    .strictObject({
      deployment: ProdDeploymentSchema,
      key: z.enum([
        "the-storm-rwfbots-learning-enabled",
        "the-storm-sndbots-learning-enabled",
      ]),
      context: z.strictObject({
        match: z.uuid(),
        map: z.string().min(1),
        world: z.literal(world),
      }),
    })
    .safeParse(body);
  if (botLearning.success) return Response.json({ enabled: false });

  const playerFlag = z
    .strictObject({
      deployment: ProdDeploymentSchema,
      key: z.enum([
        "the-storm-rwf-kits-enabled",
        "the-storm-snd-kits-enabled",
        "the-storm-rwf-killstreaks-enabled",
        "the-storm-snd-killstreaks-enabled",
      ]),
      context: z.strictObject({ user: z.uuid(), world: z.literal(world) }),
    })
    .safeParse(body);
  if (playerFlag.success) {
    const open = playerFlag.data.key.endsWith("-kits-enabled")
      ? state.rwfKits
      : state.rwfKillstreaks;
    return Response.json({ enabled: open.has(playerFlag.data.context.user) });
  }

  const feature = RwfFeatureFlagInputSchema.safeParse(body);
  if (feature.success && feature.data.context.world === world) {
    return Response.json({
      enabled: state.rwfFeatures.has(rwfFeatureCanonicalMap[feature.data.key]),
    });
  }

  const gate = z
    .strictObject({
      deployment: ProdDeploymentSchema,
      key: z.enum([
        "the-storm-merchant-enabled",
        "the-storm-rwf-enabled",
        "the-storm-snd-enabled",
        "the-storm-survival-enabled",
      ]),
      context: z.strictObject({
        user: z.uuid(),
        world: z.enum(["world", world]),
      }),
    })
    .safeParse(body);
  if (!gate.success) return undefined;
  const denied =
    (gate.data.key === "the-storm-snd-enabled" ||
      gate.data.key === "the-storm-rwf-enabled") &&
    state.rwfDenied.has(gate.data.context.user);
  return Response.json({ enabled: !denied });
}
