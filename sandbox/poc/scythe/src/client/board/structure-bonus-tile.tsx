import { useState, type ReactElement } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import { ArtViewer } from "#client/app/art-viewer.tsx";
import { cardSurface } from "#client/modals/card-surface.ts";
import {
  STRUCTURE_BONUSES,
  structureBonusPayouts,
} from "#engine/data/structure-bonuses.ts";
import type { StructureBonusId } from "#engine/types/effects.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import "#client/styles/structure-bonus.css";

function payoutLabel(id: StructureBonusId, printed: boolean): string {
  let min = 1;
  return structureBonusPayouts(id, printed)
    .map(([max, coins]) => {
      const range = max === min ? String(min) : `${String(min)}–${String(max)}`;
      min = max + 1;
      return `${range} → ${String(coins)} coins`;
    })
    .join(" · ");
}

export function StructureBonusTile({
  state,
}: {
  readonly state: ViewerGameState;
}): ReactElement {
  const { getAssetUrl } = useAssets();
  const [enlarged, setEnlarged] = useState(false);
  const id = state.structureBonusId;
  const bonus = STRUCTURE_BONUSES[id];
  const printed = state.config.printedStructureBonuses === true;
  const art = getAssetUrl(`structure_bonuses/${id}`);
  const payoutText = payoutLabel(id, printed);
  const description =
    !printed && id === "inline_structures"
      ? "Count the most structures you have on one straight line, including gaps."
      : bonus.description;
  const face = (withDescription: boolean) => (
    <span className="bonus-card-surface" {...cardSurface}>
      {art !== null && printed ? (
        <img
          src={art}
          alt={withDescription ? "Printed end-game payouts. " + payoutText : ""}
          width={506}
          height={324}
        />
      ) : (
        <span className="board-structure-fallback">
          <strong>{bonus.name}</strong>
          <span>{payoutText}</span>
        </span>
      )}
    </span>
  );
  return (
    <section className="score-structure" aria-label="Active structure bonus">
      <button
        type="button"
        aria-haspopup="dialog"
        className="board-structure-bonus"
        aria-label={`Enlarge structure bonus: ${bonus.name}`}
        onClick={() => {
          setEnlarged(true);
        }}
      >
        <span className="board-structure-label">
          {printed ? "Structure bonus" : "Legacy structure bonus"}
        </span>
        {face(false)}
      </button>
      {enlarged && (
        <ArtViewer
          title={bonus.name}
          onClose={() => {
            setEnlarged(false);
          }}
          face={
            <figure className="inspected-structure-bonus">
              {face(true)}
              <figcaption>
                <p>{description}</p>
                {!printed && (
                  <p>This saved game uses the earlier payout schedule.</p>
                )}
              </figcaption>
            </figure>
          }
        />
      )}
      <div>
        <h2>{bonus.name}</h2>
        <p>{description}</p>
      </div>
    </section>
  );
}
