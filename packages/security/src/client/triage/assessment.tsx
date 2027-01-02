import { RelativeTime, State } from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/console-client";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useInfiniteQuery } from "@tanstack/react-query";
import { z } from "zod";
import { scansInfiniteQuery } from "#client/api.ts";
import { loadedFromInfiniteOutcome } from "#client/format.ts";
import { SecurityRefreshWarning } from "#client/ui.tsx";

const count = z.number().int().nonnegative();
const StatsSchema = z.object({
  estimatedCostUsd: z.number().nonnegative().optional(),
  unpricedRequests: count.optional(),
  groups: count,
  hasKey: z.boolean().optional(),
  errors: count.optional(),
  prsAvailable: z.boolean().optional(),
  assessed: count,
  cached: count,
  deferred: count,
  promoted: count,
  budgetExhausted: z.boolean(),
  kevAvailable: z.boolean(),
  epssAvailable: z.boolean(),
  uncertain: count.optional(),
});

function AssessmentSummary({
  stats,
  compact,
  at,
}: {
  readonly stats: unknown;
  readonly compact: boolean;
  readonly at: string;
}) {
  const parsed = StatsSchema.safeParse(stats);
  if (!parsed.success) return <>Assessment coverage is unknown.</>;
  const data = parsed.data;
  return (
    <>
      Assessment <RelativeTime value={at} /> · {data.deferred} deferred ·{" "}
      {data.uncertain ?? "Unknown"} uncertain.
      {data.kevAvailable ? null : " Known exploitation data unavailable."}
      {data.epssAvailable ? null : " EPSS data unavailable."}
      {data.budgetExhausted ? " Assessment budget exhausted." : null}
      {data.hasKey === false ? " Assessment credentials unavailable." : null}
      {data.prsAvailable === false ? " PR data unavailable." : null}
      {(data.errors ?? 0) > 0
        ? ` ${String(data.errors)} assessment errors.`
        : null}
      {compact ? null : (
        <div>
          {data.groups} groups · {data.assessed} assessed · {data.cached} reused
          · {data.promoted} promoted
          <div>
            Estimated cost this run{" "}
            {data.estimatedCostUsd === undefined
              ? "unknown"
              : `$${data.estimatedCostUsd.toFixed(4)}`}{" "}
            · {data.unpricedRequests ?? "Unknown"} unpriced requests
          </div>
        </div>
      )}
    </>
  );
}

export function AssessmentPanel({
  projectSlug,
  compact = false,
}: {
  readonly projectSlug: string;
  readonly compact?: boolean;
}) {
  const query = useInfiniteQuery(scansInfiniteQuery(projectSlug));
  const scans = loadedFromInfiniteOutcome(query);
  return (
    <LoadingBlock
      values={{ scans }}
      fallback={<State kind="loading">Checking assessments…</State>}
      renderError={() => (
        <State kind="error">Assessment coverage unavailable.</State>
      )}
    >
      {({ scans: entries }, meta) => {
        const scan = entries.find(
          (entry) => entry.kind === "security-assessment",
        );
        return (
          <div className="ui-section-body">
            <SecurityRefreshWarning errors={meta.errors} />
            {scan === undefined ? (
              "No assessment found in recent scans."
            ) : (
              <AssessmentSummary
                stats={scan.stats}
                compact={compact}
                at={scan.createdAt}
              />
            )}
            {projectSlug === "monorepo" ? (
              <>
                {" "}
                <RouterLink href="/reports?scheduleId=main-vuln-scan-weekly">
                  Scan reports
                </RouterLink>
              </>
            ) : null}
            {compact ? null : (
              <div>
                Review <RouterLink href="/llm/spend">gateway spend</RouterLink>{" "}
                for <code>temporal-security-assessment</code>.
              </div>
            )}
          </div>
        );
      }}
    </LoadingBlock>
  );
}
