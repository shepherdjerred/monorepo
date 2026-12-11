import type { CSSProperties } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import type {
  ActivityGroup,
  Platform,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  activityGroupDescription,
  activityGroupLabel,
  activityGroupPillClass,
  buildAvatarDescriptor,
  formatDecimal,
  formatPlatform,
} from "@shepherdjerred/storm-stats/client/format.ts";
import {
  playerProfilePath,
  playerProfilePathFor,
} from "@shepherdjerred/storm-stats/client/router.ts";
import {
  displayPlayerName,
  knownPlayerName,
} from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { SpaLink } from "./spa-link.tsx";

type SkinHeadStyle = CSSProperties & { readonly "--skin": string };

/**
 * Same-origin URL of a skin PNG (the CSP only allows `img-src 'self' data:`).
 * The path avoids words like avatar or track that content blockers match.
 */
export function skinHeadUrl(skinHash: string): string {
  return `/api/v1/heads/${skinHash}.png`;
}

/**
 * A player's head: their real skin when the server knows one (`skinHash`),
 * otherwise the generated avatar for the seed. A null hash means no custom
 * skin is known, which is a normal state, not an error.
 */
export function PlayerAvatar({
  seed,
  skinHash = null,
  large = false,
}: {
  readonly seed: string;
  readonly skinHash?: string | null | undefined;
  readonly large?: boolean;
}) {
  if (skinHash !== null) {
    const style: SkinHeadStyle = {
      "--skin": `url("${skinHeadUrl(skinHash)}")`,
    };
    return (
      <span
        aria-hidden="true"
        data-skin-hash={skinHash}
        className={large ? "mc-head mc-head-lg" : "mc-head"}
        style={style}
      />
    );
  }
  const descriptor = buildAvatarDescriptor(seed);
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 8 8"
      shapeRendering="crispEdges"
      className={large ? "mc-avatar mc-avatar-lg" : "mc-avatar"}
    >
      <rect x="0" y="0" width="8" height="8" fill={descriptor.bg} />
      <rect x="1" y="0" width="6" height="2" fill={descriptor.primary} />
      {descriptor.activePixels.map(([x, y]) => (
        <rect
          key={`${String(x)}-${String(y)}`}
          x={x}
          y={y}
          width="1"
          height="1"
          fill={y <= 2 ? descriptor.highlight : descriptor.primary}
        />
      ))}
      <rect x="2" y="3" width="1" height="1" fill="#ffffff" />
      <rect x="5" y="3" width="1" height="1" fill="#ffffff" />
    </svg>
  );
}

export function PlayerIdentityLink({
  uuid,
  name,
  skinHash,
  nickname,
  online,
}: {
  readonly uuid?: string | null | undefined;
  readonly name: string;
  readonly skinHash?: string | null | undefined;
  readonly nickname?: string | null | undefined;
  readonly online?: boolean | undefined;
}) {
  const seed = uuid ?? name;
  const shownName = displayPlayerName(name, uuid);
  const knownNickname = knownPlayerName(nickname, uuid);
  const shownNickname = knownNickname === shownName ? null : knownNickname;
  let href: string | null = null;
  if (uuid !== null && uuid !== undefined) {
    href = playerProfilePathFor(name, uuid);
  } else {
    const known = knownPlayerName(name);
    href = known === null ? null : playerProfilePath(known);
  }
  const content = (
    <>
      <PlayerAvatar seed={seed} skinHash={skinHash} />
      <span>
        <span>{shownName}</span>
        {shownNickname === null ? null : (
          <span className="panel-subtitle"> ({shownNickname})</span>
        )}
      </span>
      {online === true ? (
        <span className="pill pill-regular">Online</span>
      ) : null}
    </>
  );
  return href === null ? (
    <span className="player-chip">{content}</span>
  ) : (
    <SpaLink href={href} className="player-chip">
      {content}
    </SpaLink>
  );
}

export function PlayerRowHeader({
  uuid,
  name,
  skinHash,
}: {
  readonly uuid?: string | null | undefined;
  readonly name: string;
  readonly skinHash?: string | null | undefined;
}) {
  return (
    <th scope="row">
      <PlayerIdentityLink uuid={uuid} name={name} skinHash={skinHash} />
    </th>
  );
}

export function ActivityGroupBadge({
  group,
  index,
}: {
  readonly group: ActivityGroup;
  readonly index?: number | undefined;
}) {
  return (
    <span
      className={activityGroupPillClass(group)}
      title={`${activityGroupLabel(group)}: ${activityGroupDescription(group)}`}
    >
      <span>{activityGroupLabel(group)}</span>
      {index === undefined ? null : (
        <span className="mono">· {formatDecimal(index, 2)}</span>
      )}
    </span>
  );
}

export function PlatformBadge({
  platform,
  version,
}: {
  readonly platform: Platform;
  readonly version?: string | undefined;
}) {
  return (
    <span
      className={platform === "java" ? "pill pill-neutral" : "pill pill-active"}
    >
      {formatPlatform(platform, version)}
    </span>
  );
}

export function QueryFailurePanel({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <div role="alert" className="status-box status-box-error">
      <div className="live-pill">
        <AlertTriangle size={18} aria-hidden="true" />
        <span>Unable to load analytics data</span>
      </div>
      <p style={{ margin: 0 }}>{message}</p>
      <button type="button" className="btn" onClick={onRetry}>
        <RefreshCw size={16} aria-hidden="true" />
        <span>Retry request</span>
      </button>
    </div>
  );
}

export function QueryPendingPanel({ label }: { readonly label: string }) {
  return (
    <div className="status-box">
      <span className="panel-subtitle">{label}</span>
      <progress aria-label={label} style={{ inlineSize: "100%" }} />
    </div>
  );
}

export type QueryGateView = {
  /**
   * The data belongs to the previous sort, page, or filter while the next one
   * loads (useApiQuery's keepPreviousData). Render it dimmed and aria-busy.
   */
  readonly stale: boolean;
};

export function renderQueryGate<T>(
  query: {
    readonly state: Loaded<T>;
    readonly refetch: () => void;
    readonly isPlaceholderData?: boolean;
  },
  loadingLabel: string,
  renderSuccess: (data: T, view: QueryGateView) => React.ReactNode,
): React.ReactNode {
  return (
    <LoadingBlock
      values={{ data: query.state }}
      fallback={<QueryPendingPanel label={loadingLabel} />}
      delayMs={0}
      minDurationMs={0}
      renderError={(errors) => (
        <QueryFailurePanel
          message={Loaded.messageOf(errors[0].error)}
          onRetry={query.refetch}
        />
      )}
    >
      {({ data }, meta) => (
        <>
          {meta.errors.length > 0 ? (
            <div role="status" className="status-box">
              Showing the last available data. Refresh failed:{" "}
              {Loaded.messageOf(meta.errors[0]?.error)}
              <button type="button" className="btn" onClick={query.refetch}>
                Retry request
              </button>
            </div>
          ) : null}
          {renderSuccess(data, { stale: query.isPlaceholderData === true })}
        </>
      )}
    </LoadingBlock>
  );
}
