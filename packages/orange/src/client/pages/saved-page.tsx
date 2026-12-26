import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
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
  readonly viewer: ViewerState | undefined;
}) {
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
        onSelect={setKind}
      />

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
                        >
                          {item.authorSnapshot}
                        </Link>
                      </span>
                    )}
                    <span aria-hidden="true">|</span>
                    <Link to="/item/$id" params={{ id: String(item.itemId) }}>
                      {item.excerptSnapshot === null ? "comments" : "context"}
                    </Link>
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
