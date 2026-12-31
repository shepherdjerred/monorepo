import type { PrismaClient } from "#prisma/client.ts";
import type { CaseSummary } from "@shepherdjerred/ops-model/support/contract.ts";
import type { SupportContentState } from "@shepherdjerred/ops-model/support/moderation.ts";

type Check = { sourceKey: string; fingerprint: string; state: string };

export async function clearedSummaryMatches(db: PrismaClient, search: string) {
  const rows = await db.$queryRaw<{ number: number }[]>`
    SELECT DISTINCT c.number
    FROM support_cases c
    CROSS JOIN LATERAL (VALUES ('title', c.title), ('requester', c.requester)) fields(key, body)
    JOIN support_moderation_checks checks
      ON (checks.product, checks.environment, checks.channel, checks.conversation_id)
         = (c.product, c.environment, c.channel, c.conversation_id)
     AND checks.source_key = fields.key
    WHERE checks.state = 'cleared'
      AND checks.fingerprint = encode(sha256(convert_to(fields.body, 'UTF8')), 'hex')
      AND position(lower(${search}) IN lower(fields.body)) > 0
  `;
  return rows.map(({ number }) => number);
}

export function textFingerprint(value: string): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

export function contentState(
  check: Check | undefined,
  fingerprint: string,
): SupportContentState {
  if (check?.fingerprint !== fingerprint) return "pending";
  switch (check.state) {
    case "pending":
    case "flagged":
    case "cleared":
    case "unavailable":
      return check.state;
    default:
      throw new Error("Invalid moderation state");
  }
}

export function maskSummary(summary: CaseSummary, checks: readonly Check[]) {
  const state = (key: string, value: string | null) =>
    value === null
      ? ("cleared" as const)
      : contentState(
          checks.find((check) => check.sourceKey === key),
          textFingerprint(value),
        );
  const title = state("title", summary.title);
  const requester = state("requester", summary.requester);
  return {
    ...summary,
    title: title === "cleared" ? summary.title : null,
    requester: requester === "cleared" ? summary.requester : null,
    moderation: { title, requester },
  };
}
