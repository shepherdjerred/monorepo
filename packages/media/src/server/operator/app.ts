import { Hono } from "hono";
import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import { IdempotencyKeySchema } from "#infrastructure/commands.ts";
import type { createMediaOperator } from "#infrastructure/operator/service.ts";
import { CreateRequestSchema } from "#shared/contract.ts";
import { MovieRequestV4Schema } from "#shared/movie-editions/lifecycle/lifecycle-v4.ts";
import { SetRuntimeSchema } from "#shared/runtime/contract.ts";
import {
  mediaErrorResponse,
  parseInput,
  readJson,
} from "#server/validation.ts";
import { mediaRequestContext } from "#server/http/request-context.ts";
import { mediaRequestBodyLimit } from "#server/request-body-limit.ts";
import { mediaSecurityHeaders } from "#server/static/security-headers.ts";

const path = "/api/v1/operator";
const OperatorRequestSchema = CreateRequestSchema.omit({
  requesterUserId: true,
});
const OperatorMovieRequestSchema = MovieRequestV4Schema.omit({
  subjectUserId: true,
});
const TargetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("movie"),
    externalId: z.coerce.number().int().positive(),
    seasonNumber: z.undefined(),
  }),
  z.object({
    kind: z.literal("series"),
    externalId: z.coerce.number().int().positive(),
    seasonNumber: z.coerce.number().int().nonnegative().optional(),
  }),
]);

type OperatorRouteDependencies = {
  review: (token: string) => Promise<string | null>;
  service: ReturnType<typeof createMediaOperator>;
  requestsEnabled: () => Promise<boolean>;
  onError: (error: Error, requestId: string) => void;
  afterWrite: () => Promise<void>;
};

/** Serve on pod loopback for Kubernetes port forwarding. */
export function createOperatorApp(dependencies: OperatorRouteDependencies) {
  const { review, service } = dependencies;
  const app = new Hono<{
    Variables: { actor: MediaActor; requestId: string };
  }>();
  app.use(
    mediaSecurityHeaders(),
    mediaRequestBodyLimit,
    mediaRequestContext(dependencies),
  );
  app.onError(mediaErrorResponse(dependencies.onError));
  async function authenticate(header: string | undefined) {
    const token = header?.match(/^Bearer +([\w.-]{1,8192})$/i)?.[1];
    if (token === undefined)
      throw new MediaError(
        "operator_token_required",
        "A Media operator bearer is required",
        401,
      );
    const subject = await review(token);
    if (subject === null)
      throw new MediaError(
        "operator_token_rejected",
        "Media operator authentication failed",
        401,
      );
    return subject;
  }

  app.get(`${path}/runtime`, async (c) => {
    await authenticate(c.req.header("Authorization"));
    return c.json(await service.runtime());
  });
  app.put(`${path}/runtime`, async (c) => {
    const subject = await authenticate(c.req.header("Authorization"));
    const key = parseInput(
      IdempotencyKeySchema,
      c.req.header("Idempotency-Key"),
    );
    const input = parseInput(SetRuntimeSchema, await readJson(c.req.raw));
    return c.json(await service.setRuntime(subject, key, input));
  });
  app.get(`${path}/targets/:kind/:tmdbId`, async (c) => {
    await authenticate(c.req.header("Authorization"));
    const target = parseInput(TargetSchema, {
      kind: c.req.param("kind"),
      externalId: c.req.param("tmdbId"),
      seasonNumber: c.req.query("season"),
    });
    return c.json(
      await service.target(target.kind, target.externalId, target.seasonNumber),
    );
  });
  async function readOperatorWrite<T>(
    c: {
      req: {
        header: (name: string) => string | undefined;
        raw: Request;
      };
    },
    schema: z.ZodType<T>,
  ) {
    const subject = await authenticate(c.req.header("Authorization"));
    if (!(await dependencies.requestsEnabled()))
      throw new MediaError(
        "requests_disabled",
        "New media requests are disabled during rollout",
        503,
      );
    const key = parseInput(
      IdempotencyKeySchema,
      c.req.header("Idempotency-Key"),
    );
    const input = parseInput(schema, await readJson(c.req.raw));
    return { subject, key, input };
  }

  app.get(`${path}/movies/:id/edition-context`, async (c) => {
    await authenticate(c.req.header("Authorization"));
    const mediaId = parseInput(z.uuid(), c.req.param("id"));
    return c.json(await service.movieEditionContext(mediaId));
  });
  app.post(`${path}/requests`, async (c) => {
    const { subject, key, input } = await readOperatorWrite(
      c,
      OperatorRequestSchema,
    );
    return c.json(await service.createRequest(subject, key, input), 202);
  });
  app.post(`${path}/movie-requests`, async (c) => {
    const { subject, key, input } = await readOperatorWrite(
      c,
      OperatorMovieRequestSchema,
    );
    return c.json(await service.createMovieRequest(subject, key, input), 202);
  });
  return app;
}
