import { Layers, Shield, PanelsTopLeft } from "lucide-react";
import { useAssets } from "#client/app/asset-context.tsx";
import { uiStore } from "#client/app/ui-store.ts";
import type { ViewerPlayerState } from "#engine/types/projection.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import { useMatTools } from "./mat-pieces.tsx";

export function MatEdgeTabs({ player }: { player: ViewerPlayerState }) {
  const { face, setFace } = useMatTools();
  const { getAssetUrl } = useAssets();
  const back = getAssetUrl("ui/objective_back", "standard");
  return (
    <nav className="mat-edge-tabs" aria-label="Your mats and hand">
      {(["player", "faction"] as const).map((kind) => {
        const isPlayer = kind === "player";
        const key = isPlayer ? player.playerMat : player.faction;
        const title = isPlayer
          ? PLAYER_MATS[player.playerMat].name
          : FACTIONS[player.faction].name;
        const name = isPlayer ? "Player mat" : "Faction mat";
        const art = getAssetUrl(
          "physical_mats/" + kind + "_" + key,
          "standard",
        );
        const Icon = isPlayer ? PanelsTopLeft : Shield;
        return (
          <button
            type="button"
            key={kind}
            aria-label={name}
            aria-pressed={face === kind}
            onClick={() => {
              setFace(kind);
            }}
          >
            {art === null ? (
              <Icon aria-hidden="true" />
            ) : (
              <img alt="" src={art} />
            )}
            <span>
              {name}
              <small>{title}</small>
            </span>
          </button>
        );
      })}
      <button
        type="button"
        className="mat-hand-tab"
        aria-label="Hand"
        aria-haspopup="dialog"
        onClick={() => {
          uiStore.trigger.setDrawer({ drawer: "objectives" });
        }}
      >
        <span className="mat-hand-fan" aria-hidden="true">
          {back === null ? (
            <Layers />
          ) : (
            <>
              <img alt="" src={back} />
              <img alt="" src={back} />
              <img alt="" src={back} />
            </>
          )}
        </span>
        <span>Hand</span>
      </button>
    </nav>
  );
}
