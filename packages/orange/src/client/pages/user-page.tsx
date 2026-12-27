import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { hnUserUrl } from "@shepherdjerred/orange/shared/links.ts";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";
import { RichText } from "@shepherdjerred/orange/client/components/rich-text.tsx";
import { TextTabs } from "@shepherdjerred/orange/client/components/text-tabs.tsx";
import { UserBadge } from "@shepherdjerred/orange/client/components/user-badge.tsx";
import { useKnownUser } from "@shepherdjerred/orange/client/lib/known-users.ts";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import {
  formatExactUnix,
  formatRelativeUnix,
} from "@shepherdjerred/orange/client/lib/time.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import {
  UserActivityTab,
  UserPersonalListTab,
} from "./user/user-list-tabs.tsx";
import {
  UserRepliesTab,
  UserThreadsTab,
  type UserProfileTab,
} from "./user/user-threads-tabs.tsx";

function isoDayFromUnix(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

export default function UserPage(props: {
  readonly username: string;
  readonly tab?: UserProfileTab | undefined;
  readonly page?: number | undefined;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const query = useQuery(
    trpc.users.profile.queryOptions({ username: props.username }),
  );
  const loaded = Loaded.fromQuery(query);
  const known = useKnownUser(props.username);
  const isOwnProfile =
    props.viewer?.authenticated === true &&
    props.viewer.account?.hnUsername.toLowerCase() ===
      props.username.toLowerCase();

  const defaultTab: UserProfileTab = isOwnProfile ? "replies" : "submissions";
  const requestedTab = props.tab ?? defaultTab;
  const activeTab: UserProfileTab =
    !isOwnProfile && (requestedTab === "upvoted" || requestedTab === "hidden")
      ? defaultTab
      : requestedTab;
  const activePage = props.page ?? 1;

  const tabOptions: readonly {
    readonly value: UserProfileTab;
    readonly label: string;
  }[] = isOwnProfile
    ? [
        { value: "replies", label: "replies" },
        { value: "threads", label: "threads" },
        { value: "comments", label: "comments" },
        { value: "submissions", label: "submissions" },
        { value: "upvoted", label: "upvoted" },
        { value: "hidden", label: "hidden" },
      ]
    : [
        { value: "submissions", label: "submissions" },
        { value: "comments", label: "comments" },
        { value: "threads", label: "threads" },
        { value: "replies", label: "replies" },
      ];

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

        const createdDay = isoDayFromUnix(profile.created);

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
                  <Link to="/front" search={{ day: createdDay, page: 1 }}>
                    {formatRelativeUnix(profile.created)}
                  </Link>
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
              label="Activity to show"
              value={activeTab}
              options={tabOptions}
              onSelect={(next) => {
                void navigate({
                  to: "/user/$username",
                  params: { username: props.username },
                  search: { tab: next, page: 1 },
                });
              }}
            />

            {activeTab === "replies" && (
              <UserRepliesTab
                username={profile.username}
                viewer={props.viewer}
              />
            )}
            {activeTab === "threads" && (
              <UserThreadsTab
                username={profile.username}
                viewer={props.viewer}
              />
            )}
            {activeTab === "submissions" && (
              <UserActivityTab
                username={profile.username}
                kind="story"
                page={activePage}
              />
            )}
            {activeTab === "comments" && (
              <UserActivityTab
                username={profile.username}
                kind="comment"
                page={activePage}
              />
            )}
            {(activeTab === "upvoted" || activeTab === "hidden") && (
              <UserPersonalListTab kind={activeTab} />
            )}
          </div>
        );
      }}
    </LoadingBlock>
  );
}
