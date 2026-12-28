import { useQuery } from "@tanstack/react-query";
import { CompassIcon } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import type { MediaUser } from "#shared/contract.ts";
import { ListedTargets } from "#client/target-controls/listed.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { RowsSkeleton } from "#client/ui/skeleton.tsx";
import { EmptyState, ErrorState } from "#client/ui/states.tsx";
import { useCursorList } from "#client/ui/use-cursor-list.ts";
import { formatStorageBytes } from "#client/manage/system/storage-card.tsx";
import styles from "./library.module.css";
import { mineTitles } from "./mine-model.ts";
import { MineTitleEntry } from "./mine-title.tsx";
import { PlexRequestHistory } from "./plex-request-history.tsx";
import { interestsRead, REQUESTS_READ } from "./reads.ts";

const cx = classNames(styles);

export function LibraryMine({ user }: { user: MediaUser }) {
  return (
    <>
      <MineRequests user={user} />
      <PlexRequestHistory key={user.id} userId={user.id} />
    </>
  );
}

/**
 * Everything the reader asked for, one entry per film or series: how far
 * along it is, whether they still follow it, any "still watching?" check
 * waiting on them, and every control each request has.
 */
function MineRequests({ user }: { user: MediaUser }) {
  const [params] = useSearchParams();
  const linkedRequestId = params.get("interest");
  const requests = useQuery({ ...REQUESTS_READ, refetchInterval: 15_000 });
  const interests = useCursorList(interestsRead(user.id));
  const error = requests.error ?? interests.error;
  if (error !== null) {
    return (
      <ErrorState
        error={error}
        what="What you asked for"
        onRetry={() => {
          void requests.refetch();
          interests.retry();
        }}
      />
    );
  }
  if (requests.data === undefined || interests.pending) {
    return <RowsSkeleton label="Loading what you asked for" />;
  }
  const titles = mineTitles({
    requests: requests.data,
    interests: interests.items,
  });
  if (titles.length === 0) {
    return (
      <EmptyState
        icon={CompassIcon}
        title="No current requests"
        action={
          <Link className="button primary" to="/discover">
            Find something to watch
          </Link>
        }
      >
        Films and series you ask for show here, with how far along they are and
        whether you still follow them.
      </EmptyState>
    );
  }
  const totalBytes = titles.reduce((sum, item) => sum + item.diskSizeBytes, 0);
  const summary = [
    `${String(titles.length)} ${titles.length === 1 ? "title" : "titles"}`,
    ...(totalBytes > 0
      ? [`${formatStorageBytes(BigInt(totalBytes))} on disk`]
      : []),
  ].join(" · ");
  return (
    <>
      <p className={cx("intro")}>
        {summary}
        {user.role === "owner"
          ? " · As owner, this includes requests from other members."
          : ""}
      </p>
      <ListedTargets
        mediaIds={titles.flatMap((title) =>
          title.asks.flatMap((ask) =>
            ask.request === null ? [] : [ask.request.mediaId],
          ),
        )}
      >
        <ul className={cx("entries")} aria-label="What you asked for">
          {titles.map((title) => (
            <MineTitleEntry
              key={title.rootMediaId}
              user={user}
              title={title}
              linkedRequestId={linkedRequestId}
            />
          ))}
        </ul>
      </ListedTargets>
    </>
  );
}
