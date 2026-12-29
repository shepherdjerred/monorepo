import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  Loaded,
  type LoadedError,
  type QueryOutcome,
} from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { Navigate, useParams } from "react-router";
import { CatalogDetailSchema, type MediaDetail } from "#shared/api.ts";
import type { Availability, MediaUser } from "#shared/contract.ts";
import type { DefaultTargetView } from "#shared/editions/target-view.ts";
import {
  ApiError,
  clearQueuedTitleCommand,
  hasQueuedTitleCommand,
  readApi,
  STALE_TIME,
} from "#client/api.ts";
import { Notice, PageTitle } from "#client/components.tsx";
import { readTarget } from "#client/target-controls/api.ts";
import { ProtectionControls } from "#client/target-controls/protection.tsx";
import { BackLink } from "./back.tsx";
import { CatalogTitle } from "./catalog-title.tsx";
import { LibraryTitle } from "./library-title.tsx";
import { mediaPath, readMedia } from "./seasons.tsx";
import { TitleFailure, TitleNotFound, TitleSkeleton } from "./states.tsx";

/**
 * A title the reader asked for but may not open: their Plex access does not
 * reach it. Nothing about the title is shown, but the request is theirs to
 * keep.
 */
function RequestOnly({
  user,
  context,
}: {
  user: MediaUser;
  context: DefaultTargetView;
}) {
  return (
    <>
      <BackLink />
      <PageTitle title="Your request">
        <p>
          Media cannot show you this title with your current Plex access. Your
          request for it still stands, and you can keep it from here.
        </p>
      </PageTitle>
      <ProtectionControls user={user} context={context} />
    </>
  );
}

async function titleOutcome<T>(
  read: () => Promise<T>,
): Promise<QueryOutcome<T>> {
  try {
    return { kind: "data", value: await read() };
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      return { kind: "unavailable", error };
    }
    throw error;
  }
}

function titleLoading(onRetry: () => void) {
  return {
    fallback: <TitleSkeleton />,
    delayMs: 0,
    minDurationMs: 0,
    renderError: ([{ error }]: readonly [LoadedError, ...LoadedError[]]) => (
      <TitleFailure
        error={
          error instanceof Error ? error : new Error(Loaded.messageOf(error))
        }
        onRetry={onRetry}
      />
    ),
  };
}

function TitleRefreshNotice() {
  return (
    <Notice>
      The last refresh failed. Showing the last known title details.
    </Notice>
  );
}

const IN_FLIGHT_POLL_MS = 15_000;
const IN_FLIGHT_AVAILABILITY = new Set<Availability>([
  "wanted",
  "searching",
  "downloading",
  "validating",
  "importing",
]);

function shouldPollMedia(
  outcome: QueryOutcome<MediaDetail> | undefined,
  mediaId: string,
): boolean {
  if (outcome?.kind !== "data") return false;
  if (
    IN_FLIGHT_AVAILABILITY.has(outcome.value.availability) ||
    outcome.value.catalogState === "pending"
  ) {
    clearQueuedTitleCommand(mediaId);
    return true;
  }
  return hasQueuedTitleCommand(mediaId);
}

function shouldPollTarget(
  outcome: QueryOutcome<DefaultTargetView> | undefined,
  client: QueryClient,
  mediaId: string,
): boolean {
  if (outcome?.kind !== "data") return false;
  if (
    outcome.value.access === "detail" &&
    outcome.value.target !== null &&
    IN_FLIGHT_AVAILABILITY.has(outcome.value.target.availability)
  ) {
    clearQueuedTitleCommand(mediaId);
    return true;
  }
  return shouldPollMedia(
    client.getQueryData<QueryOutcome<MediaDetail>>(["media", mediaId, "title"]),
    mediaId,
  );
}

function LibraryTitlePage({ user, id }: { user: MediaUser; id: string }) {
  const client = useQueryClient();
  // The batched target and seasons queries cache their raw payloads under the
  // base keys. These title-only observers retain a refusal in their own cache,
  // seeding the initial target view from `ListedTargets` when already loaded.
  const target = useQuery({
    queryKey: ["target", id, "title"],
    queryFn: () => titleOutcome(() => readTarget(id)),
    initialData: (): QueryOutcome<DefaultTargetView> | undefined => {
      const cached = client.getQueryData<DefaultTargetView>(["target", id]);
      return cached === undefined ? undefined : { kind: "data", value: cached };
    },
    initialDataUpdatedAt: () =>
      client.getQueryState(["target", id])?.dataUpdatedAt,
    refetchInterval: (query) =>
      shouldPollTarget(query.state.data, client, id)
        ? IN_FLIGHT_POLL_MS
        : false,
  });
  const item = useQuery({
    queryKey: ["media", id, "title"],
    queryFn: () => titleOutcome(() => readMedia(id)),
    refetchInterval: (query) =>
      shouldPollMedia(query.state.data, id) ? IN_FLIGHT_POLL_MS : false,
  });
  const refresh = () => {
    void Promise.all([item.refetch(), target.refetch()]);
  };
  return (
    <LoadingBlock
      values={{ access: Loaded.strict(Loaded.fromQueryOutcome(target)) }}
      {...titleLoading(refresh)}
    >
      {({ access }) =>
        access.access === "protection_only" ? (
          <RequestOnly user={user} context={access} />
        ) : (
          <LoadingBlock
            values={{ media: Loaded.fromQueryOutcome(item) }}
            {...titleLoading(refresh)}
          >
            {({ media }, meta) => (
              <>
                {meta.errors.length > 0 && <TitleRefreshNotice />}
                <LibraryTitle
                  user={user}
                  media={media}
                  context={access}
                  onRefresh={refresh}
                />
              </>
            )}
          </LoadingBlock>
        )
      }
    </LoadingBlock>
  );
}

/**
 * `/media/:id`: a film, series, season or episode the household has. The
 * server writes this address into emails and notifications.
 */
export function MediaTitlePage({ user }: { user: MediaUser }) {
  const { id } = useParams();
  // Keyed by title, so nothing a page holds carries over to the next one.
  return id === undefined ? (
    <TitleNotFound />
  ) : (
    <LibraryTitlePage key={id} user={user} id={id} />
  );
}

/**
 * `/catalog/:kind/:id`: a film or series by its catalog identity. One the
 * household already has is shown on its own page; any other can be asked
 * for from here.
 */
export function CatalogTitlePage({ user }: { user: MediaUser }) {
  const { kind, id } = useParams();
  const valid =
    (kind === "movie" || kind === "series") &&
    id !== undefined &&
    /^\d+$/u.test(id);
  const detail = useQuery({
    queryKey: ["catalog-detail", kind, id],
    enabled: valid,
    staleTime: STALE_TIME.catalog,
    queryFn: () =>
      titleOutcome(() =>
        readApi(`/catalog/${String(kind)}/${String(id)}`, CatalogDetailSchema),
      ),
  });
  if (!valid) return <TitleNotFound />;
  return (
    <LoadingBlock
      values={{ detail: Loaded.fromQueryOutcome(detail) }}
      {...titleLoading(() => {
        void detail.refetch();
      })}
    >
      {({ detail: item }, meta) => (
        <>
          {meta.errors.length > 0 && <TitleRefreshNotice />}
          {item.library === null ? (
            <CatalogTitle key={`${kind}:${id}`} user={user} item={item} />
          ) : (
            <Navigate to={mediaPath(item.library.mediaId)} replace />
          )}
        </>
      )}
    </LoadingBlock>
  );
}
