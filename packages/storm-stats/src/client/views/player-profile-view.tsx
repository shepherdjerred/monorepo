import { useId, type ReactNode } from "react";
import { Clock, HeartPulse, Shield, Wifi } from "lucide-react";
import type { ViewerRole } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  PlayerProfileResponseSchema,
  type PlayerGameplayCard,
  type PlayerProfileIdentity,
  type PlayerProfileResponse,
  type PlayerProgressionCard,
} from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import {
  displayPlayerName,
  knownPlayerName,
} from "@shepherdjerred/storm-stats/shared/player-name.ts";
import {
  buildPlayerApiUrl,
  isNotFoundError,
  useApiQuery,
} from "@shepherdjerred/storm-stats/client/api.ts";
import {
  formatActiveRatio,
  formatCount,
  formatDateTime,
  formatDurationMs,
  formatHours,
  formatInt,
  formatModeLabel,
  formatPercent,
  formatPing,
  formatRelativeTime,
  formatTitleIdentifier,
  formatWorldLabel,
} from "@shepherdjerred/storm-stats/client/format.ts";
import {
  buildRouteHref,
  DEFAULT_PLAYERS_QUERY,
  setPageDocumentTitle,
} from "@shepherdjerred/storm-stats/client/router.ts";
import { playerPageTitle } from "@shepherdjerred/storm-stats/shared/routes.ts";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import {
  ActivityGroupBadge,
  PlatformBadge,
  PlayerAvatar,
  renderQueryGate,
} from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  ActivityCalendarHeatmap,
  ShareBreakdownPanel,
} from "@shepherdjerred/storm-stats/client/components/charts-matrix.tsx";
import { SessionsAccordion } from "@shepherdjerred/storm-stats/client/components/sessions-accordion.tsx";
import {
  SearchableTabPanel,
  TabListBar,
  type TabDescriptor,
} from "@shepherdjerred/storm-stats/client/components/tabs.tsx";
import {
  PlayerEconomyPanel,
  PlayerMinigamesPanel,
  PlayerSurvivalPanel,
} from "./player-domain-panels.tsx";
import { PlayerCombatPanel } from "@shepherdjerred/storm-stats/client/components/combat-feed-table.tsx";
import {
  formatStormTierBadge,
  kpi,
  KpiGrid,
  PanelFrame,
  PlayerProgressionPanel,
} from "./player-profile-panels.tsx";
import { PlayerStaffInspectPanel } from "./player-staff-panel.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";

type ProfileTabId =
  | "overview"
  | "progression"
  | "survival"
  | "combat"
  | "economy"
  | "minigames"
  | "staff";

const PROFILE_TABS_MAP: Readonly<Record<string, ProfileTabId>> = {
  overview: "overview",
  progression: "progression",
  survival: "survival",
  combat: "combat",
  economy: "economy",
  minigames: "minigames",
  staff: "staff",
};

function resolveProfileTab(rawTab: string, isStaff: boolean): ProfileTabId {
  const parsed = PROFILE_TABS_MAP[rawTab] ?? "overview";
  return !isStaff && parsed === "staff" ? "overview" : parsed;
}

export function PlayerProfileView({
  playerId,
  tab,
  viewerRole,
  onTabChange,
}: {
  readonly playerId: string;
  readonly tab: string;
  readonly viewerRole: ViewerRole;
  readonly onTabChange: (nextTab: string) => void;
}) {
  const query = useApiQuery(
    buildPlayerApiUrl(playerId),
    PlayerProfileResponseSchema,
  );
  if (query.state.status === "done" || query.state.status === "degraded") {
    const { player } = query.state.data;
    setPageDocumentTitle(
      playerPageTitle(displayPlayerName(player.name, player.uuid)),
    );
  }
  if (
    query.state.status === "error" &&
    query.state.errors.some((entry) => isNotFoundError(entry.error))
  ) {
    return <PlayerNotFoundNotice playerId={playerId} />;
  }
  // Profiles of unnamed players are linked by UUID, which is never displayed.
  const routeName = knownPlayerName(playerId);
  const label = routeName ?? "player";

  return (
    <div className="stack-lg">
      {query.state.status === "done" ||
      query.state.status === "degraded" ? null : (
        <PageHeader>
          <div>
            <h1 id="page-heading" tabIndex={-1}>
              Player Profile{routeName === null ? null : ` · ${routeName}`}
            </h1>
            <p className="page-subtitle">
              Inspecting Storm session history, progression, survival, combat,
              economy, and minigame statistics.
            </p>
          </div>
        </PageHeader>
      )}
      {renderQueryGate(query, `Loading profile for ${label}…`, (data) => (
        <PlayerProfileLoaded
          key={data.player.uuid}
          data={data}
          tab={tab}
          viewerRole={viewerRole}
          onTabChange={onTabChange}
        />
      ))}
    </div>
  );
}

/** The API answers 404 "Player not found" for an unknown name or UUID. */
function PlayerNotFoundNotice({ playerId }: { readonly playerId: string }) {
  setPageDocumentTitle("Player Not Found");
  const routeName = knownPlayerName(playerId);
  return (
    <div className="stack-lg">
      <PageHeader>
        <h1 id="page-heading" tabIndex={-1}>
          {routeName === null
            ? "Player not found"
            : `No player named ${routeName}`}
        </h1>
      </PageHeader>
      <p className="block-message">
        Nobody with that exact name or UUID has joined The Storm. The player
        directory also finds partial names.
      </p>
      {routeName === null ? null : (
        <p className="form-actions">
          <SpaLink
            href={buildRouteHref({
              kind: "players",
              query: { ...DEFAULT_PLAYERS_QUERY, q: routeName },
            })}
            className="btn btn-primary"
          >
            Search players for “{routeName}”
          </SpaLink>
        </p>
      )}
    </div>
  );
}

function formatOnlineStatusText(player: PlayerProfileIdentity): string {
  const base = player.afk ? "Online (AFK)" : "Online Now";
  const world =
    player.currentWorld === null ? null : formatWorldLabel(player.currentWorld);
  const mode =
    player.currentMode === null ? null : formatModeLabel(player.currentMode);
  const w = world === null ? "" : ` · ${world}`;
  const m = mode === null || mode === world ? "" : ` (${mode})`;
  return `${base}${w}${m}`;
}

function formatTownBadge(gameplay: PlayerGameplayCard | null): string | null {
  const townName = gameplay?.townName ?? null;
  if (townName === null) {
    return null;
  }
  const prefix = gameplay?.townKind === "camp" ? "Camp · " : "";
  const role = gameplay?.townRole ?? null;
  return role === null
    ? `${prefix}${townName}`
    : `${prefix}${townName} · ${formatTitleIdentifier(role)}`;
}

function PlayerIdentityHeader({
  player,
  gameplay,
  progression,
}: {
  readonly player: PlayerProfileIdentity;
  readonly gameplay: PlayerGameplayCard | null;
  readonly progression: PlayerProgressionCard | null;
}) {
  const townLabel = formatTownBadge(gameplay);
  const highestTier = progression?.highestStormTier ?? 0;
  const shownName = displayPlayerName(player.name, player.uuid);
  const nickname = knownPlayerName(player.nickname, player.uuid);

  return (
    <div className="panel">
      <div className="profile-header-row">
        <div className="profile-identity-main">
          <PlayerAvatar seed={player.uuid} skinHash={player.skinHash} large />
          <div>
            <div className="profile-name-row">
              <h1 id="page-heading" tabIndex={-1}>
                {shownName}
              </h1>
              {nickname === null || nickname === shownName ? null : (
                <span className="pill pill-neutral">“{nickname}”</span>
              )}
              {player.online ? (
                <span className="pill pill-regular">
                  {formatOnlineStatusText(player)}
                </span>
              ) : (
                <span className="pill pill-inactive">
                  Last seen {formatRelativeTime(player.lastSeenAt)}
                </span>
              )}
            </div>

            <div className="profile-badges-row">
              <ActivityGroupBadge
                group={player.activityGroup}
                index={player.activityIndex}
              />
              <span className="pill pill-purple">
                <Shield size={12} aria-hidden="true" />
                <span>{formatTitleIdentifier(player.primaryGroup)}</span>
              </span>
              {townLabel === null ? null : (
                <span className="pill pill-gold">{townLabel}</span>
              )}
              {highestTier > 0 ? (
                <span className="pill pill-group pill-active">
                  {formatStormTierBadge(highestTier)}
                </span>
              ) : null}
              {progression?.discordLinked === true ? (
                <span className="pill">Discord Linked</span>
              ) : null}
              <PlatformBadge
                platform={player.platform}
                version={player.clientVersion}
              />
            </div>
          </div>
        </div>

        <div className="profile-timestamps">
          <div>
            First seen: <strong>{formatDateTime(player.firstSeenAt)}</strong>
          </div>
          <div>
            Last seen: <strong>{formatDateTime(player.lastSeenAt)}</strong>
          </div>
        </div>
      </div>
    </div>
  );
}

function buildProfileTabs(
  data: PlayerProfileResponse,
  isStaff: boolean,
  domId: (id: ProfileTabId) => string,
): TabDescriptor<ProfileTabId>[] {
  const { player, gameplay } = data;
  const tab = (
    id: ProfileTabId,
    label: string,
    badge?: string,
  ): TabDescriptor<ProfileTabId> => ({ id, tabDomId: domId(id), label, badge });
  return [
    tab("overview", "Overview", formatInt(player.sessionsCount)),
    tab(
      "progression",
      "Progression",
      gameplay !== null && gameplay.powerLevel > 0
        ? `Pwr ${formatInt(gameplay.powerLevel)}`
        : undefined,
    ),
    tab("survival", "Survival & Vanilla"),
    tab("combat", "Combat", `${formatInt(data.combat.pvpKills)}K`),
    tab("economy", "Economy & Builds"),
    tab(
      "minigames",
      "Minigames",
      gameplay !== null && gameplay.rwfMatches > 0
        ? `${formatInt(gameplay.rwfWins)}W`
        : undefined,
    ),
    ...(isStaff ? [tab("staff", "Staff Inspect")] : []),
  ];
}

function PlayerOverviewTab({ data }: { readonly data: PlayerProfileResponse }) {
  return (
    <>
      <PanelFrame
        title="365-Day Personal Activity Calendar"
        subtitle="Daily active hours over the past year"
      >
        <ActivityCalendarHeatmap
          days={data.calendar365d}
          caption={`${displayPlayerName(data.player.name, data.player.uuid)} 365-day activity heatmap`}
          maxDays={365}
        />
      </PanelFrame>
      <div className="grid-2">
        <ShareBreakdownPanel
          title="World Playtime Breakdown"
          subtitle="Personal active hours by world"
          items={data.worldBreakdown.map((w) => ({
            key: w.world,
            label: w.label,
            sharePercent: w.sharePercent,
            detail: `${formatHours(w.activeHours)} active`,
          }))}
        />
        <ShareBreakdownPanel
          title="Game Mode Breakdown"
          subtitle="Personal active hours by mode"
          items={data.modeBreakdown.map((m) => ({
            key: m.mode,
            label: m.label,
            sharePercent: m.sharePercent,
            detail: `${formatHours(m.activeHours)} active`,
          }))}
        />
      </div>
      <PanelFrame
        title="Recent Sessions"
        subtitle={`Latest ${formatCount(data.recentSessions.length, "session")} for ${displayPlayerName(data.player.name, data.player.uuid)}`}
      >
        <SessionsAccordion
          sessions={data.recentSessions}
          showPlayerIdentity={false}
        />
      </PanelFrame>
    </>
  );
}

function PlayerProfileLoaded({
  data,
  tab,
  viewerRole,
  onTabChange,
}: {
  readonly data: PlayerProfileResponse;
  readonly tab: string;
  readonly viewerRole: ViewerRole;
  readonly onTabChange: (nextTab: string) => void;
}) {
  const { player, gameplay, progression, vanilla } = data;
  const isStaff = viewerRole === "staff";
  const resolvedTab = resolveProfileTab(tab, isStaff);
  const baseId = useId();
  const domId = (id: ProfileTabId) => `${baseId}-tab-${id}`;
  const activePct = formatActiveRatio(player.activeMs, player.connectedMs);
  const survivalTicks = vanilla?.timeSinceDeathTicks ?? null;

  const panels: readonly {
    readonly id: ProfileTabId;
    readonly content: ReactNode;
  }[] = [
    { id: "overview", content: <PlayerOverviewTab data={data} /> },
    {
      id: "progression",
      content: (
        <PlayerProgressionPanel gameplay={gameplay} progression={progression} />
      ),
    },
    {
      id: "survival",
      content: <PlayerSurvivalPanel vanilla={vanilla} economy={data.economy} />,
    },
    {
      id: "combat",
      content: (
        <PlayerCombatPanel
          combat={data.combat}
          highestMobLevelSlain={data.combat.highestMobLevelSlain}
        />
      ),
    },
    {
      id: "economy",
      content: (
        <PlayerEconomyPanel gameplay={gameplay} economy={data.economy} />
      ),
    },
    {
      id: "minigames",
      content: (
        <PlayerMinigamesPanel gameplay={gameplay} minigames={data.minigames} />
      ),
    },
    ...(isStaff
      ? [
          {
            id: "staff" as const,
            content: <PlayerStaffInspectPanel playerId={player.uuid} />,
          },
        ]
      : []),
  ];

  return (
    <div className="stack-lg">
      <PlayerIdentityHeader
        player={player}
        gameplay={gameplay}
        progression={progression}
      />
      <KpiGrid
        ariaLabel="Player lifetime statistics"
        items={[
          kpi(
            "Active Playtime",
            Clock,
            formatDurationMs(player.activeMs),
            `${formatPercent(activePct, 1)} of ${formatDurationMs(player.connectedMs)} connected · ${formatDurationMs(player.afkMs)} AFK`,
          ),
          kpi(
            "Total Sessions",
            Clock,
            formatInt(player.sessionsCount),
            `Mean: ${formatDurationMs(player.meanSessionMs)} · Longest: ${formatDurationMs(player.longestSessionMs)}`,
          ),
          kpi(
            "Survival Streak",
            HeartPulse,
            survivalTicks === null ? "—" : formatDurationMs(survivalTicks * 50),
            survivalTicks === null
              ? "No vanilla survival sync yet"
              : `${formatHours(survivalTicks / 72_000)} since last death`,
          ),
          kpi(
            "Latency (Min / Avg / Max)",
            Wifi,
            <span className="mono">{formatPing(player.pingAvgMs)}</span>,
            <span className="mono">
              Min {formatPing(player.pingMinMs)} · Max{" "}
              {formatPing(player.pingMaxMs)}
            </span>,
          ),
        ]}
      />
      <div className="tabs-container">
        <TabListBar
          ariaLabel="Player profile sections"
          tabs={buildProfileTabs(data, isStaff, domId)}
          activeTab={resolvedTab}
          onSelect={onTabChange}
        />
        {panels.map((panel) => (
          <SearchableTabPanel
            key={panel.id}
            tabDomId={domId(panel.id)}
            active={resolvedTab === panel.id}
          >
            {panel.content}
          </SearchableTabPanel>
        ))}
      </div>
    </div>
  );
}
