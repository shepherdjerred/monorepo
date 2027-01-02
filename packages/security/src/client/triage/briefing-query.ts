import { queryOptions } from "@tanstack/react-query";
import type { QueryOutcome } from "@shepherdjerred/loaded/index.ts";
import type { z } from "zod";
import {
  ListFindingsInputSchema,
  FindingSummarySchema,
} from "#shared/contract.ts";
import { queryResource, securityKeys } from "#client/api.ts";
/** The briefing must include decisions beyond the first result page. Only curated rows are visible here. */
export function briefingQuery(projectSlug: string) {
  const limit = 500;
  return queryOptions({
    queryKey: [...securityKeys.findings({ projectSlug }), "briefing"] as const,
    queryFn: async (
      context,
    ): Promise<QueryOutcome<z.output<typeof FindingSummarySchema>[]>> => {
      const rows = [];
      for (let offset = 0; ; offset += limit) {
        const page = await queryResource(
          "listFindings",
          ListFindingsInputSchema.parse({ projectSlug, limit, offset }),
          FindingSummarySchema.array(),
          context,
        );
        if (page.kind === "unavailable") return page;
        rows.push(...page.value);
        if (page.value.length < limit)
          return {
            kind: "data",
            value: [...new Map(rows.map((row) => [row.id, row])).values()],
          };
      }
    },
  });
}
