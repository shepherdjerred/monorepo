import {
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  useId,
  useState,
} from "react";
import { Compass, Factory, Flag, Swords } from "lucide-react";
import { useAssets } from "#client/app/asset-context.tsx";
import { ArtViewer } from "#client/app/art-viewer.tsx";
import { getCombatCardPower } from "#engine/data/combat-cards.ts";
import { getFactoryCard } from "#engine/data/factory-cards.ts";
import {
  encounterEffectText,
  getEncounterCard,
} from "#engine/data/encounters.ts";
import { objectiveDescription } from "#engine/data/objectives.ts";
import { ruleLinks } from "./rule-links.ts";
import { CardPaper } from "./card-paper.tsx";
import { cardSurface } from "./card-surface.ts";
import { InspectionTerms } from "#client/app/inspection-terms.tsx";
import "#client/styles/tabletop-cards.css";

export type Deck = "factory" | "encounter" | "objective" | "combat";
const deckInfo = {
  factory: { dir: "factory", icon: Factory },
  encounter: { dir: "encounters", icon: Compass },
  objective: { dir: "objectives", icon: Flag },
  combat: { dir: "combat", icon: Swords },
};

function useFace(
  deck: Deck,
  cardId: number,
  title: string,
  printedRules: boolean,
) {
  const { manifest } = useAssets();
  const key =
    deck === "combat"
      ? "combat/cards_" + String(getCombatCardPower(cardId))
      : deckInfo[deck].dir + "/" + deck + "_" + String(cardId).padStart(2, "0");
  const face = manifest.assets[key];
  const copy = manifest.cardText;
  const objective = copy?.objectives[String(cardId)];
  const name = deck === "objective" ? (objective?.title ?? title) : title;
  const detail = {
    objective: () =>
      objectiveDescription(cardId, objective?.description, printedRules),
    factory: () =>
      getFactoryCard(cardId).label +
      ". Then move one unit up to two territories.",
    combat: () =>
      "Adds " +
      String(getCombatCardPower(cardId)) +
      " power when revealed. Each participating combat unit may play one card.",
    encounter: () =>
      getEncounterCard(cardId, printedRules)
        .options.map((o) => {
          const printed = copy?.encounters[String(cardId)]?.[o.optionIndex];
          return printed
            ? printed.flavor +
                " " +
                encounterEffectText(cardId, o, printed.effect, printedRules)
            : o.label;
        })
        .join("\n\n"),
  }[deck]();
  return { face, name, detail };
}

export function CardRules({ text }: { text: string }): ReactElement {
  return <InspectionTerms text={text} links={ruleLinks(text)} />;
}

export function PlayingCard({
  deck,
  cardId,
  title,
  children,
  actions,
  compact = false,
  enlarged = false,
  printedRules = true,
}: {
  deck: Deck;
  cardId: number;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  compact?: boolean;
  enlarged?: boolean;
  printedRules?: boolean | undefined;
}): ReactElement {
  const id = useId();
  const [viewing, setViewing] = useState(false);
  const { icon: Emblem } = deckInfo[deck];
  const {
    face: highResolutionFace,
    name,
    detail,
  } = useFace(deck, cardId, title, printedRules);
  const face = enlarged
    ? highResolutionFace
    : (highResolutionFace?.standard ?? highResolutionFace);
  const canEnlarge = deck !== "combat" && !enlarged;
  const illustration = face ? (
    <img src={face.url} alt="" />
  ) : (
    <Emblem aria-hidden="true" />
  );
  const style: (CSSProperties & Record<"--face-ratio", string>) | undefined =
    face
      ? {
          "--face-ratio": `${String(face.width)} / ${String(face.height)}`,
        }
      : undefined;
  return (
    <article
      aria-labelledby={id}
      style={style}
      className={`tabletop-card deck-${deck}${compact ? " compact" : ""}${face ? " printed-face" : ""}`}
      {...cardSurface}
    >
      {canEnlarge ? (
        <button
          type="button"
          className="card-illustration card-art-button"
          aria-label={`Enlarge ${name}`}
          onClick={() => {
            setViewing(true);
          }}
        >
          {illustration}
        </button>
      ) : (
        <div className="card-illustration" aria-hidden="true">
          {illustration}
        </div>
      )}
      {viewing && (
        <ArtViewer
          title={name}
          onClose={() => {
            setViewing(false);
          }}
          face={
            <PlayingCard
              deck={deck}
              title={name}
              cardId={cardId}
              printedRules={printedRules}
              enlarged
            >
              {detail.split("\n\n").map((line) => (
                <p key={line}>
                  <CardRules text={line} />
                </p>
              ))}
            </PlayingCard>
          }
        />
      )}
      <CardPaper
        title={name}
        scrollable={face !== undefined && deck !== "combat"}
      >
        <h3 id={id}>{name}</h3>
        {children}
      </CardPaper>
      {actions !== undefined && (
        <div className="card-edge-actions">{actions}</div>
      )}
    </article>
  );
}

export function CombatCardChoice({
  id,
  selected,
  disabled = false,
  onChoose,
}: {
  id: number;
  selected: boolean;
  disabled?: boolean;
  onChoose: () => void;
}): ReactElement {
  const { getAssetUrl } = useAssets();
  const value = getCombatCardPower(id);
  const art = getAssetUrl("combat/cards_" + String(value), "standard");
  return (
    <button
      type="button"
      className={
        art === null ? "combat-hand-card" : "combat-hand-card printed-combat"
      }
      aria-pressed={selected}
      disabled={disabled}
      onClick={onChoose}
      aria-label={`Combat card ${String(id)}, power ${String(getCombatCardPower(id))}`}
    >
      {art === null ? <Swords aria-hidden="true" /> : <img src={art} alt="" />}
      {art === null && <strong>{value}</strong>}
    </button>
  );
}
