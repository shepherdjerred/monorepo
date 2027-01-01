import { useQuery } from "@tanstack/react-query";
import { EyeOff, Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { SheetModalDialog } from "#src/features/mobile/mobile-sheet.tsx";
import { IosPushSection } from "#src/features/mobile/ios-push-section.tsx";
import { SettingsPushSection } from "#src/features/mobile/pwa-banners.tsx";
import { isIrisApp } from "#src/sync/ios-bridge.ts";
import { SettingsSyncAppsSection } from "#src/features/shell/settings-sync-apps-section.tsx";
import { SettingsAvatarRow } from "#src/features/shell/user-avatar.tsx";
import { setStreamerMode, useStreamerMode } from "#src/sync/streamer-mode.ts";
import { useThemePreference, type ThemePreference } from "#src/sync/theme.ts";
import { useTRPC } from "#src/sync/trpc.ts";

const THEME_OPTIONS: readonly {
  readonly value: ThemePreference;
  readonly label: string;
  readonly icon: LucideIcon;
}[] = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

function formatShortTimestamp(iso: string | null): string {
  if (iso === null) return "Never";
  return new Date(iso).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatPhotonStateLabel(state: string | undefined): string {
  switch (state ?? "") {
    case "connected":
      return "Connected";
    case "connecting":
      return "Connecting";
    case "reconnecting":
      return "Reconnecting";
    case "stopped":
      return "Stopped";
    case "unconfigured":
      return "Not configured";
    default:
      return "Checking…";
  }
}

function formatPhotonSummary(
  line: string | null,
  activeSessionId: string,
  lastHb: string | null,
): string {
  const base =
    line === null
      ? "Direct outbound gRPC iMessage bridge."
      : `Line ${line} · Active chat: ${activeSessionId}`;
  return lastHb === null
    ? base
    : `${base} · Heartbeat ${formatShortTimestamp(lastHb)}`;
}

function PhotonStatusSection({ open }: { readonly open: boolean }) {
  const trpc = useTRPC();
  const photonStatusQuery = useQuery({
    ...trpc.host.photonStatus.queryOptions(),
    enabled: open,
    refetchInterval: open ? 15_000 : false,
  });
  const photon = photonStatusQuery.data;
  const pillClass =
    photon?.state === "connected" ? "iris-pill iris-pill-accent" : "iris-pill";
  const summary = formatPhotonSummary(
    photon?.assignedPhoneMasked ?? null,
    photon?.activeSessionId ?? "home",
    photon?.lastHeartbeatAt ?? null,
  );
  const lastErr = photon?.lastError ?? null;

  return (
    <div className="iris-ui-stack">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.5rem",
        }}
      >
        <strong>Photon iMessage Bridge</strong>
        <span className={pillClass}>
          {formatPhotonStateLabel(photon?.state)}
        </span>
      </div>
      <p className="iris-message-meta" style={{ margin: 0 }}>
        {summary}
      </p>
      {lastErr === null ? null : (
        <p className="iris-message-meta" style={{ margin: 0 }}>
          Last error: {lastErr}
        </p>
      )}
    </div>
  );
}

function SettingsPushRow({ open }: { readonly open: boolean }) {
  if (!open) return null;
  return isIrisApp() ? <IosPushSection /> : <SettingsPushSection open={open} />;
}

export function SettingsDialog({
  open,
  onClose,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onRunHeartbeat?: () => void;
  readonly heartbeatPending?: boolean;
}) {
  const [hostDetailsOpen, setHostDetailsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const { preference, systemScheme, setPreference } = useThemePreference();
  const streamerMode = useStreamerMode();
  const trpc = useTRPC();
  const hostInfoQuery = useQuery({
    ...trpc.host.info.queryOptions(),
    enabled: open,
    staleTime: 60_000,
  });

  return (
    <SheetModalDialog
      open={open}
      title="Appearance & Assistant Settings"
      titleId="iris-settings-title"
      closeLabel="Close settings"
      onClose={onClose}
    >
      <SettingsAvatarRow hostName={hostInfoQuery.data?.hostName ?? "jobs"} />

      <hr className="iris-ui-divider" />

      <fieldset className="iris-theme-fieldset">
        <legend className="iris-settings-legend">
          Color Scheme
          {preference === "system" ? (
            <span className="iris-settings-legend-sub">
              {" "}
              · Currently {systemScheme}
            </span>
          ) : null}
        </legend>
        <div className="iris-theme-segmented">
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            return (
              <label key={opt.value} className="iris-theme-option">
                <input
                  type="radio"
                  name="iris-theme-pref"
                  value={opt.value}
                  className="visually-hidden"
                  checked={preference === opt.value}
                  onChange={() => {
                    setPreference(opt.value);
                  }}
                />
                <Icon size={15} aria-hidden="true" />
                <span>{opt.label}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <hr className="iris-ui-divider" />

      <div className="iris-streamer-setting-row">
        <div className="iris-streamer-setting-copy">
          <div className="iris-streamer-setting-title">
            <EyeOff size={15} aria-hidden="true" />
            <strong>Streamer Mode</strong>
          </div>
          <p className="iris-message-meta" style={{ margin: 0 }}>
            Scramble sidebar chat titles with decoys while streaming. Hover any
            chat title to decode it in a tooltip.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={streamerMode}
          aria-label="Streamer Mode"
          className="iris-switch-btn"
          onClick={() => {
            setStreamerMode(!streamerMode);
          }}
        >
          <span className="iris-switch-thumb" aria-hidden="true" />
        </button>
      </div>

      <hr className="iris-ui-divider" />

      <SettingsPushRow open={open} />

      <hr className="iris-ui-divider" />

      <details
        className="iris-settings-details"
        open={hostDetailsOpen}
        onToggle={(event) => {
          setHostDetailsOpen(event.currentTarget.open);
        }}
      >
        <summary className="iris-settings-details-summary">
          Host &amp; Sync
        </summary>
        <div className="iris-settings-details-body">
          <PhotonStatusSection open={open && hostDetailsOpen} />
          <hr className="iris-ui-divider" />
          <SettingsSyncAppsSection open={open && hostDetailsOpen} />
        </div>
      </details>

      <details
        className="iris-settings-details"
        open={aboutOpen}
        onToggle={(event) => {
          setAboutOpen(event.currentTarget.open);
        }}
      >
        <summary className="iris-settings-details-summary">About Iris</summary>
        <div className="iris-settings-details-body">
          <dl className="iris-settings-version-grid">
            <dt>Version</dt>
            <dd>{hostInfoQuery.data?.build.version ?? "—"}</dd>
            <dt>Commit</dt>
            <dd>{hostInfoQuery.data?.build.commit ?? "—"}</dd>
            {hostInfoQuery.data !== undefined &&
            hostInfoQuery.data.build.builtAt !== "" ? (
              <>
                <dt>Built</dt>
                <dd>
                  {formatShortTimestamp(hostInfoQuery.data.build.builtAt)}
                </dd>
              </>
            ) : null}
            <dt>Host</dt>
            <dd>{hostInfoQuery.data?.hostName ?? "jobs"}</dd>
          </dl>
        </div>
      </details>
    </SheetModalDialog>
  );
}
