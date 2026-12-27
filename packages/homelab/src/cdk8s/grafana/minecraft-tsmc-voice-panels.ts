import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import { createTimeseriesPanel } from "./shared/dashboard-panels.ts";

export function addVoiceChatRow(
  builder: dashboard.DashboardBuilder,
  scope: string,
): void {
  builder.withRow(new dashboard.RowBuilder("Voice chat"));
  builder.withPanel(
    createTimeseriesPanel({
      title: "Voice players & groups",
      description:
        "Players connected over Simple Voice Chat UDP and active voice groups.",
      targets: [
        {
          query: `thestorm_voice_connected_players{${scope}}`,
          legend: "connected players",
        },
        {
          query: `thestorm_voice_active_groups{${scope}}`,
          legend: "active groups",
        },
      ],
      gridPos: { x: 0, y: 24, w: 8, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Voice connections & groups created (5m)",
      description:
        "Voice client connections and newly created groups by type over 5 minutes.",
      targets: [
        {
          query: `sum(increase(thestorm_voice_connections_total{${scope}}[5m]))`,
          legend: "connections",
        },
        {
          query: `sum by (type) (increase(thestorm_voice_groups_created_total{${scope}}[5m]))`,
          legend: "group ({{type}})",
        },
      ],
      gridPos: { x: 8, y: 24, w: 8, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Blocked voice packets by reason (5m)",
      description:
        "Voice packets suppressed by The Storm policy over 5 minutes.",
      targets: [
        {
          query: `sum by (reason) (increase(thestorm_voice_packets_blocked_total{${scope}}[5m]))`,
          legend: "{{reason}}",
        },
      ],
      gridPos: { x: 16, y: 24, w: 8, h: 8 },
    }),
  );
}
