import { Popover } from "@base-ui/react/popover";
import { ChevronDown, Copy, ExternalLink } from "lucide-react";
import { useMemo } from "react";
import type { MapSummary, OnlinePlayer } from "#src/engine/bluemap-contract.ts";
import type { ForumViewerState } from "#src/engine/use-livemap.ts";
import { groupStormWorlds } from "#src/worlds/storm-worlds.ts";

type SiteNavLink = {
  readonly label: string;
  readonly description: string;
  readonly href?: string;
  readonly active?: boolean;
};

const STORM_NETWORK_LINKS: readonly SiteNavLink[] = [
  {
    label: "Home",
    description: "The Storm community forum",
    href: "https://ts-mc.net/",
  },
  {
    label: "LiveMap",
    description: "Interactive 3D worlds (you are here)",
    active: true,
  },
  {
    label: "Docs",
    description: "Player guides, commands & lore",
    href: "https://docs.ts-mc.net/",
  },
  {
    label: "Stats",
    description: "Leaderboards & player telemetry",
    href: "https://stats.ts-mc.net/",
  },
  {
    label: "Forums",
    description: "Discussions & announcements",
    href: "https://ts-mc.net/forums/",
  },
  {
    label: "What's new",
    description: "Recent posts & community activity",
    href: "https://ts-mc.net/whats-new/",
  },
  {
    label: "Members",
    description: "Community roster & online visitors",
    href: "https://ts-mc.net/members/",
  },
];

function countPlayersInWorld(
  players: readonly OnlinePlayer[],
  mapId: string,
  activeMapId: string | null,
): number {
  let count = 0;
  for (const player of players) {
    if (player.mapId === mapId) {
      count += 1;
    } else if (
      mapId === activeMapId &&
      !player.foreign &&
      player.mapId === null
    ) {
      count += 1;
    }
  }
  return count;
}

export type StormSiteMenuProps = {
  readonly open: boolean;
  readonly forumViewer: ForumViewerState;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCopyServerIp: () => void;
};

export function StormSiteMenu({
  open,
  forumViewer,
  onOpenChange,
  onCopyServerIp,
}: StormSiteMenuProps): React.JSX.Element {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger
        className="c-brand-cap"
        aria-label="The Storm site navigation and account"
        title="The Storm site navigation & account"
      >
        <img
          className="logo-mark"
          src="storm/brand/mark.svg"
          alt=""
          aria-hidden="true"
        />
        <span className="c-brand-name">The Storm</span>
        <ChevronDown size={14} aria-hidden="true" className="c-chev" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="start"
          sideOffset={10}
          collisionPadding={12}
          className="lm-popover-positioner"
        >
          <Popover.Popup
            className="lm-popover hud-glass"
            aria-label="The Storm Network"
          >
            <div className="lm-group-label">The Storm Network</div>
            {STORM_NETWORK_LINKS.map((link) =>
              link.active === true || link.href === undefined ? (
                <div
                  key={link.label}
                  className="lm-option is-active"
                  aria-current="page"
                >
                  <span className="lm-option-meta">
                    <span className="lm-option-name">{link.label}</span>
                    <span className="lm-option-desc">{link.description}</span>
                  </span>
                  <span className="lm-badge live">Here</span>
                </div>
              ) : (
                <a
                  key={link.label}
                  className="lm-option"
                  href={link.href}
                  rel="noopener noreferrer"
                  onClick={() => {
                    onOpenChange(false);
                  }}
                >
                  <span className="lm-option-meta">
                    <span className="lm-option-name">{link.label}</span>
                    <span className="lm-option-desc">{link.description}</span>
                  </span>
                  <ExternalLink
                    size={13}
                    aria-hidden="true"
                    className="lm-ext-icon"
                  />
                </a>
              ),
            )}

            <div className="lm-group-label lm-group-spaced">
              {forumViewer.viewer === null
                ? "Forum Account & Server"
                : "Signed in via Forum Sync"}
            </div>
            <div className="lm-row">
              {forumViewer.viewer === null ? (
                <div className="lm-account-links">
                  <a
                    className="lm-mini-btn"
                    href={forumViewer.links.login}
                    rel="noopener noreferrer"
                  >
                    Log in
                  </a>
                  {forumViewer.links.register === null ? null : (
                    <a
                      className="lm-mini-btn"
                      href={forumViewer.links.register}
                      rel="noopener noreferrer"
                    >
                      Register
                    </a>
                  )}
                </div>
              ) : (
                <div className="lm-player-cell">
                  {forumViewer.viewer.avatar === null ||
                  forumViewer.viewer.avatar === undefined ? (
                    <span className="lm-avatar" aria-hidden="true">
                      {forumViewer.viewer.username.slice(0, 2).toUpperCase()}
                    </span>
                  ) : (
                    <img
                      className="lm-avatar-img"
                      src={forumViewer.viewer.avatar}
                      alt=""
                      width={26}
                      height={26}
                    />
                  )}
                  <div>
                    <a
                      className="lm-account-name"
                      href={
                        forumViewer.viewer.profile ?? forumViewer.links.account
                      }
                      rel="noopener noreferrer"
                    >
                      {forumViewer.viewer.username}
                    </a>
                    <div className="lm-muted-sub">ts-mc.net account synced</div>
                  </div>
                </div>
              )}
              <button
                type="button"
                className="lm-mini-btn is-active"
                onClick={onCopyServerIp}
              >
                <Copy size={12} aria-hidden="true" />
                <span>ts-mc.net</span>
              </button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export type StormWorldMenuProps = {
  readonly open: boolean;
  readonly maps: readonly MapSummary[];
  readonly activeMapId: string | null;
  readonly activeWorldLabel: string;
  readonly players: readonly OnlinePlayer[];
  readonly onOpenChange: (open: boolean) => void;
  readonly onSwitchMap: (mapId: string) => void;
};

export function StormWorldMenu({
  open,
  maps,
  activeMapId,
  activeWorldLabel,
  players,
  onOpenChange,
  onSwitchMap,
}: StormWorldMenuProps): React.JSX.Element {
  const worldSections = useMemo(() => groupStormWorlds(maps), [maps]);

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger
        className="c-world-cap"
        aria-label={`Switch world, current world ${activeWorldLabel}`}
      >
        <span className="c-world-label">{activeWorldLabel}</span>
        <ChevronDown size={13} aria-hidden="true" className="c-chev" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="start"
          sideOffset={10}
          collisionPadding={12}
          className="lm-popover-positioner"
        >
          <Popover.Popup className="lm-popover hud-glass" aria-label="Worlds">
            {worldSections.length === 0 ? (
              <div className="lm-empty-note">Waiting for world list…</div>
            ) : (
              worldSections.map((section) => (
                <div key={section.group}>
                  <div className="lm-group-label">{section.group}</div>
                  {section.worlds.map(({ map, meta }) => {
                    const onlineCount = countPlayersInWorld(
                      players,
                      map.id,
                      activeMapId,
                    );
                    const isActive = map.id === activeMapId;
                    return (
                      <button
                        key={map.id}
                        type="button"
                        className={`lm-option${isActive ? " is-active" : ""}`}
                        aria-pressed={isActive}
                        onClick={() => {
                          onSwitchMap(map.id);
                          onOpenChange(false);
                        }}
                      >
                        <span className="lm-option-meta">
                          <span className="lm-option-name">{meta.label}</span>
                          <span className="lm-option-desc">
                            {meta.description}
                          </span>
                        </span>
                        <span
                          className={`lm-badge${onlineCount > 0 ? " live" : ""}`}
                        >
                          {onlineCount > 0 ? `● ${String(onlineCount)}` : "0"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
