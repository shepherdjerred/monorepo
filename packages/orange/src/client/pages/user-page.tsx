import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { hnUserUrl } from "@shepherdjerred/orange/shared/links.ts";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";
import { RichText } from "@shepherdjerred/orange/client/components/rich-text.tsx";
import { UserBadge } from "@shepherdjerred/orange/client/components/user-badge.tsx";
import {
  formatExactUnix,
  formatRelativeUnix,
} from "@shepherdjerred/orange/client/lib/time.ts";
import { TextTabs } from "@shepherdjerred/orange/client/components/text-tabs.tsx";
import { useKnownUser } from "@shepherdjerred/orange/client/lib/known-users.ts";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

export default function UserPage(props: {
  readonly username: string;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const [tab, setTab] = useState<"stories" | "comments">("stories");
  const query = useQuery(
    trpc.users.profile.queryOptions({ username: props.username }),
  );
  const loaded = Loaded.fromQuery(query);
  const known = useKnownUser(props.username);

  return (
    <LoadingBlock values={{ profile: loaded }}>
      {({ profile }) => {
        if (profile === null) {
          return (
            <div className="hn-loading-box">
              <PageTitle name={props.username} />
              User <strong>{props.username}</strong> not found.
            </div>
          );
        }

        return (
          <div>
            <PageTitle name={props.username} />
            <section className="hn-block">
              <dl className="hn-kv-grid">
                <dt>user</dt>
                <dd>
                  <h1>
                    <UserBadge
                      username={profile.username}
                      note={profile.note}
                      authenticated={props.viewer?.authenticated === true}
                    />
                  </h1>
                </dd>
                {known !== null && (
                  <>
                    <dt>known for</dt>
                    <dd>
                      {known.about}{" "}
                      <a
                        href={known.source}
                        rel="noopener noreferrer"
                        target="_blank"
                      >
                        source
                      </a>
                    </dd>
                  </>
                )}
                <dt>created</dt>
                <dd title={formatExactUnix(profile.created)}>
                  {formatRelativeUnix(profile.created)}
                </dd>
                <dt>karma</dt>
                <dd>{profile.karma.toLocaleString()}</dd>
                {profile.aboutBlocks.length > 0 && (
                  <>
                    <dt>about</dt>
                    <dd>
                      <RichText blocks={profile.aboutBlocks} />
                    </dd>
                  </>
                )}
                <dt>on hn</dt>
                <dd>
                  <a
                    href={hnUserUrl(profile.username)}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    profile
                  </a>
                </dd>
              </dl>
            </section>

            <TextTabs
              label="Posts to show"
              value={tab}
              options={[
                {
                  value: "stories",
                  label: `submissions (${String(profile.recentStories.length)})`,
                },
                {
                  value: "comments",
                  label: `comments (${String(profile.recentComments.length)})`,
                },
              ]}
              onSelect={setTab}
            />

            {tab === "stories" ? (
              <ul className="hn-story-list">
                {profile.recentStories.map((hit) => (
                  <li key={hit.id} className="hn-list-row">
                    <div>
                      <Link to="/item/$id" params={{ id: String(hit.id) }}>
                        {hit.title ?? `Item #${String(hit.id)}`}
                      </Link>
                      {hit.domain !== null && (
                        <span className="hn-story-domain">({hit.domain})</span>
                      )}
                    </div>
                    <div className="hn-story-meta">
                      <span>{hit.points ?? 0} points</span>
                      <span aria-hidden="true">|</span>
                      <span>{formatRelativeUnix(hit.time)}</span>
                      <span aria-hidden="true">|</span>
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
                  <li key={hit.id} className="hn-list-row">
                    <div className="hn-story-meta">
                      <span>{formatRelativeUnix(hit.time)}</span>
                      {hit.storyId !== null && (
                        <>
                          <span>on</span>
                          <Link
                            to="/item/$id"
                            params={{ id: String(hit.storyId) }}
                            hash={`c-${String(hit.id)}`}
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
