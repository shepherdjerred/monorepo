import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useTRPC } from "#src/sync/trpc.ts";

function formatShortTimestamp(iso: string | null | undefined): string {
  if (iso === undefined || iso === null) return "Never";
  return new Date(iso).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

type SyncAppsData = {
  readonly checkedAt: string;
  readonly error: string | null;
  readonly actions: readonly string[];
  readonly apps: readonly {
    readonly name: string;
    readonly running: boolean;
  }[];
  readonly obsidian: {
    readonly running: boolean;
    readonly rendererCount: number;
    readonly vaults: readonly {
      readonly name: string;
      readonly open: boolean;
    }[];
  };
};

function isSyncHealthy(data: SyncAppsData): boolean {
  if (data.error !== null) return false;
  const allAppsUp = data.apps.every((app) => app.running);
  const allVaultsOpen =
    data.obsidian.running &&
    data.obsidian.rendererCount >= data.obsidian.vaults.length &&
    data.obsidian.vaults.every((vault) => vault.open);
  return allAppsUp && allVaultsOpen;
}

function resolveSyncPill(data: SyncAppsData | null | undefined): {
  readonly label: string;
  readonly className: string;
} {
  if (data === undefined) {
    return { label: "Checking…", className: "iris-pill" };
  }
  if (data === null) {
    return { label: "Not run yet", className: "iris-pill" };
  }
  return isSyncHealthy(data)
    ? { label: "All syncing", className: "iris-pill iris-pill-accent" }
    : { label: "Needs attention", className: "iris-pill" };
}

function formatSyncSummaryLine(data: SyncAppsData): string {
  const appsText = data.apps
    .map((app) => `${app.name} (${app.running ? "on" : "off"})`)
    .join(" · ");
  const vaultsText = data.obsidian.vaults.map((v) => v.name).join(", ");
  const obsState = data.obsidian.running ? "on" : "off";
  const count = `${String(data.obsidian.rendererCount)}/${String(data.obsidian.vaults.length)}`;
  return `Apps: ${appsText} · Obsidian (${obsState}, ${count} vaults: ${vaultsText || "none"})`;
}

export function SettingsSyncAppsSection({ open }: { readonly open: boolean }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const statusQuery = useQuery({
    ...trpc.host.syncAppsStatus.queryOptions(),
    enabled: open,
    refetchInterval: open ? 30_000 : false,
  });
  const ensureMutation = useMutation({
    ...trpc.host.syncAppsEnsure.mutationOptions(),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: trpc.host.syncAppsStatus.queryKey(),
      });
    },
  });

  const data = statusQuery.data;
  const pill = resolveSyncPill(data);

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
        <strong>Host Sync Apps</strong>
        <span className={pill.className}>{pill.label}</span>
      </div>
      <p className="iris-message-meta" style={{ margin: 0 }}>
        Runs at login and every 5 min to keep Mail, Messages, Calendar,
        Contacts, and all Obsidian vaults open and syncing.
      </p>
      {data === undefined || data === null ? null : (
        <div className="iris-message-meta" style={{ margin: 0 }}>
          {formatSyncSummaryLine(data)}
          <br />
          Last check: {formatShortTimestamp(data.checkedAt)}
          {data.actions.length > 0
            ? ` · Recovered: ${data.actions.join(", ")}`
            : ""}
          {data.error === null ? "" : ` · Error: ${data.error}`}
        </div>
      )}
      <div>
        <button
          type="button"
          className="iris-btn"
          disabled={ensureMutation.isPending}
          onClick={() => {
            ensureMutation.mutate();
          }}
        >
          <RefreshCw size={15} aria-hidden="true" />
          {ensureMutation.isPending ? "Checking…" : "Check & Sync Now"}
        </button>
      </div>
    </div>
  );
}
