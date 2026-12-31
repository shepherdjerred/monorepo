import { useQuery } from "@tanstack/react-query";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { RequesterCase } from "@shepherdjerred/ops-model/support/contract.ts";
import { ChevronRightIcon } from "lucide-react";
import { Link } from "react-router";
import { ApiError } from "#client/api.ts";
import { dateLabel } from "#client/components.tsx";
import { mediaPath } from "#client/title/seasons.tsx";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Callout, LoadError } from "#client/ui/feedback.tsx";
import { EmptyNote, Panel, SkeletonRows } from "#client/ui/panel.tsx";
import { fetchSupportHistory, supportHistoryKey } from "./issue-api.ts";
import styles from "./issues.module.css";

const cx = classNames(styles);
const STATUS_LABELS: Record<RequesterCase["state"], string> = {
  "needs-reply": "Awaiting Support",
  investigating: "Investigating",
  "waiting-on-customer": "Waiting on you",
  resolved: "Resolved",
};

async function readHistory(): Promise<QueryOutcome<RequesterCase[]>> {
  try {
    const { items } = await fetchSupportHistory();
    return { kind: "data", value: items };
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      return { kind: "unavailable", error };
    }
    throw error;
  }
}

function SupportCaseCard({ item }: { item: RequesterCase }) {
  const title = item.media?.title ?? item.title;
  const mediaId = item.media?.mediaId;
  const context = [item.media?.category, item.media?.episode].filter(Boolean);
  return (
    <li className={cx("card")}>
      <header className={cx("cardHeader")}>
        <div className={cx("cardTitleGroup")}>
          <h3 className={cx("meta")}>
            {mediaId === undefined ? (
              title
            ) : (
              <Link to={mediaPath(mediaId)} className={cx("titleLink")}>
                {title}
              </Link>
            )}
          </h3>
          <p className={cx("meta")}>{[item.id, ...context].join(" · ")}</p>
        </div>
        <span className={cx("categoryPill")}>{STATUS_LABELS[item.state]}</span>
      </header>
      <details className={cx("disclosure")}>
        <summary className={cx("disclosureSummary")}>
          <ChevronRightIcon
            className={cx("disclosureChevron")}
            aria-hidden="true"
            size={16}
          />
          Conversation ({item.messages.length})
        </summary>
        <div className={cx("disclosureBody")}>
          <ul className={cx("list")}>
            {item.messages.map((message) => (
              <li className={cx("noteBox")} key={message.id}>
                <p className={cx("noteLabel")}>
                  {message.kind === "inbound" ? "Report" : "Support reply"} ·{" "}
                  {dateLabel(message.createdAt)}
                </p>
                <p className={cx("description")}>{message.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </details>
    </li>
  );
}

export function SupportHistory({ actorId }: { actorId: string }) {
  const history = useQuery({
    queryKey: supportHistoryKey(actorId),
    queryFn: readHistory,
  });
  return (
    <Panel
      title="Support cases"
      description="Open any title page to report a new issue."
    >
      <div className={cx("historyActions")}>
        <Button
          variant="quiet"
          busy={history.isFetching}
          onClick={() => {
            void history.refetch();
          }}
        >
          Refresh
        </Button>
      </div>
      <LoadingBlock
        values={{ items: Loaded.fromQueryOutcome(history) }}
        fallback={<SkeletonRows label="Loading your Support cases" rows={3} />}
        renderError={([{ error }]) => (
          <LoadError
            what="Support cases"
            error={
              error instanceof Error
                ? error
                : new Error("Support is unavailable.")
            }
            retry={() => {
              void history.refetch();
            }}
          />
        )}
      >
        {({ items }, meta) => (
          <>
            {meta.errors.length > 0 && (
              <Callout tone="warn">
                Could not refresh Support cases. Showing the last loaded
                history.
              </Callout>
            )}
            {items.length === 0 ? (
              <EmptyNote>No Support cases yet.</EmptyNote>
            ) : (
              <ul className={cx("list")}>
                {items.map((item) => (
                  <SupportCaseCard key={item.id} item={item} />
                ))}
              </ul>
            )}
          </>
        )}
      </LoadingBlock>
    </Panel>
  );
}
