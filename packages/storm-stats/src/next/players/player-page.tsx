import { useCallback, type ReactNode } from "react";
import { getRouteApi, useLocation } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { Panel, Tabs } from "@shepherdjerred/storm-theme/react";
import {
  playerPagePath,
  PlayerPageHeaderSchema,
  type PlayerPageHeader,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import { ViewerInfoSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  displayPlayerName,
  knownPlayerName,
} from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { learnPageTitle } from "@shepherdjerred/storm-stats/next/frame/static-chrome.ts";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { useCurrentSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { profileSections } from "./sections.ts";
import { CompareSection } from "./profile/compare.tsx";
import { FightingSection } from "./profile/fighting.tsx";
import { GamesSection } from "./profile/games.tsx";
import { ProfileHeader } from "./profile/header.tsx";
import { OverviewSection } from "./profile/overview.tsx";
import { OwnerSection, useOwner } from "./profile/owner.tsx";
import { PerksSection } from "./profile/perks.tsx";
import { ProgressSection } from "./profile/progress.tsx";
import { SessionsSection } from "./profile/sessions.tsx";
import { FindPlayer, TownCard } from "./profile/side.tsx";
import { StaffSection } from "./profile/staff.tsx";
import { SurvivalSection } from "./profile/survival.tsx";
import { TradeSection } from "./profile/trade.tsx";
import "./players.css";
import "./profile/profile.css";

const route = getRouteApi("/player/$id");

type SectionId = (typeof profileSections)[number]["id"];

/** The tabs with a `?tab=` address. The last three aren't for everyone. */
const TABS = [
  { id: "history", label: "Sessions" },
  { id: "compare", label: "Compare" },
  { id: "friends", label: "My friends" },
  { id: "connection", label: "My connection" },
  { id: "staff", label: "Staff" },
] as const;
type TabId = (typeof TABS)[number]["id"];
type Current = "overview" | SectionId | TabId;

const SECTIONS: Readonly<
  Record<SectionId, (player: PlayerPageHeader) => ReactNode>
> = {
  perks: (player) => <PerksSection uuid={player.uuid} />,
  progress: (player) => <ProgressSection uuid={player.uuid} />,
  survival: (player) => <SurvivalSection uuid={player.uuid} />,
  fighting: (player) => (
    <FightingSection uuid={player.uuid} nowIso={player.generatedAt} />
  ),
  trade: (player) => <TradeSection uuid={player.uuid} home={player.home} />,
  games: (player) => <GamesSection uuid={player.uuid} />,
};

type Shown = {
  readonly current: Current;
  readonly player: PlayerPageHeader;
  readonly path: string;
  /** The address's `with` parameter. */
  readonly other: string;
  /** The signed-in viewer's own player. */
  readonly me: string | null;
};

function content({ current, player, path, other, me }: Shown): ReactNode {
  const section = profileSections.find(({ id }) => id === current);
  if (section !== undefined) return SECTIONS[section.id](player);
  if (current === "history")
    return <SessionsSection uuid={player.uuid} path={path} />;
  if (current === "compare")
    return (
      <CompareSection
        nowIso={player.generatedAt}
        uuid={player.uuid}
        path={path}
        other={other}
        me={me === player.uuid ? null : me}
      />
    );
  if (current === "friends" || current === "connection")
    return <OwnerSection tab={current} uuid={player.uuid} />;
  if (current === "staff") return <StaffSection uuid={player.uuid} />;
  return <OverviewSection uuid={player.uuid} />;
}

function Profile({
  player,
  path,
}: {
  readonly player: PlayerPageHeader;
  readonly path: string;
}) {
  const { tab } = route.useSearch();
  const search = new URLSearchParams(
    useLocation({ select: (location) => location.searchStr }),
  );
  const section = useCurrentSection(profileSections);
  const viewer = useApiQuery("/api/v1/viewer", ViewerInfoSchema, "viewer");
  const owner = useOwner();
  const staff =
    viewer.state.status === "done" && viewer.state.data.role === "staff";
  const me = owner.player?.uuid ?? null;
  const asked = TABS.find((item) => item.id === tab)?.id;
  // Someone else's friends tab says to sign in; a stranger's staff tab is gone.
  const current: Current =
    asked !== undefined && (asked !== "staff" || staff)
      ? asked
      : (section?.id ?? "overview");
  const shown = (id: TabId) =>
    id === current ||
    (id === "staff"
      ? staff
      : id === "friends" || id === "connection"
        ? me === player.uuid
        : true);
  const [perks, ...rest] = profileSections;
  const link = (item: (typeof profileSections)[number]) => ({
    ...item,
    href: `${path}#${item.id}`,
  });
  const tabLink = (item: (typeof TABS)[number]) => ({
    ...item,
    href: `${path}?tab=${item.id}`,
  });
  const [history, ...others] = TABS;
  return (
    <div className="playersLayout">
      <div className="playersHead profileCard">
        <ProfileHeader player={player} />
        <Tabs
          label="Player sections"
          current={current}
          items={[
            { id: "overview", label: "Overview", href: path },
            link(perks),
            tabLink(history),
            ...rest.map((item) => link(item)),
            ...others
              .filter((item) => shown(item.id))
              .map((item) => tabLink(item)),
          ]}
        />
      </div>
      <div className="playersMain">
        {content({
          current,
          player,
          path,
          other: search.get("with")?.trim() ?? "",
          me,
        })}
      </div>
      <aside className="playersSide" aria-label="More about players">
        <FindPlayer />
        <TownCard home={player.home} />
        {me === player.uuid ? null : (
          <Panel variant="minor" title="Only you see">
            <p>On your own page you also get My friends and My connection.</p>
          </Panel>
        )}
      </aside>
    </div>
  );
}

/** Puts what the page learned into the browser tab. */
function TabTitle({ name }: { readonly name: string | null }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const title = useCallback(() => {
    learnPageTitle(pathname, name);
  }, [pathname, name]);
  return <span hidden ref={title} />;
}

function NotFound({ id }: { readonly id: string }) {
  const name = knownPlayerName(id);
  return (
    <>
      <TabTitle name={null} />
      <PageHeader
        title={name === null ? "Player not found" : `No player named ${name}`}
      />
      <Panel variant="minor" title="Look for them">
        <p>
          There’s no page for that exact name.{" "}
          <SiteLink
            href={
              name === null
                ? "/players"
                : `/players?q=${encodeURIComponent(name)}`
            }
          >
            Search players
          </SiteLink>
        </p>
      </Panel>
    </>
  );
}

export function PlayerPage(): ReactNode {
  const { id } = route.useParams();
  const query = useApiQuery(playerPagePath(id), PlayerPageHeaderSchema);
  const path = `/player/${encodeURIComponent(id)}`;
  if (query.state.status === "done" || query.state.status === "degraded")
    return (
      <QueryRegion query={query} label="Loading player">
        {(player) => (
          <>
            <TabTitle name={displayPlayerName(player.name, player.uuid)} />
            <Profile key={player.uuid} player={player} path={path} />
          </>
        )}
      </QueryRegion>
    );
  const missing =
    query.state.status === "error" &&
    query.state.errors.some(
      (entry) => Loaded.messageOf(entry.error) === "Player not found",
    );
  if (missing) return <NotFound id={id} />;
  return (
    <>
      <PageHeader />
      <QueryRegion query={query} label="Loading player">
        {() => null}
      </QueryRegion>
    </>
  );
}
