import { Loaded, type LoadedErrors } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { FolderOpen, Images, RefreshCw, Search, WifiOff } from "lucide-react";
import {
  useDeferredValue,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { safeHttpsUrl } from "#src/features/approvals/vault-links.ts";
import { ImageLightbox } from "#src/features/chat/image-lightbox.tsx";
import * as Cards from "#src/features/library/library-cards.tsx";
import * as H from "#src/features/library/library-helpers.ts";
import { useWorkbench } from "#src/features/workbench/workbench-context.tsx";
import { announceStatus } from "#src/sync/announcer.ts";
import { pushToast } from "#src/sync/toast-store.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";
import { attachmentDownloadUrl, attachmentUrl } from "#src/sync/uploads.ts";
import { runSyncViewTransition } from "#src/sync/view-transitions.ts";

type NavProp = {
  readonly onNavigateSession: (sessionId: string, messageId?: string) => void;
};
type LightboxTarget = {
  readonly item: H.LibraryItem;
  readonly triggerEl: HTMLImageElement | null;
};
const TAB_VT = { types: ["tab-switch"] } as const;
const switchFilter = <T,>(cur: T, next: T, apply: (v: T) => void) => {
  if (cur === next) return;
  runSyncViewTransition(() => {
    apply(next);
  }, TAB_VT);
};
const CHAT_LOADING = (
  <Cards.LibrarySkeletonGrid label="Loading library items" />
);
const ARTIFACTS_LOADING = (
  <Cards.LibrarySkeletonGrid label="Loading artifacts" showMedia={false} />
);
const SCROLL: ScrollIntoViewOptions = { block: "nearest", inline: "nearest" };
const renderError = (errs: LoadedErrors) => (
  <div className="iris-error-banner" role="alert">
    {Loaded.messageOf(errs[0].error)}
  </div>
);
const stale = (n: number) =>
  n > 0 ? (
    <div className="iris-status-banner">
      Showing cached data; refresh failed.
    </div>
  ) : null;

function usePublishArtifact() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const qc = useQueryClient();
  const [map, setMap] = useState<Record<string, H.ItemPublishState>>({});
  const set = (id: string, next: H.ItemPublishState) => {
    setMap((p) => ({ ...p, [id]: next }));
  };
  const { mutate } = useMutation({
    mutationFn: (i: H.LibraryItem) =>
      client.library.publishToArtifacts.mutate({
        sessionId: i.sessionId,
        blobRef: i.blobRef,
        title: H.libraryDisplayTitle(i),
      }),
    onMutate: (i) => {
      set(i.id, { pending: true, url: null, error: null });
    },
    onSuccess: (res, i) => {
      const msg = `Published ${H.humanizeLibraryFilename(i.name, i.createdAt).title} to Artifacts`;
      set(i.id, { pending: false, url: res.reviewUrl, error: null });
      void qc.invalidateQueries({
        queryKey: trpc.library.artifacts.queryKey(),
      });
      pushToast({ message: msg, tone: "success" });
      announceStatus(`${msg}.`);
    },
    onError: (err, i) => {
      const errMsg = Loaded.messageOf(err);
      const label = H.humanizeLibraryFilename(i.name, i.createdAt).title;
      set(i.id, { pending: false, url: null, error: errMsg });
      pushToast({
        message: `Could not publish ${label}: ${errMsg}`,
        tone: "danger",
      });
    },
  });
  return { publishMap: map, publishItem: mutate };
}

function ChatLibraryPanel(p: NavProp) {
  const trpc = useTRPC();
  const { openWorkbench } = useWorkbench();
  const searchId = useId();
  const [category, setCategory] = useState<H.LibraryCategory>("all");
  const [search, setSearch] = useState("");
  const [lb, setLb] = useState<LightboxTarget | null>(null);
  const { publishMap, publishItem } = usePublishArtifact();
  const q = useDeferredValue(search.trim());
  const listQuery = useQuery({
    ...trpc.library.list.queryOptions({
      category,
      query: q === "" ? undefined : q,
      limit: 60,
    }),
    placeholderData: keepPreviousData,
  });
  const openViz = (t: H.LibraryItem) => {
    openWorkbench({
      kind: "html_preview",
      sessionId: t.sessionId,
      part: H.toLibraryFilePart(t),
      title: H.libraryDisplayTitle(t),
    });
  };
  const filtered = category !== "all" || q !== "";
  const lbItem = lb?.item;

  return (
    <>
      <div className="iris-surface-bar">
        <Cards.FilterChips
          options={H.LIBRARY_CATEGORIES}
          value={category}
          label="Filter library by category"
          onChange={(next) => {
            switchFilter(category, next, setCategory);
          }}
        />
        <div className="iris-wb-search-wrap iris-surface-search">
          <label htmlFor={searchId} className="visually-hidden">
            Filter library
          </label>
          <Search
            size={14}
            aria-hidden="true"
            className="iris-wb-search-icon"
          />
          <input
            id={searchId}
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
            placeholder="Filter library…"
            className="iris-library-filter-input"
          />
        </div>
      </div>
      <LoadingBlock
        values={{ data: Loaded.fromQuery(listQuery) }}
        fallback={CHAT_LOADING}
        renderError={renderError}
      >
        {({ data }, meta) =>
          data.items.length === 0 ? (
            <Cards.LibraryNotice
              icon={<Images size={26} aria-hidden="true" />}
              title={
                filtered ? "No matching attachments" : "Your library is empty"
              }
              body={
                filtered
                  ? "Try a different category or filter phrase."
                  : "Attachments and visualizers shared in chats appear here."
              }
              actions={
                filtered ? (
                  <button
                    type="button"
                    className="iris-btn iris-btn-sm"
                    onClick={() => {
                      runSyncViewTransition(() => {
                        setCategory("all");
                        setSearch("");
                      }, TAB_VT);
                    }}
                  >
                    Clear filters
                  </button>
                ) : undefined
              }
            />
          ) : (
            <>
              {stale(meta.errors.length)}
              <div className="iris-lib-grid">
                {data.items.map((item, idx) => (
                  <Cards.LibraryItemCard
                    key={item.id}
                    item={item}
                    deferred={idx >= 6}
                    publishState={publishMap[item.id]}
                    onOpenVisualizer={openViz}
                    onInspectImage={(target, triggerEl) => {
                      setLb({ item: target, triggerEl });
                    }}
                    onNavigateSession={p.onNavigateSession}
                    onPublish={publishItem}
                  />
                ))}
              </div>
            </>
          )
        }
      </LoadingBlock>
      {lbItem === undefined ? null : (
        <ImageLightbox
          open
          src={attachmentUrl(lbItem.sessionId, lbItem.blobRef, lbItem.name)}
          downloadUrl={attachmentDownloadUrl(
            lbItem.sessionId,
            lbItem.blobRef,
            lbItem.name,
          )}
          name={lbItem.name}
          caption={H.libraryDisplayTitle(lbItem)}
          sizeLabel={H.formatLibraryBytes(lbItem.sizeBytes)}
          triggerEl={lb?.triggerEl}
          onClose={() => {
            setLb(null);
          }}
        />
      )}
    </>
  );
}

function ArtifactsPanel() {
  const trpc = useTRPC();
  const [owner, setOwner] = useState<"all" | "iris">("all");
  const query = useQuery(trpc.library.artifacts.queryOptions({ limit: 30 }));
  const isIris = owner === "iris";
  const pick = <T extends { readonly ownerKey: string | null }>(
    xs: readonly T[],
  ) => (isIris ? xs.filter((x) => x.ownerKey === "iris:jobs") : xs);
  return (
    <LoadingBlock
      values={{ data: Loaded.fromQuery(query) }}
      fallback={ARTIFACTS_LOADING}
      renderError={renderError}
    >
      {({ data }, meta) => {
        const inbox = safeHttpsUrl(data.baseUrl);
        if (!data.available) {
          return (
            <Cards.LibraryNotice
              icon={<WifiOff size={26} aria-hidden="true" />}
              title="1p Artifacts is offline"
              body="Could not reach the tailnet Artifacts service."
              actions={
                <>
                  <button
                    type="button"
                    className="iris-btn iris-btn-sm"
                    onClick={() => {
                      void query.refetch();
                    }}
                  >
                    <RefreshCw size={13} aria-hidden="true" /> Retry
                  </button>
                  <Cards.ExtBtnLink
                    href={inbox}
                    label="Open inbox"
                    className="iris-btn iris-btn-ghost iris-btn-sm"
                  />
                </>
              }
            />
          );
        }
        const items = pick(data.items);
        return (
          <>
            {stale(meta.errors.length)}
            <div className="iris-surface-bar">
              <Cards.FilterChips
                options={H.ARTIFACT_OWNERS}
                value={owner}
                label="Filter artifacts by publisher"
                onChange={(next) => {
                  switchFilter(owner, next, setOwner);
                }}
              />
              <Cards.ExtBtnLink
                href={inbox}
                label="Open full Artifacts inbox"
              />
            </div>
            <Cards.ArtifactBoardStrip boards={pick(data.boards)} />
            <h2 className="iris-surface-kicker">Recent Artifacts</h2>
            {items.length === 0 ? (
              <Cards.LibraryNotice
                icon={<FolderOpen size={26} aria-hidden="true" />}
                title="No artifacts to show"
                body={
                  isIris
                    ? "Publish from Chat Library to see Iris artifacts here."
                    : "No recent artifacts returned."
                }
              />
            ) : (
              <div className="iris-lib-grid">
                {items.map((item, idx) => (
                  <Cards.ArtifactItemCard
                    key={item.id}
                    item={item}
                    deferred={idx >= 6}
                  />
                ))}
              </div>
            )}
          </>
        );
      }}
    </LoadingBlock>
  );
}

export function LibraryView(p: NavProp) {
  const uid = useId();
  const [tab, setTab] = useState<H.LibraryTabId>("chat");
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const select = (idx: number, focus: boolean) => {
    const next = H.LIBRARY_TABS[idx];
    if (next === undefined) return;
    switchFilter(tab, next[0], setTab);
    if (focus) refs.current[idx]?.focus();
    refs.current[idx]?.scrollIntoView(SCROLL);
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    select(e.key === "Home" ? 0 : e.key === "End" ? 1 : 1 - idx, true);
  };
  return (
    <main className="iris-surface-main">
      <div className="iris-surface-inner">
        <p className="iris-surface-subtitle">
          Browse attachments across chats and publish deliverables to 1p
          Artifacts.
        </p>
        <div
          role="tablist"
          aria-label="Library sections"
          className="iris-surface-tablist"
        >
          {H.LIBRARY_TABS.map(([id, label], idx) => (
            <button
              key={id}
              ref={(el) => {
                refs.current[idx] = el;
              }}
              type="button"
              role="tab"
              id={`${uid}-tab-${id}`}
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              className="iris-surface-tab"
              onClick={() => {
                select(idx, false);
              }}
              onKeyDown={(e) => {
                onKey(e, idx);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          aria-labelledby={`${uid}-tab-${tab}`}
          className="iris-ui-stack"
        >
          {tab === "chat" ? (
            <ChatLibraryPanel onNavigateSession={p.onNavigateSession} />
          ) : (
            <ArtifactsPanel />
          )}
        </div>
      </div>
    </main>
  );
}
