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
