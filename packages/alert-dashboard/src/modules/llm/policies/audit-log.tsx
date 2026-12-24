/** Who changed which policy, newest first. */
import { Button, Timeline } from "@shepherdjerred/console-ui";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { llmKeysQuery } from "#modules/llm/api.ts";
import type { AuditEntry } from "#modules/llm/reports/schema.ts";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";

import { auditLogQuery } from "./api.ts";
import { actorText, auditLine, type AuditLine } from "./audit.ts";

function Changes({ line }: { readonly line: AuditLine }): React.JSX.Element {
  if (line.fields.length === 0) {
    return (
      <span>{line.changed ? "No details were recorded." : line.action}</span>
    );
  }
  const list = (
    <dl className="llm-changes">
      {line.fields.map((field) => (
        <div key={field.label}>
          <dt>{field.label}</dt>
          <dd>
            {line.changed ? (
              <>
                <del>{field.before}</del>
                {" to "}
                <ins>{field.after}</ins>
              </>
            ) : (
              field.after
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
  return line.changed ? (
    list
  ) : (
    <details className="llm-values">
      <summary>Values</summary>
      {list}
    </details>
  );
}

function toItem(entry: AuditEntry, keyName: (id: string) => string) {
  const line = auditLine(entry, keyName);
  return {
    id: entry.id,
    when: entry.created_at,
    title: (
      <>
        {`${line.action} ${line.resource} `}
        <strong>{line.name}</strong>
      </>
    ),
    detail: <Changes line={line} />,
    actor: `by ${actorText(entry.actor)}`,
  };
}

export function AuditLog(): React.JSX.Element {
  const log = useInfiniteQuery(auditLogQuery());
  const keys = useQuery(llmKeysQuery());
  const keyName = (id: string): string =>
    keys.data?.find((key) => key.id === id)?.name ?? id;
  return (
    <Panel
      title="Change log"
      note="what changed, and the name that the caller claimed"
    >
      <ReportBlock query={log} label="Change log">
        {({ pages }) => (
          <>
            <div className="llm-log">
              <Timeline
                label="Policy changes"
                groupByDay
                items={pages.flat().map((entry) => toItem(entry, keyName))}
                emptyMessage="No policy has changed since the gateway began to record changes."
              />
            </div>
            {log.hasNextPage ? (
              <div className="llm-more">
                <Button
                  disabled={log.isFetchingNextPage}
                  onClick={() => {
                    void log.fetchNextPage();
                  }}
                >
                  {log.isFetchingNextPage ? "Loading…" : "Load older"}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </ReportBlock>
    </Panel>
  );
}
