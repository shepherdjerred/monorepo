import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type {
  SavedKind,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { TextTabs } from "@shepherdjerred/orange/client/components/text-tabs.tsx";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

const KIND_OPTIONS: readonly {
  readonly value: SavedKind | "ALL";
  readonly label: string;
}[] = [
  { value: "ALL", label: "all" },
  { value: "BOOKMARK", label: "saved here" },
  { value: "HN_FAVORITE", label: "hn favorites" },
];

export default function SavedPage(props: {
  readonly kind?: SavedKind | "ALL";
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const kind = props.kind ?? "ALL";
  const [actionError, setActionError] = useState<string | null>(null);
  const authenticated = props.viewer?.authenticated === true;
  const writesEnabled = props.viewer?.flags.writesEnabled === true;

  const savedQuery = useQuery(
    trpc.library.listSaved.queryOptions(kind === "ALL" ? {} : { kind }, {
      enabled: authenticated,
    }),
  );

  const mutationCallbacks = {
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({
        queryKey: trpc.library.pathKey(),
      });
    },
    onError: (err: { readonly message: string }) => {
      setActionError(err.message);
    },
  };

  const removeBookmark = useMutation(
    trpc.library.toggleBookmark.mutationOptions(mutationCallbacks),
  );
  const unfavoriteMutation = useMutation(
    trpc.hnActions.favorite.mutationOptions(mutationCallbacks),
  );

  if (props.viewer === undefined) {
    return (
      <div className="hn-loading-box" role="status">
        Loading…
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="hn-block">
        <PageTitle name="Saved" />
        <h1>Saved &amp; Favorites</h1>
        <p>
          <Link to="/login">Sign in with Hacker News</Link> to view your synced
          bookmarks and HN favorites.
        </p>
      </div>
    );
  }

  return (
    <div className="hn-saved-page">
      <PageTitle name="Saved" />
      <h1 className="sr-only">Saved &amp; Favorites</h1>
      <TextTabs
        label="Saved items to show"
        value={kind}
        options={KIND_OPTIONS}
        onSelect={(next) => {
          void navigate({
            to: "/saved",
            search: { kind: next === "ALL" ? undefined : next },
          });
        }}
      />

      {actionError !== null && (
        <div className="hn-banner hn-banner-error" role="alert">
          {actionError}
        </div>
      )}

      <LoadingBlock
        values={{ items: Loaded.strict(Loaded.fromQuery(savedQuery)) }}
      >
        {({ items }) =>
          items.length === 0 ? (
            <p className="hn-loading-box">No saved stories or favorites yet.</p>
          ) : (
            <ul className="hn-story-list">
              {items.map((item) => (
                <li
                  key={`${item.kind}-${String(item.itemId)}`}
                  className="hn-list-row"
                >
                  <div>
                    {item.urlSnapshot === null ? (
                      <Link to="/item/$id" params={{ id: String(item.itemId) }}>
                        {item.titleSnapshot ??
                          `Not available (item ${String(item.itemId)})`}
                      </Link>
                    ) : (
                      <a href={item.urlSnapshot} rel="noopener noreferrer">
                        {item.titleSnapshot ??
                          `Not available (item ${String(item.itemId)})`}
                      </a>
                    )}
                  </div>
                  <div className="hn-story-meta">
                    <span>
                      {item.kind === "BOOKMARK" ? "saved" : "hn favorite"}
                    </span>
                    {item.authorSnapshot !== null && (
                      <span>
                        {item.excerptSnapshot !== null && "comment "}by{" "}
                        <Link
                          to="/user/$username"
                          params={{ username: item.authorSnapshot }}
                          search={{ tab: undefined, page: 1 }}
                        >
                          {item.authorSnapshot}
                        </Link>
                      </span>
                    )}
                    <span aria-hidden="true">|</span>
                    {item.storyId === null ? (
                      <Link to="/item/$id" params={{ id: String(item.itemId) }}>
                        {item.excerptSnapshot === null ? "comments" : "context"}
                      </Link>
                    ) : (
                      <Link
                        to="/item/$id"
                        params={{ id: String(item.storyId) }}
                        hash={`c-${String(item.itemId)}`}
                      >
                        context
                      </Link>
                    )}
                    {item.kind === "BOOKMARK" && (
                      <>
                        <span aria-hidden="true">|</span>
                        <button
                          type="button"
                          onClick={() => {
                            removeBookmark.mutate({
                              itemId: item.itemId,
                              saved: false,
                            });
                          }}
                        >
                          remove
                        </button>
                      </>
                    )}
                    {item.kind === "HN_FAVORITE" && writesEnabled && (
                      <>
                        <span aria-hidden="true">|</span>
                        <button
                          type="button"
                          onClick={() => {
                            unfavoriteMutation.mutate({
                              itemId: item.itemId,
                              favorited: false,
                            });
                          }}
                        >
                          unfavorite
                        </button>
                      </>
                    )}
                  </div>
                  {item.excerptSnapshot !== null && (
                    <p className="hn-richtext">{item.excerptSnapshot}</p>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </LoadingBlock>
    </div>
  );
}
