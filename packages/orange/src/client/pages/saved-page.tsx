import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type {
  SavedKind,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

export function SavedPage(props: { readonly viewer: ViewerState | undefined }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<SavedKind | "ALL">("ALL");
  const authenticated = props.viewer?.authenticated === true;

  const savedQuery = useQuery(
    trpc.library.listSaved.queryOptions(kind === "ALL" ? {} : { kind }, {
      enabled: authenticated,
    }),
  );

  const removeBookmark = useMutation(
    trpc.library.toggleBookmark.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: trpc.library.pathKey(),
        });
      },
    }),
  );

  if (!authenticated) {
    return (
      <div className="hn-section-card">
        <h1>Saved &amp; Favorites</h1>
        <p>
          <Link to="/login">Sign in with Hacker News</Link> to view your synced
          bookmarks and HN favorites.
        </p>
      </div>
    );
  }

  return (
    <div>
      <h1 className="sr-only">Saved &amp; Favorites</h1>
      <div className="hn-chrono-bar">
        <div
          className="hn-filter-pills"
          role="group"
          aria-label="Saved item type"
        >
          <button
            type="button"
            className={kind === "ALL" ? "hn-pill is-active" : "hn-pill"}
            onClick={() => {
              setKind("ALL");
            }}
          >
            All
          </button>
          <button
            type="button"
            className={kind === "BOOKMARK" ? "hn-pill is-active" : "hn-pill"}
            onClick={() => {
              setKind("BOOKMARK");
            }}
          >
            1P Bookmarks
          </button>
          <button
            type="button"
            className={kind === "HN_FAVORITE" ? "hn-pill is-active" : "hn-pill"}
            onClick={() => {
              setKind("HN_FAVORITE");
            }}
          >
            HN Favorites
          </button>
        </div>
      </div>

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
                  className="hn-section-card"
                  style={{
                    marginBottom: 0,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "10px",
                  }}
                >
                  <div>
                    <div>
                      {item.urlSnapshot === null ? (
                        <Link
                          to="/item/$id"
                          params={{ id: String(item.itemId) }}
                        >
                          <strong>
                            {item.titleSnapshot ??
                              `Item #${String(item.itemId)}`}
                          </strong>
                        </Link>
                      ) : (
                        <a href={item.urlSnapshot} rel="noopener noreferrer">
                          <strong>
                            {item.titleSnapshot ??
                              `Item #${String(item.itemId)}`}
                          </strong>
                        </a>
                      )}
                    </div>
                    <div className="hn-story-meta">
                      <span className="hn-best-rank-tag">
                        {item.kind === "BOOKMARK" ? "bookmark" : "hn favorite"}
                      </span>
                      {item.authorSnapshot !== null && (
                        <span>by {item.authorSnapshot}</span>
                      )}
                      <Link to="/item/$id" params={{ id: String(item.itemId) }}>
                        comments
                      </Link>
                    </div>
                  </div>
                  {item.kind === "BOOKMARK" && (
                    <button
                      type="button"
                      className="hn-btn"
                      onClick={() => {
                        removeBookmark.mutate({
                          itemId: item.itemId,
                          saved: false,
                        });
                      }}
                    >
                      Remove
                    </button>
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
