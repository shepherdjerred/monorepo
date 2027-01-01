import { createHash } from "node:crypto";
import {
  TrackerIssueRefSchema,
  TrackerSearchInputSchema,
  TrackerSearchResultSchema,
  TrackerSupportCreateInputSchema,
} from "@shepherdjerred/ops-model/support/tracker-issues.ts";
import { identifier } from "#domain/issue.ts";
import { supportIssueProcedure, t } from "./rpc.ts";

export const supportIssues = t.router({
  search: supportIssueProcedure
    .input(TrackerSearchInputSchema)
    .output(TrackerSearchResultSchema)
    .query(async ({ ctx, input: { query } }) => {
      const identifierNumber = Number(/^AI-([1-9]\d{0,9})$/iu.exec(query)?.[1]);
      const issues = await ctx.issues.database.issue.findMany({
        where: {
          team: { key: "AI" },
          archivedAt: null,
          ...(Number.isInteger(identifierNumber) &&
          identifierNumber <= 2_147_483_647
            ? { number: identifierNumber }
            : { title: { contains: query, mode: "insensitive" } }),
        },
        orderBy: [{ updatedAt: "desc" }, { number: "desc" }],
        take: 12,
        select: { number: true, title: true },
      });
      return {
        items: issues.map(({ number, title }) => ({
          id: identifier("AI", number),
          title,
        })),
      };
    }),
  create: supportIssueProcedure
    .input(TrackerSupportCreateInputSchema)
    .output(TrackerIssueRefSchema)
    .mutation(async ({ ctx, input }) => {
      const { title, summary } = input;
      const fingerprint = createHash("sha256")
        .update(JSON.stringify([title, summary]))
        .digest("hex");
      const issue = await ctx.issues.create(
        {
          teamKey: "AI",
          title,
          description: summary,
          labels: [],
          attachmentIds: [],
          actor: {
            key: "support:issue-creation",
            kind: "runner",
            name: "Support",
            metadata: {},
          },
        },
        input.requestId,
        {
          externalRef: `support-case:${input.id}`,
          sourceMetadata: { supportFingerprint: fingerprint },
        },
      );
      return { id: issue.identifier };
    }),
});
