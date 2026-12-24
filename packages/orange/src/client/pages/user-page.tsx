import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  hnUserUrl,
  type ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { RichText } from "@shepherdjerred/orange/client/components/rich-text.tsx";
import { UserBadge } from "@shepherdjerred/orange/client/components/user-badge.tsx";
import {
  formatExactUnix,
  formatRelativeUnix,
} from "@shepherdjerred/orange/client/lib/time.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

export function UserPage(props: {
  readonly username: string;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const [tab, setTab] = useState<"stories" | "comments">("stories");
  const query = useQuery(
    trpc.users.profile.queryOptions({ username: props.username }),
  );
  const loaded = Loaded.fromQuery(query);

  return (
    <LoadingBlock values={{ profile: loaded }}>
      {({ profile }) => {
        if (profile === null) {
          return (
            <div className="hn-loading-box">
              User <strong>{props.username}</strong> not found.
            </div>
          );
        }

        return (
          <div>
            <section className="hn-section-card">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  flexWrap: "wrap",
                  marginBottom: "8px",
                }}
              >
                <h1 style={{ margin: 0, fontSize: "16px" }}>
                  <UserBadge
                    username={profile.username}
                    note={profile.note}
                    authenticated={props.viewer?.authenticated === true}
                  />
                </h1>
                <a
                  href={hnUserUrl(profile.username)}
                  rel="noopener noreferrer"
                  target="_blank"
                  className="hn-btn"
                >
                  Open on HN
                </a>
              </div>

              <dl className="hn-kv-grid" style={{ margin: 0 }}>
                <dt style={{ color: "var(--hn-ink-meta)" }}>karma</dt>
                <dd style={{ margin: 0 }}>{profile.karma.toLocaleString()}</dd>
                <dt style={{ color: "var(--hn-ink-meta)" }}>created</dt>
                <dd
                  style={{ margin: 0 }}
                  title={formatExactUnix(profile.created)}
                >
                  {formatRelativeUnix(profile.created)}
                </dd>
                {profile.aboutBlocks.length > 0 && (
                  <>
                    <dt style={{ color: "var(--hn-ink-meta)" }}>about</dt>
                    <dd style={{ margin: 0 }}>
                      <RichText blocks={profile.aboutBlocks} />
                    </dd>
                  </>
                )}
              </dl>
            </section>

            <div className="hn-filter-pills" style={{ marginBottom: "10px" }}>
              <button
                type="button"
                className={tab === "stories" ? "hn-pill is-active" : "hn-pill"}
                onClick={() => {
                  setTab("stories");
                }}
              >
                Submissions ({profile.recentStories.length})
              </button>
              <button
                type="button"
                className={tab === "comments" ? "hn-pill is-active" : "hn-pill"}
                onClick={() => {
                  setTab("comments");
                }}
              >
                Comments ({profile.recentComments.length})
              </button>
            </div>

            {tab === "stories" ? (
              <ul className="hn-story-list">
                {profile.recentStories.map((hit) => (
                  <li
                    key={hit.id}
                    className="hn-section-card"
                    style={{ marginBottom: 0 }}
                  >
                    <div>
                      <Link to="/item/$id" params={{ id: String(hit.id) }}>
                        <strong>
                          {hit.title ?? `Item #${String(hit.id)}`}
                        </strong>
                      </Link>
                      {hit.domain !== null && (
                        <span className="hn-story-domain">({hit.domain})</span>
                      )}
                    </div>
                    <div className="hn-story-meta">
                      <span>{hit.points ?? 0} points</span>
                      <span>·</span>
                      <span>{formatRelativeUnix(hit.time)}</span>
                      <span>·</span>
                      <Link to="/item/$id" params={{ id: String(hit.id) }}>
                        {hit.numComments ?? 0} comments
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <ul className="hn-story-list">
                {profile.recentComments.map((hit) => (
                  <li
                    key={hit.id}
                    className="hn-section-card"
                    style={{ marginBottom: 0 }}
                  >
                    <div
                      className="hn-story-meta"
                      style={{ marginBottom: "6px" }}
                    >
                      <span>{formatRelativeUnix(hit.time)}</span>
                      {hit.storyId !== null && (
                        <>
                          <span>on</span>
                          <Link
                            to="/item/$id"
                            params={{ id: String(hit.storyId) }}
                          >
                            {hit.storyTitle ?? `Story #${String(hit.storyId)}`}
                          </Link>
                        </>
                      )}
                    </div>
                    <RichText blocks={hit.commentBlocks} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      }}
    </LoadingBlock>
  );
}
