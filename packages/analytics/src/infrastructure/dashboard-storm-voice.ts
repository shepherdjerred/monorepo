import type { DashboardTile } from "#shared/dashboards.ts";
import type { StormProductStats } from "./repository.ts";

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function buildStormVoiceChatTile(
  voiceChat: StormProductStats["voiceChat"],
): DashboardTile {
  return {
    id: "voice_chat",
    title: "Voice chat adoption and usage",
    description:
      "Optional Simple Voice Chat adoption (share of active players in the window), speaking time, and group usage.",
    kind: "stat",
    items: [
      { label: "Voice Players", value: voiceChat.connectedPlayers },
      {
        label: "Adoption %",
        value: round2(voiceChat.adoptionPercent),
        unit: "%",
      },
      { label: "Speaking Players", value: voiceChat.speakingPlayers },
      {
        label: "Connected Hours",
        value: round2(voiceChat.connectedHours),
        unit: "hr",
      },
      {
        label: "Speaking Minutes",
        value: round2(voiceChat.speakingMinutes),
        unit: "min",
      },
      { label: "Groups Created", value: voiceChat.groupsCreated },
      { label: "Groups Joined", value: voiceChat.groupsJoined },
    ],
  };
}
