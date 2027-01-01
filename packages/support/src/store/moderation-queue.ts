import type { PrismaClient } from "#prisma/client.ts";
import type { createContentModeration } from "@shepherdjerred/llm-runtime";
import { EnvironmentSchema } from "@shepherdjerred/ops-model/support/contract.ts";
import type {
  LinkedScoutImage,
  ScoutScreenshotTypeSchema,
} from "@shepherdjerred/ops-model/support/scout-attachments.ts";
import type { z } from "zod";

type Candidate = {
  caseNumber: number;
  key: string;
  fingerprint: string;
  body: string | null;
  id: string | null;
  size: bigint | null;
  contentType: string | null;
  environment: string;
  requesterId: string | null;
};

type ReadImage = (image: LinkedScoutImage) => Promise<{
  bytes: Uint8Array;
  contentType: z.infer<typeof ScoutScreenshotTypeSchema>;
}>;

type Classifier = ReturnType<typeof createContentModeration>;

const maxAttempts = 5n;

async function nextBatch(db: PrismaClient) {
  return db.$queryRaw<Candidate[]>`
    WITH source AS (
      SELECT c.number, fields.key, fields.body, NULL::text AS id,
             NULL::bigint AS size, NULL::text AS "contentType", NULL::text AS digest,
             c.environment, c.requester_id AS "requesterId", c.created_at
      FROM support_cases c
      CROSS JOIN LATERAL (VALUES ('title', c.title), ('requester', c.requester)) fields(key, body)
      UNION ALL
      SELECT c.number, fields.key, fields.body, NULL, NULL, NULL, NULL,
             c.environment, c.requester_id, m.created_at
      FROM support_messages m JOIN support_cases c ON c.number = m.case_number
      CROSS JOIN LATERAL (VALUES ('message:' || m.id, m.body), ('author:' || m.id, m.author)) fields(key, body)
      WHERE m.kind = 'inbound' AND fields.body <> ''
      UNION ALL
      SELECT c.number, 'context:' || fields.key, fields.value, NULL, NULL, NULL, NULL,
             c.environment, c.requester_id, c.created_at
      FROM support_cases c
      CROSS JOIN LATERAL jsonb_each_text(c.context) fields
      WHERE fields.key <> 'diagnosticRef'
      UNION ALL
      SELECT c.number, 'scout-image:' || a.id, NULL, a.id, a.size, a.content_type, a.digest,
             c.environment, a.requester_id, m.created_at
      FROM scout_attachments a
      JOIN support_messages m ON m.id = a.message_id
      JOIN support_cases c ON c.number = m.case_number AND c.environment = a.environment
      WHERE a.state = 'STORED' AND a.digest IS NOT NULL AND c.product = 'scout'
    ), fingerprinted AS (
      SELECT *, COALESCE(encode(sha256(convert_to(body, 'UTF8')), 'hex'), digest) AS fingerprint
      FROM source
    )
    SELECT source.number AS "caseNumber", source.key, source.body, source.fingerprint,
           source.id, source.size, source."contentType", source.environment, source."requesterId"
    FROM fingerprinted source
    JOIN support_cases c ON c.number = source.number
    LEFT JOIN support_moderation_checks checks
      ON (checks.product, checks.environment, checks.channel, checks.conversation_id)
         = (c.product, c.environment, c.channel, c.conversation_id)
     AND checks.source_key = source.key
    WHERE checks.fingerprint IS DISTINCT FROM source.fingerprint
       OR (checks.state = 'pending' AND checks.next_attempt <= CURRENT_TIMESTAMP)
    ORDER BY source.created_at DESC, source.number, source.key
    LIMIT 2
  `;
}

async function claim(db: PrismaClient, item: Candidate, lease: string) {
  return db.$queryRaw<
    {
      attempt: bigint;
      product: string;
      environment: string;
      channel: string;
      conversationId: string;
    }[]
  >`
    INSERT INTO support_moderation_checks
      (product, environment, channel, conversation_id, source_key, fingerprint, state, attempt, lease, next_attempt)
    SELECT product, environment, channel, conversation_id, ${item.key}, ${item.fingerprint}, 'pending',
      1, ${lease}::uuid, now() + interval '2 minutes'
    FROM support_cases WHERE number = ${item.caseNumber}
    ON CONFLICT (product, environment, channel, conversation_id, source_key) DO UPDATE
    SET fingerprint = EXCLUDED.fingerprint, state = 'pending',
        checked_at = NULL, model = NULL, categories = ARRAY[]::text[],
        lease = EXCLUDED.lease, next_attempt = EXCLUDED.next_attempt,
        attempt = CASE
          WHEN support_moderation_checks.fingerprint = EXCLUDED.fingerprint
          THEN LEAST(support_moderation_checks.attempt + 1, ${maxAttempts}) ELSE 1 END
    WHERE support_moderation_checks.fingerprint <> EXCLUDED.fingerprint
       OR (support_moderation_checks.state = 'pending'
           AND support_moderation_checks.next_attempt <= now())
    RETURNING attempt, product, environment, channel, conversation_id AS "conversationId"
  `;
}

async function classify(
  item: Candidate,
  moderate: Classifier,
  readImage: ReadImage,
) {
  if (item.body !== null) return moderate({ kind: "text", text: item.body });
  const { id, caseNumber, requesterId, size, contentType, fingerprint } = item;
  if (
    id === null ||
    requesterId === null ||
    size === null ||
    contentType === null
  )
    throw new Error("Stored Scout screenshot metadata is incomplete");
  const image = await readImage({
    id,
    caseNumber,
    requesterId,
    size,
    contentType,
    digest: fingerprint,
    environment: EnvironmentSchema.parse(item.environment),
  });
  return await moderate({ kind: "image", ...image });
}

export async function moderateSupportBatch(
  db: PrismaClient,
  moderate: Classifier,
  readImage: ReadImage,
) {
  const candidates = await nextBatch(db);
  let processed = 0;
  await Promise.all(
    candidates.map(async (item) => {
      const lease = crypto.randomUUID();
      const [claimed] = await claim(db, item, lease);
      if (claimed === undefined) return;
      const { attempt, ...caseIdentity } = claimed;
      const where = {
        ...caseIdentity,
        sourceKey: item.key,
        fingerprint: item.fingerprint,
        lease,
      };
      let verdict: Awaited<ReturnType<Classifier>>;
      try {
        verdict = await classify(item, moderate, readImage);
      } catch {
        await db.supportModerationCheck.updateMany({
          where,
          data: {
            lease: null,
            state: attempt < maxAttempts ? "pending" : "unavailable",
            nextAttempt: new Date(
              Date.now() + 30_000 * 2 ** (Number(attempt) - 1),
            ),
          },
        });
        return;
      }
      await db.supportModerationCheck.updateMany({
        where,
        data: {
          lease: null,
          state: verdict.flagged ? "flagged" : "cleared",
          categories: verdict.categories,
          checkedAt: new Date(),
          model: verdict.model,
        },
      });
      processed++;
    }),
  );
  return { candidates: candidates.length, processed };
}
