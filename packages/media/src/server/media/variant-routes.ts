import type { Hono } from "hono";
import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import type {
  CatalogVariantSuggestionsPort,
  MediaApplication,
} from "#application/ports.ts";
import { parseInput, readJson } from "#server/validation.ts";
import { UpdateUpgradeLockSchema } from "#shared/variants/contract.ts";

const VariantKindSchema = z.enum(["movie", "series"]);
const VariantTmdbIdSchema = z.coerce.number().int().positive();
const OptionalYearSchema = z
  .string()
  .regex(/^\d{4}$/u)
  .transform(Number)
  .optional();

export function registerVariantRoutes(
  app: Hono<{ Variables: { actor: MediaActor; requestId: string } }>,
  dependencies: {
    media: Pick<MediaApplication, "setUpgradeLock">;
    variantSuggestions?: CatalogVariantSuggestionsPort | undefined;
  },
) {
  app.get("/api/v1/catalog/:kind/:tmdbId/variants", async (c) => {
    const kind = parseInput(VariantKindSchema, c.req.param("kind"));
    const tmdbId = parseInput(VariantTmdbIdSchema, c.req.param("tmdbId"));
    const title = parseInput(
      z.string().trim().min(1).max(200).optional(),
      c.req.query("title"),
    );
    const year = parseInput(OptionalYearSchema, c.req.query("year"));
    const forceRefresh = c.req.query("refresh") === "true";
    if (forceRefresh) requireOwner(c.get("actor"));
    if (dependencies.variantSuggestions === undefined) {
      return c.json({
        kind,
        tmdbId,
        cached: false,
        scannedAt: new Date().toISOString(),
        suggestions: [],
      });
    }
    return c.json(
      await dependencies.variantSuggestions.suggest({
        actor: c.get("actor"),
        kind,
        tmdbId,
        title,
        year,
        forceRefresh,
      }),
    );
  });

  app.patch("/api/v1/media/:id/upgrade-lock", async (c) => {
    const input = parseInput(
      UpdateUpgradeLockSchema,
      await readJson(c.req.raw),
    );
    return c.json(
      await dependencies.media.setUpgradeLock(
        c.get("actor"),
        c.req.param("id"),
        input.upgradeLocked,
      ),
    );
  });
}
