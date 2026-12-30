import { useQuery } from "@tanstack/react-query";
import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { SettingsImportSection } from "#src/features/import/settings-import-section.tsx";
import { SheetModalDialog } from "#src/features/mobile/mobile-sheet.tsx";
import { SettingsPushSection } from "#src/features/mobile/pwa-banners.tsx";
import { SettingsSyncAppsSection } from "#src/features/shell/settings-sync-apps-section.tsx";
import { SettingsAvatarRow } from "#src/features/shell/user-avatar.tsx";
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
  const { preference, systemScheme, setPreference } = useThemePreference();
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

      {open ? <SettingsPushSection open={open} /> : null}

      <hr className="iris-ui-divider" />

      <details className="iris-settings-details">
        <summary className="iris-settings-details-summary">
          Import Chat History
        </summary>
        <div className="iris-settings-details-body">
          <SettingsImportSection />
        </div>
      </details>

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
    </SheetModalDialog>
  );
}
