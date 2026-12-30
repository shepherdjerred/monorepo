/** The newest quota reading of every account, by the host that read it. */
import { Chip, RelativeTime, State, useNow } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";

import { llmQuotasQuery } from "#modules/llm/api.ts";
import { harnessTitle } from "#modules/llm/presentation.ts";
import { QuotaWindows } from "#modules/llm/quota-window.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";

export function QuotaCards({
  hosts,
  heading,
}: {
  /** Undefined shows every host. */
  readonly hosts: readonly string[] | undefined;
  readonly heading: "h3" | "h4";
}): React.JSX.Element {
  const quotas = useQuery(llmQuotasQuery());
  const nowMs = useNow();
  const Heading = heading;
  return (
    <ReportBlock query={quotas} label="Quota windows">
      {(snapshots) => {
        const shown = snapshots.filter(
          (snapshot) => hosts?.includes(snapshot.host) ?? true,
        );
        return shown.length === 0 ? (
          <State kind="empty">No quota was read here.</State>
        ) : (
          <div className="llm-cards">
            {shown.map((snapshot) => (
              <article
                key={`${snapshot.host}/${snapshot.provider}/${snapshot.account_key}`}
                className="llm-card"
              >
                <header>
                  <Heading className="llm-card-title">
                    {`${harnessTitle(snapshot.source_cli, snapshot.provider)} on ${snapshot.host}`}
                  </Heading>
                  {snapshot.plan_tier === null ? null : (
                    <Chip>{snapshot.plan_tier}</Chip>
                  )}
                </header>
                <QuotaWindows windows={snapshot.windows} nowMs={nowMs} />
                <span className="llm-card-foot">
                  {"Read "}
                  <RelativeTime value={snapshot.captured_at} />
                </span>
              </article>
            ))}
          </div>
        );
      }}
    </ReportBlock>
  );
}
